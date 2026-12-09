import "server-only";
import { and, asc, eq, isNotNull, max, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import { loadSettings } from "@/lib/booking/core";
import { getDb } from "@/lib/db";
import {
  socialAccountAnalytics,
  socialAccounts,
  socialAnalytics,
  socialPostTargets,
} from "@/lib/db/schema";
import { registerBuiltInEngagementAdapters } from "../adapters/composio/engagement/adapter";
import { ACCOUNT_INSIGHT_MAPPINGS } from "../adapters/composio/engagement";
import { getEngagementAdapter } from "../adapters/registry";
import type { EngagementAdapter, MetricSnapshot } from "../adapters/types";
import type { Platform, TargetKind } from "../types";

/** How long a target's analytics stay fresh before another provider read. */
export const ANALYTICS_REFRESH_HOURS = 6;

/** How many targets one sync pass reads by default. */
export const ANALYTICS_TARGET_LIMIT = 20;

/**
 * Whether a published target is worth another provider read: it needs a
 * provider post id, and a capture no older than `refreshHours`.
 */
export function analyticsDue(
  target: { providerPostId: string | null; lastCapturedAt: string | null },
  now: string,
  refreshHours = ANALYTICS_REFRESH_HOURS,
): boolean {
  if (!target.providerPostId) return false;
  if (!target.lastCapturedAt) return true;
  const last = DateTime.fromISO(target.lastCapturedAt, { zone: "utc" });
  const current = DateTime.fromISO(now, { zone: "utc" });
  if (!last.isValid || !current.isValid) return true;
  return current.diff(last, "hours").hours >= refreshHours;
}

/**
 * The site-local calendar day of a capture. Storage stays UTC; the bucket is
 * the day the owner sees on the dashboard (controller ruling M4).
 */
export function bucketFor(capturedAt: string, timezone: string): string {
  return DateTime.fromISO(capturedAt, { zone: "utc" }).setZone(timezone).toFormat("yyyy-MM-dd");
}

export interface AnalyticsTarget {
  id: string;
  platform: Platform;
  kind: TargetKind;
  provider: string | null;
  providerPostId: string | null;
  publishedAt: string | null;
  /** The latest stored bucket as an instant, or null when never captured. */
  lastCapturedAt: string | null;
}

export interface AnalyticsAccount {
  id: string;
  platform: Platform;
  provider: string | null;
  externalId: string | null;
  /** The latest stored bucket, or null when the account was never captured. */
  lastBucket: string | null;
}

/** The pool or an open transaction: both expose the same insert builder. */
export type AnalyticsDb = Pick<ReturnType<typeof getDb>, "insert">;

/** Keeps the finite metric numbers; the row columns store a plain record. */
export function metricRecord(metrics: MetricSnapshot): Record<string, number> {
  return Object.fromEntries(
    Object.entries(metrics).filter((entry): entry is [string, number] => Number.isFinite(entry[1])),
  );
}

/** Stores one day's metrics for a target, replacing the day's earlier capture. */
export async function upsertAnalytics(
  targetId: string,
  bucket: string,
  metrics: MetricSnapshot,
  db: AnalyticsDb = getDb(),
): Promise<void> {
  const values = metricRecord(metrics);
  const capturedAt = new Date().toISOString();
  await db.insert(socialAnalytics)
    .values({ target_id: targetId, bucket, metrics: values, captured_at: capturedAt })
    .onConflictDoUpdate({
      target: [socialAnalytics.target_id, socialAnalytics.bucket],
      set: { metrics: values, captured_at: capturedAt },
    });
}

/** Stores one day's metrics for an account, replacing the day's earlier capture. */
async function upsertAccountAnalytics(
  accountId: string,
  bucket: string,
  metrics: MetricSnapshot,
  db: AnalyticsDb = getDb(),
): Promise<void> {
  const values = metricRecord(metrics);
  await db.insert(socialAccountAnalytics)
    .values({ account_id: accountId, bucket, metrics: values })
    .onConflictDoUpdate({
      target: [socialAccountAnalytics.account_id, socialAccountAnalytics.bucket],
      set: { metrics: values },
    });
}

interface BaseDeps {
  adapterFor(provider: string | null, platform: Platform): EngagementAdapter | null;
  timezone(): Promise<string>;
  now(): Date;
  recordFailure(id: string, error: unknown): void;
}

export interface TargetAnalyticsDeps extends BaseDeps {
  listTargets(limit: number): Promise<AnalyticsTarget[]>;
  upsert(targetId: string, bucket: string, metrics: MetricSnapshot): Promise<unknown>;
}

export interface AccountAnalyticsDeps extends BaseDeps {
  listAccounts(): Promise<AnalyticsAccount[]>;
  upsert(accountId: string, bucket: string, metrics: MetricSnapshot): Promise<unknown>;
}

function providerOf(provider: string | null): "composio" | "direct" {
  return provider === "direct" ? "direct" : "composio";
}

/** The platform's engagement adapter, installing the built-ins on first use. */
export function adapterFor(provider: string | null, platform: Platform): EngagementAdapter | null {
  registerBuiltInEngagementAdapters();
  return getEngagementAdapter(providerOf(provider), platform);
}

async function timezone(): Promise<string> {
  return (await loadSettings()).site.timezone;
}

function recordFailure(id: string, error: unknown): void {
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`[social analytics] ${id}: ${message}`);
}

/**
 * Published targets with a provider id, never-captured first and then the
 * oldest capture, so a limited batch rotates through every target.
 */
