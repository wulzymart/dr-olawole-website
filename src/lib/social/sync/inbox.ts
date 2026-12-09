import "server-only";
import { and, asc, desc, eq, gte, inArray, isNotNull, max } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { socialAccounts, socialInboxItems, socialPostTargets } from "@/lib/db/schema";
import { registerBuiltInEngagementAdapters } from "../adapters/composio/engagement/adapter";
import { getEngagementAdapter } from "../adapters/registry";
import type { EngagementAdapter, InboxKind, InboxRecord } from "../adapters/types";
import type { Platform, TargetKind } from "../types";
import { enqueueEvent } from "../webhooks/dispatch";
import type { WebhookEvent } from "../webhooks/service";

/** How far back an inbox sync reads posts and starts its first window. */
export const INBOX_SYNC_WINDOW_DAYS = 14;

/** At most this many recent posts per account go into one inbox read (Composio quota). */
export const INBOX_POST_LIMIT = 5;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The stored local state of an inbox row that a platform resend must never overwrite. */
export interface InboxRow {
  external_id: string;
  read: boolean;
  replied_at: string | null;
  reply_body: string | null;
}

/** The columns one inbox record writes. */
export interface InboxValues {
  external_id: string;
  kind: InboxKind;
  author_name: string;
  author_avatar: string | null;
  body: string;
  permalink: string | null;
  parent_external_id: string | null;
  received_at: string;
  read: boolean;
  replied_at: string | null;
  reply_body: string | null;
}

/**
 * The values to upsert for one incoming record: platform fields are refreshed,
 * while the owner's local read/reply state survives a resend.
 */
export function mergeInboxItem(existing: InboxRow | null, incoming: InboxRecord): InboxValues {
  return {
    external_id: incoming.externalId,
    kind: incoming.kind,
    author_name: incoming.authorName,
    author_avatar: incoming.authorAvatar ?? null,
    body: incoming.body,
    permalink: incoming.permalink ?? null,
    parent_external_id: incoming.parentExternalId ?? null,
    received_at: incoming.receivedAt,
    read: existing?.read ?? false,
    replied_at: existing?.replied_at ?? null,
    reply_body: existing?.reply_body ?? null,
  };
}

/**
 * The platform-owned columns a resend may refresh. The owner's local
 * read/replied state is deliberately absent: a concurrent mark-read or reply
 * must never be reverted by an inbox sync.
 */
export function platformInboxValues(incoming: InboxRecord): Omit<InboxValues, "read" | "replied_at" | "reply_body"> {
  return {
    external_id: incoming.externalId,
    kind: incoming.kind,
    author_name: incoming.authorName,
    author_avatar: incoming.authorAvatar ?? null,
    body: incoming.body,
    permalink: incoming.permalink ?? null,
    parent_external_id: incoming.parentExternalId ?? null,
    received_at: incoming.receivedAt,
  };
}

/** One published target an inbox read may use for an account. */
export interface InboxPost {
  providerPostId: string;
  kind: TargetKind;
}

/** One connected account and everything the sync needs to read its inbox. */
export interface InboxAccount {
  id: string;
  platform: Platform;
  provider: string | null;
  /** The platform-side account id (page id, IG user id, author URN). */
  externalId: string | null;
  /** The newest published posts in the window, newest first, at most `INBOX_POST_LIMIT`. */
  posts: InboxPost[];
  /** The newest stored `received_at` for this account, or null when never synced. */
  lastReceivedAt: string | null;
}

/** The read payload shared by every inbox adapter. */
export interface InboxListInput {
  since: string;
  posts: InboxPost[];
}

export type InboxUpsertResult = "inserted" | "updated";

export interface InboxSyncDeps {
  /** Connected accounts with an engagement adapter, their recent posts and newest stored item. */
  loadAccounts(windowStart: string): Promise<InboxAccount[]>;
  listInbox(account: InboxAccount, input: InboxListInput): Promise<InboxRecord[]>;
  upsert(account: InboxAccount, incoming: InboxRecord): Promise<InboxUpsertResult>;
  /** Announces a newly stored item; webhooks are a side channel, never a reason to fail. */
  emit(event: WebhookEvent, payload: unknown): Promise<void>;
  recordFailure(id: string, error: unknown): void;
  now(): Date;
}

export interface InboxSyncResult {
  fetched: number;
  inserted: number;
  updated: number;
}

function providerOf(provider: string | null): "composio" | "direct" {
  return provider === "direct" ? "direct" : "composio";
}

/** The platform's engagement adapter, installing the built-ins on first use. */
function engagementFor(provider: string | null, platform: Platform): EngagementAdapter | null {
  registerBuiltInEngagementAdapters();
  return getEngagementAdapter(providerOf(provider), platform);
}

/**
 * One day of overlap before the newest stored item, so late comments and
 * edits are still read; the start of the window when nothing is stored.
 */
function inboxSince(lastReceivedAt: string | null, windowStart: string): string {
  if (!lastReceivedAt) return windowStart;
  const last = new Date(lastReceivedAt);
  if (Number.isNaN(last.getTime())) return windowStart;
  return new Date(last.getTime() - DAY_MS).toISOString();
}

/**
 * The newest posts per account, capped at the per-read quota. Rows arrive
 * newest first from the query; entries without an account or post id are
 * skipped because no inbox tool can use them.
 */
export function capPosts(
  rows: { accountId: string | null; providerPostId: string | null; kind: TargetKind }[],
): Map<string, InboxPost[]> {
  const byAccount = new Map<string, InboxPost[]>();
  for (const row of rows) {
    if (!row.accountId || !row.providerPostId) continue;
    const posts = byAccount.get(row.accountId) ?? [];
    if (posts.length >= INBOX_POST_LIMIT) continue;
    posts.push({ providerPostId: row.providerPostId, kind: row.kind });
    byAccount.set(row.accountId, posts);
  }
  return byAccount;
}

