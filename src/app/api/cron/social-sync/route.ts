import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { safeEqual } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { providerUsage } from "@/lib/db/schema";
import { usagePeriod } from "@/lib/social/adapters/composio/usage";
import { syncAccountFollowers, syncTargetAnalytics } from "@/lib/social/sync/analytics";
import { providerBudget } from "@/lib/social/sync/budget";
import { syncExternalPosts } from "@/lib/social/sync/history";
import { syncInbox } from "@/lib/social/sync/inbox";
import { recordSyncRun } from "@/lib/social/sync/last-run";
import { deliverDue } from "@/lib/social/webhooks/dispatch";

export const dynamic = "force-dynamic";

/** Composio calls counted against the current usage period. */
async function monthlyCalls(now: Date): Promise<number> {
  const [row] = await getDb().select({ calls: providerUsage.calls })
    .from(providerUsage)
    .where(and(eq(providerUsage.provider, "composio"), eq(providerUsage.period_start, usagePeriod(now))));
  return row?.calls ?? 0;
}

/**
 * Syncs post analytics, follower counts and the inbox on a schedule, within
 * the monthly provider budget. Protected by the same bearer secret as the
 * other crons; the last fifth of the quota is reserved for publishing.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !given || !safeEqual(secret, given)) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }

  const now = new Date();
  const level = providerBudget(await monthlyCalls(now));
  if (level === "stop-sync") {
    return NextResponse.json({ analytics: null, external: null, inbox: null, followers: 0, skipped: true });
  }
  if (level === "warn") {
    console.warn("[social sync] provider budget is above 80%; the last fifth is reserved for publishing.");
  }

  const analytics = await syncTargetAnalytics();
  let external: { fetched: number; stored: number } | null = null;
  try {
    external = await syncExternalPosts();
  } catch (error) {
    // History is a side channel: a failure must not fail the rest of the sync.
    console.error("[social sync] external history failed:", error);
  }
  const followers = await syncAccountFollowers();
  const inbox = await syncInbox();
  await recordSyncRun(now.toISOString());
  try {
    await deliverDue();
  } catch (error) {
    // Delivery is a side channel: a webhook failure must not fail the sync run.
    console.error("[social sync] webhook delivery failed:", error);
  }

  return NextResponse.json({ analytics, external, inbox, followers, skipped: false });
}
