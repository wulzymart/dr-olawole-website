import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { bookings, privateSettings } from "@/lib/db/schema";
import { setSecret } from "@/lib/secrets";
import { consumeOAuthState, exchangeCodeForTokens, googleAccountEmail } from "@/lib/google/oauth";

function settingsUrl(ok: boolean, msg: string) {
  return `/dashboard/settings?tab=booking&google=${ok ? "connected" : "error"}&msg=${encodeURIComponent(msg)}`;
}

/** Google redirects here: consume the state, store tokens, link the calendar. */
export async function GET(request: Request) {
  const { user } = await requireAdmin();
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (url.searchParams.get("error") || !code || !state) {
    return NextResponse.redirect(new URL(settingsUrl(false, "Google sign-in was cancelled."), request.url));
  }
  try {
    if (!await consumeOAuthState(state, user.id)) {
      return NextResponse.redirect(new URL(settingsUrl(false, "That sign-in expired. Please try again."), request.url));
    }
    const tokens = await exchangeCodeForTokens(code);
    const email = await googleAccountEmail(tokens.access_token);
    await getDb().transaction(async (tx) => {
      if (tokens.refresh_token) await setSecret("google_refresh_token", tokens.refresh_token, tx);
      await setSecret(
        "google_access_token",
        JSON.stringify({ access_token: tokens.access_token, expires_at: new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000).toISOString() }),
        tx,
      );
      await tx.update(privateSettings)
        .set({ google_calendar: { connected_email: email, calendar_id: "primary" } })
        .where(eq(privateSettings.id, 1));
      // Queue the next 200 future confirmed bookings that have no mirror.
      // "failed" rows are included: connecting Google again is exactly when
      // they should get another chance.
      const unlinked = and(eq(bookings.status, "confirmed"), isNull(bookings.google_event_id),
        inArray(bookings.calendar_status, ["none", "failed"]), gt(bookings.end_at, new Date().toISOString()));
      const next = tx.select({ id: bookings.id }).from(bookings)
        .where(unlinked).orderBy(bookings.start_at).limit(200);
      await tx.update(bookings).set({ calendar_status: "pending", calendar_attempts: 0 })
        .where(and(unlinked, inArray(bookings.id, next)));
    });
    return NextResponse.redirect(new URL(settingsUrl(true, "Google Calendar connected."), request.url));
  } catch {
    return NextResponse.redirect(new URL(settingsUrl(false, "Google would not finish connecting. Please try again."), request.url));
  }
}
