import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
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
  const ok = await consumeOAuthState(state, user.id);
  if (!ok) {
    return NextResponse.redirect(new URL(settingsUrl(false, "That sign-in expired. Please try again."), request.url));
  }
  try {
    const tokens = await exchangeCodeForTokens(code);
    if (tokens.refresh_token) await setSecret("google_refresh_token", tokens.refresh_token);
    await setSecret(
      "google_access_token",
      JSON.stringify({ access_token: tokens.access_token, expires_at: new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000).toISOString() }),
    );
    const email = await googleAccountEmail(tokens.access_token);
    const db = createAdminClient();
    await db
      .from("private_settings")
      .update({ google_calendar: { connected_email: email, calendar_id: "primary" } })
      .eq("id", 1);
    // Late-connect catch-up: future confirmed bookings made while Google was
    // disconnected go to the retry queue so the cron creates their events.
    // Past bookings are history — untouched. Capped at 200 rows.
    await db
      .from("bookings")
      .update({ calendar_status: "pending" })
      .eq("status", "confirmed")
      .is("google_event_id", null)
      .eq("calendar_status", "none")
      .gt("end_at", new Date().toISOString())
      .limit(200);
    return NextResponse.redirect(new URL(settingsUrl(true, "Google Calendar connected."), request.url));
  } catch {
    return NextResponse.redirect(new URL(settingsUrl(false, "Google would not finish connecting. Please try again."), request.url));
  }
}
