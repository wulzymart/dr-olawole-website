import "server-only";
import { and, asc, eq, max, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { socialAccounts, socialExternalPosts } from "@/lib/db/schema";
import type { HistoryRecord, MetricSnapshot } from "../adapters/types";
import type { Platform } from "../types";
import { adapterFor, metricRecord } from "./analytics";
import { HISTORY_REFRESH_HOURS, historyDue } from "./cadence";

/** The stored row a history upsert merges into. */
export interface ExternalRow {
  external_id: string;
  published_at: string | null;
  metrics: Record<string, number>;
  body?: string;
  permalink?: string | null;
}

/** One adapter history record, tagged with the platform of the account it came from. */
export interface ExternalRecord {
  externalId: string;
  platform: Platform;
  body: string;
  permalink: string | null;
  publishedAt: string;
  metrics: MetricSnapshot;
}

/** The columns one history record writes. */
export interface ExternalValues {
  external_id: string;
  platform: Platform;
  body: string;
  permalink: string | null;
  published_at: string | null;
  metrics: Record<string, number>;
}

/**
 * The values to upsert for one incoming record: the latest metrics win (and
 * add to metrics the platform stopped returning), while the first
 * `published_at` is kept so a resync can never move a post's date.
 */
export function mergeExternalPost(existing: ExternalRow | null, incoming: ExternalRecord): ExternalValues {
  return {
    external_id: incoming.externalId,
    platform: incoming.platform,
    body: incoming.body || existing?.body || "",
    permalink: incoming.permalink ?? existing?.permalink ?? null,
    published_at: existing?.published_at || incoming.publishedAt || null,
    metrics: { ...existing?.metrics, ...metricRecord(incoming.metrics) },
  };
}

/** One connected account whose published history may be read. */
export interface HistoryAccount {
  id: string;
  platform: Platform;
  provider: string | null;
  /** The platform-side account id the history tool reads. */
  externalId: string | null;
  /** The newest fetch of this account's external posts, or null when never fetched. */
  lastFetchedAt: string | null;
}

export interface ExternalPostSyncDeps {
  loadAccounts(): Promise<HistoryAccount[]>;
  listHistory(account: HistoryAccount): Promise<HistoryRecord[]>;
  upsert(account: HistoryAccount, incoming: ExternalRecord): Promise<void>;
  recordFailure(id: string, error: unknown): void;
  now(): Date;
}

export interface ExternalPostSyncResult {
  fetched: number;
  stored: number;
}

/** The pool or an open transaction: history needs to read before it writes. */
export type HistoryDb = Pick<ReturnType<typeof getDb>, "select" | "insert">;

/** Connected accounts, the only ones with a usable platform-side id, with their newest history fetch. */
async function loadHistoryAccounts(): Promise<HistoryAccount[]> {
  const db = getDb();
  const lastFetch = db
    .select({
      accountId: socialExternalPosts.account_id,
      last: max(socialExternalPosts.fetched_at).as("last"),
    })
    .from(socialExternalPosts)
    .groupBy(socialExternalPosts.account_id)
    .as("history_last_fetch");

  return db
    .select({
      id: socialAccounts.id,
      platform: socialAccounts.platform,
      provider: socialAccounts.provider,
      externalId: socialAccounts.external_id,
      lastFetchedAt: lastFetch.last,
    })
    .from(socialAccounts)
    .leftJoin(lastFetch, eq(lastFetch.accountId, socialAccounts.id))
    .where(eq(socialAccounts.status, "connected"))
    .orderBy(asc(socialAccounts.platform), asc(socialAccounts.created_at));
}

/** One account's published history through its adapter; empty when it has no history tool. */
async function readHistory(account: HistoryAccount): Promise<HistoryRecord[]> {
  const adapter = adapterFor(account.provider, account.platform);
  if (!adapter?.listHistory) return [];
  return adapter.listHistory({ account: { externalId: account.externalId } });
}

/**
 * Stores one history record under the unique `(platform, external_id)` key,
 * merging it with the stored row so the first published date survives.
 */
export async function upsertExternalPost(
  account: HistoryAccount,
  incoming: ExternalRecord,
  db: HistoryDb = getDb(),
): Promise<void> {
  const [existing] = await db.select({
    external_id: socialExternalPosts.external_id,
    published_at: socialExternalPosts.published_at,
    body: socialExternalPosts.body,
    permalink: socialExternalPosts.permalink,
    metrics: socialExternalPosts.metrics,
  })
    .from(socialExternalPosts)
    .where(and(
      eq(socialExternalPosts.platform, incoming.platform),
      eq(socialExternalPosts.external_id, incoming.externalId),
    ))
    .limit(1);

  const values = mergeExternalPost(existing ?? null, incoming);
  const fetchedAt = new Date().toISOString();
  await db.insert(socialExternalPosts)
    .values({ account_id: account.id, ...values, fetched_at: fetchedAt })
    .onConflictDoUpdate({
      target: [socialExternalPosts.platform, socialExternalPosts.external_id],
      // Only source-owned columns: a resend refreshes the platform data and
      // keeps the first published date even under a concurrent insert.
      set: {
        account_id: account.id,
        body: values.body,
        permalink: values.permalink,
        published_at: sql`coalesce(${socialExternalPosts.published_at}, excluded.published_at)`,
        metrics: values.metrics,
        fetched_at: fetchedAt,
      },
    });
}

function recordFailure(id: string, error: unknown): void {
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`[social history] ${id}: ${message}`);
}

/**
 * Pulls the connected accounts' published history into
 * `social_external_posts` so posts made outside the studio show up in
 * analytics. One account's failure is recorded and skipped; it never aborts
 * the others.
 */
export async function syncExternalPosts(
  deps: Partial<ExternalPostSyncDeps> = {},
): Promise<ExternalPostSyncResult> {
  const d: ExternalPostSyncDeps = {
    loadAccounts: loadHistoryAccounts,
    listHistory: readHistory,
    upsert: upsertExternalPost,
    recordFailure,
    now: () => new Date(),
    ...deps,
  };

  const now = d.now().toISOString();
  const outcome: ExternalPostSyncResult = { fetched: 0, stored: 0 };
  for (const account of await d.loadAccounts()) {
    // History is a slow side channel: reread an account at most every few hours.
    if (!historyDue(account.lastFetchedAt, now, HISTORY_REFRESH_HOURS)) continue;
    try {
      const records = await d.listHistory(account);
      outcome.fetched += records.length;
      for (const record of records) {
        await d.upsert(account, { platform: account.platform, ...record });
        outcome.stored += 1;
      }
    } catch (error) {
      d.recordFailure(account.id, error);
    }
  }
  return outcome;
}