async function listAnalyticsTargets(limit: number): Promise<AnalyticsTarget[]> {
  const db = getDb();
  const lastCapture = db
    .select({ targetId: socialAnalytics.target_id, last: max(socialAnalytics.captured_at).as("last") })
    .from(socialAnalytics)
    .groupBy(socialAnalytics.target_id)
    .as("last_capture");

  const rows = await db.select({
    id: socialPostTargets.id,
    platform: socialPostTargets.platform,
    kind: socialPostTargets.kind,
    provider: socialPostTargets.provider,
    providerPostId: socialPostTargets.provider_post_id,
    publishedAt: socialPostTargets.published_at,
    lastCapturedAt: lastCapture.last,
  })
    .from(socialPostTargets)
    .leftJoin(lastCapture, eq(lastCapture.targetId, socialPostTargets.id))
    .where(and(eq(socialPostTargets.status, "published"), isNotNull(socialPostTargets.provider_post_id)))
    .orderBy(sql`${lastCapture.last} asc nulls first`, asc(socialPostTargets.published_at))
    .limit(limit);

  return rows.map((row) => ({
    id: row.id,
    platform: row.platform,
    kind: row.kind,
    provider: row.provider,
    providerPostId: row.providerPostId,
    publishedAt: row.publishedAt,
    lastCapturedAt: row.lastCapturedAt,
  }));
}

/** Connected accounts with their latest stored bucket, for the daily guard. */
async function listAnalyticsAccounts(): Promise<AnalyticsAccount[]> {
  const db = getDb();
  const lastCapture = db
    .select({ accountId: socialAccountAnalytics.account_id, last: max(socialAccountAnalytics.bucket).as("last") })
    .from(socialAccountAnalytics)
    .groupBy(socialAccountAnalytics.account_id)
    .as("account_last_capture");

  return db.select({
    id: socialAccounts.id,
    platform: socialAccounts.platform,
    provider: socialAccounts.provider,
    externalId: socialAccounts.external_id,
    lastBucket: lastCapture.last,
  })
    .from(socialAccounts)
    .leftJoin(lastCapture, eq(lastCapture.accountId, socialAccounts.id))
    .where(eq(socialAccounts.status, "connected"))
    .orderBy(asc(socialAccounts.platform), asc(socialAccounts.created_at));
}

/**
 * Pulls fresh metrics for due published targets into `social_analytics`.
 * One target's failure is recorded and skipped; it never aborts the batch.
 */
export async function syncTargetAnalytics(
  limit = ANALYTICS_TARGET_LIMIT,
  deps: Partial<TargetAnalyticsDeps> = {},
): Promise<{ refreshed: number; skipped: number }> {
  const d: TargetAnalyticsDeps = {
    listTargets: listAnalyticsTargets,
    adapterFor,
    upsert: (targetId, bucket, metrics) => upsertAnalytics(targetId, bucket, metrics),
    timezone,
    now: () => new Date(),
    recordFailure,
    ...deps,
  };

  const now = d.now().toISOString();
  const bucket = bucketFor(now, await d.timezone());

  let refreshed = 0;
  let skipped = 0;
  for (const target of await d.listTargets(limit)) {
    if (!target.providerPostId) {
      skipped += 1;
      continue;
    }
    const adapter = d.adapterFor(target.provider, target.platform);
    if (!adapter || !analyticsDue(target, now)) {
      skipped += 1;
      continue;
    }
    try {
      const metrics = await adapter.analytics({
        providerPostId: target.providerPostId,
        publishedAt: target.publishedAt ?? now,
      }, target.kind);
      await d.upsert(target.id, bucket, metrics);
      refreshed += 1;
    } catch (error) {
      d.recordFailure(target.id, error);
      skipped += 1;
    }
  }
  return { refreshed, skipped };
}

/**
 * Reads account-level metrics (the follower trend) for connected accounts and
 * stores today's snapshot in `social_account_analytics`. A platform without an
 * account-level tool is skipped: a post-scoped tool must never be called with
 * an account id. Returns how many accounts stored.
 */
export async function syncAccountFollowers(
  deps: Partial<AccountAnalyticsDeps> = {},
): Promise<number> {
  const d: AccountAnalyticsDeps = {
    listAccounts: listAnalyticsAccounts,
    adapterFor,
    upsert: (accountId, bucket, metrics) => upsertAccountAnalytics(accountId, bucket, metrics),
    timezone,
    now: () => new Date(),
    recordFailure,
    ...deps,
  };

  const now = d.now().toISOString();
  const bucket = bucketFor(now, await d.timezone());

  let stored = 0;
  for (const account of await d.listAccounts()) {
    if (!account.externalId) continue;
    // One snapshot per account per day: the bucket is already stored.
    if (account.lastBucket && account.lastBucket >= bucket) continue;
    // No account-level mapping: skip rather than call a post tool with an account id.
    if (!ACCOUNT_INSIGHT_MAPPINGS[account.platform]) continue;
    const adapter = d.adapterFor(account.provider, account.platform);
    if (!adapter?.accountAnalytics) continue;
    try {
      const metrics = await adapter.accountAnalytics({ providerPostId: account.externalId, publishedAt: now });
      if (Object.keys(metricRecord(metrics)).length === 0) continue;
      await d.upsert(account.id, bucket, metrics);
      stored += 1;
    } catch (error) {
      d.recordFailure(account.id, error);
    }
  }
  return stored;
}