/**
 * Connected accounts whose platform can read an inbox, with the posts and the
 * newest stored item each read needs.
 */
async function loadInboxAccounts(windowStart: string): Promise<InboxAccount[]> {
  const db = getDb();
  const rows = await db.select({
    id: socialAccounts.id,
    platform: socialAccounts.platform,
    provider: socialAccounts.provider,
    externalId: socialAccounts.external_id,
  })
    .from(socialAccounts)
    .where(eq(socialAccounts.status, "connected"))
    .orderBy(asc(socialAccounts.platform), asc(socialAccounts.created_at));

  const readable = rows.filter((row) => {
    const adapter = engagementFor(row.provider, row.platform);
    return adapter !== null && adapter.inboxKinds().length > 0;
  });
  if (readable.length === 0) return [];
  const ids = readable.map((row) => row.id);

  const [posts, latest] = await Promise.all([
    db.select({
      accountId: socialPostTargets.account_id,
      providerPostId: socialPostTargets.provider_post_id,
      kind: socialPostTargets.kind,
    })
      .from(socialPostTargets)
      .where(and(
        inArray(socialPostTargets.account_id, ids),
        eq(socialPostTargets.status, "published"),
        isNotNull(socialPostTargets.provider_post_id),
        gte(socialPostTargets.published_at, windowStart),
      ))
      .orderBy(desc(socialPostTargets.published_at)),
    db.select({
      accountId: socialInboxItems.account_id,
      last: max(socialInboxItems.received_at).as("last"),
    })
      .from(socialInboxItems)
      .where(inArray(socialInboxItems.account_id, ids))
      .groupBy(socialInboxItems.account_id),
  ]);

  const postsByAccount = capPosts(posts);
  const lastByAccount = new Map(latest.map((row) => [row.accountId, row.last]));

  return readable.map((row) => ({
    id: row.id,
    platform: row.platform,
    provider: row.provider,
    externalId: row.externalId,
    posts: postsByAccount.get(row.id) ?? [],
    lastReceivedAt: lastByAccount.get(row.id) ?? null,
  }));
}

/**
 * One provider inbox read through the account's adapter. The adapter meters
 * every tool call it makes (one per post), so the sync never counts them.
 */
async function readInbox(account: InboxAccount, input: InboxListInput): Promise<InboxRecord[]> {
  const adapter = engagementFor(account.provider, account.platform);
  if (!adapter || adapter.inboxKinds().length === 0) return [];
  return adapter.listInbox({
    since: input.since,
    account: { externalId: account.externalId },
    posts: input.posts,
  });
}

/**
 * Stores one inbox record under the unique `(platform, external_id)` key,
 * keeping the owner's local state, and reports which branch it took.
 */
export async function upsertInboxItem(
  account: InboxAccount,
  incoming: InboxRecord,
  db: Pick<ReturnType<typeof getDb>, "select" | "insert"> = getDb(),
): Promise<InboxUpsertResult> {
  const [existing] = await db.select({
    external_id: socialInboxItems.external_id,
    read: socialInboxItems.read,
    replied_at: socialInboxItems.replied_at,
    reply_body: socialInboxItems.reply_body,
  })
    .from(socialInboxItems)
    .where(and(
      eq(socialInboxItems.platform, account.platform),
      eq(socialInboxItems.external_id, incoming.externalId),
    ))
    .limit(1);

  const values = mergeInboxItem(existing ?? null, incoming);
  await db.insert(socialInboxItems).values({
    account_id: account.id,
    platform: account.platform,
    ...values,
  }).onConflictDoUpdate({
    target: [socialInboxItems.platform, socialInboxItems.external_id],
    set: { account_id: account.id, ...platformInboxValues(incoming) },
  });

  return existing ? "updated" : "inserted";
}

function recordFailure(id: string, error: unknown): void {
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`[social inbox] ${id}: ${message}`);
}

/** Queues an inbox event without ever failing the sync that produced it. */
async function emitInboxEvent(event: WebhookEvent, payload: unknown): Promise<void> {
  try {
    await enqueueEvent(event, payload);
  } catch (error) {
    recordFailure("webhooks", error);
  }
}

/**
 * Pulls comments and mentions for connected accounts into
 * `social_inbox_items`. One account's failure is recorded and skipped; it
 * never aborts the others.
 */
export async function syncInbox(deps: Partial<InboxSyncDeps> = {}): Promise<InboxSyncResult> {
  const d: InboxSyncDeps = {
    loadAccounts: loadInboxAccounts,
    listInbox: readInbox,
    upsert: upsertInboxItem,
    emit: emitInboxEvent,
    recordFailure,
    now: () => new Date(),
    ...deps,
  };

  const windowStart = new Date(d.now().getTime() - INBOX_SYNC_WINDOW_DAYS * DAY_MS).toISOString();
  const outcome: InboxSyncResult = { fetched: 0, inserted: 0, updated: 0 };

  for (const account of await d.loadAccounts(windowStart)) {
    try {
      const since = inboxSince(account.lastReceivedAt, windowStart);
      const records = await d.listInbox(account, { since, posts: account.posts });
      outcome.fetched += records.length;
      for (const incoming of records) {
        const result = await d.upsert(account, incoming);
        if (result === "inserted") {
          outcome.inserted += 1;
          await d.emit("inbox.message", { platform: account.platform, externalId: incoming.externalId });
        } else {
          outcome.updated += 1;
        }
      }
    } catch (error) {
      d.recordFailure(account.id, error);
    }
  }

  return outcome;
}
