import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { loadSettings } from "@/lib/booking/core";
import { safeEqual } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { providerUsage } from "@/lib/db/schema";
import { usagePeriod } from "@/lib/social/adapters/composio/usage";
import { syncAccountFollowers, syncTargetAnalytics } from "@/lib/social/sync/analytics";
import { providerBudget } from "@/lib/social/sync/budget";
import { INBOX_WINDOW_KEY, inboxDue, parseInboxWindow } from "@/lib/social/sync/cadence";
import { syncExternalPosts } from "@/lib/social/sync/history";
import { syncInbox } from "@/lib/social/sync/inbox";
import {
  INBOX_LAST_RUN_KEY,
  readConfigValues,
  recordInboxRun,
  recordSyncRun,
} from "@/lib/social/sync/last-run";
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
 * Syncs post analytics, follower counts, external history and the inbox on a
 * schedule, within the monthly provider budget. Protected by the same bearer
 * secret as the other crons; the last fifth of the quota is reserved for
 * publishing. Inbox and history reads fan out per post/account, so they only
 * run when their cadence says they are due.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !given || !safeEqual(secret, given)) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }

  const now = new Date();
  const at = now.toISOString();
  const level = providerBudget(await monthlyCalls(now));

  // Webhook delivery and the run timestamp spend no provider quota, so they
  // still happen when the budget stops the Composio-backed syncs.
  await recordSyncRun(at);
  try {
    await deliverDue();
  } catch (error) {
    // Delivery is a side channel: a webhook failure must not fail the sync run.
    console.error("[social sync] webhook delivery failed:", error);
  }

  if (level === "stop-sync") {
    return NextResponse.json({ analytics: null, external: null, inbox: null, followers: 0, skipped: true });
  }
  if (level === "warn") {
    console.warn("[social sync] provider budget is above 80%; the last fifth is reserved for publishing.");
  }

  const [config, settings] = await Promise.all([
    readConfigValues([INBOX_WINDOW_KEY, INBOX_LAST_RUN_KEY]),
    loadSettings(),
  ]);
  const runInbox = inboxDue(
    at,
    settings.site.timezone,
    parseInboxWindow(config.get(INBOX_WINDOW_KEY)),
    config.get(INBOX_LAST_RUN_KEY) ?? null,
  );

  const analytics = await syncTargetAnalytics();
  let external: { fetched: number; stored: number } | null = null;
  try {
    // Only accounts whose last history fetch is stale are read inside.
    external = await syncExternalPosts();
  } catch (error) {
    // History is a side channel: a failure must not fail the rest of the sync.
    console.error("[social sync] external history failed:", error);
  }
  const followers = await syncAccountFollowers();

  let inbox: { fetched: number; inserted: number; updated: number } | null = null;
  if (runInbox) {
    inbox = await syncInbox();
    await recordInboxRun(at);
  }

  return NextResponse.json({ analytics, external, inbox, followers, skipped: false });
}
