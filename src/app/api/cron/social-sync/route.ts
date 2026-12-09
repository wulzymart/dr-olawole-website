import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { safeEqual } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { appConfig, providerUsage } from "@/lib/db/schema";
import { usagePeriod } from "@/lib/social/adapters/composio/usage";
import { syncAccountFollowers, syncTargetAnalytics } from "@/lib/social/sync/analytics";
import { providerBudget } from "@/lib/social/sync/budget";
import { syncInbox } from "@/lib/social/sync/inbox";

export const dynamic = "force-dynamic";

/** The app_config key the last completed sync pass is stored under. */
export const SYNC_LAST_RUN_KEY = "social_sync_last_run";

/** Composio calls counted against the current usage period. */
async function monthlyCalls(now: Date): Promise<number> {
  const [row] = await getDb().select({ calls: providerUsage.calls })
    .from(providerUsage)
    .where(and(eq(providerUsage.provider, "composio"), eq(providerUsage.period_start, usagePeriod(now))));
  return row?.calls ?? 0;
}

/** Records when the sync last completed, for the status strip. */
async function recordSyncRun(at: string): Promise<void> {
  await getDb().insert(appConfig)
    .values({ key: SYNC_LAST_RUN_KEY, value: at })
    .onConflictDoUpdate({ target: appConfig.key, set: { value: at } });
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
    return NextResponse.json({ analytics: null, inbox: null, followers: 0, skipped: true });
  }
  if (level === "warn") {
    console.warn("[social sync] provider budget is above 80%; the last fifth is reserved for publishing.");
  }

  const analytics = await syncTargetAnalytics();
  const followers = await syncAccountFollowers();
  const inbox = await syncInbox();
  await recordSyncRun(now.toISOString());

  return NextResponse.json({ analytics, inbox, followers, skipped: false });
}
