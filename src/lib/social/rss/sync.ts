import "server-only";
import { eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { socialFeeds, socialPosts } from "@/lib/db/schema";
import type { PostInput } from "../inputs";
import { createPost } from "../posts";
import { PLATFORMS, TARGET_KINDS, type Platform, type TargetKind } from "../types";
import { newFeedItems, parseFeed, type FeedItem } from "./parse";

/** A feed is polled at most once per this many minutes. */
export const FEED_REFRESH_MINUTES = 15;

/** The body used when the owner saved no template. */
export const DEFAULT_FEED_TEMPLATE = "{{title}}\n\n{{content}}\n\n{{link}}";

const FEED_TIMEOUT_MS = 15_000;

/** One channel a feed's drafts are posted to; the account is resolved at create time. */
export interface FeedTarget {
  platform: Platform;
  kind: TargetKind;
}

/** One feed row as the poller needs it. */
export interface FeedRow {
  id: string;
  url: string;
  title: string;
  targets: FeedTarget[];
  template: string;
  lastSeenGuid: string | null;
}

/** What a poll writes back to one feed. */
export interface FeedState {
  lastSeenGuid: string | null;
  checkedAt: string;
  /** The feed's own title, when the document carries one. */
  title?: string;
}

export interface FeedSyncDeps {
  /** Active feeds that are due for a poll. */
  listFeeds(now: Date): Promise<FeedRow[]>;
  /** Reads the feed document over HTTP. */
  load(url: string): Promise<string>;
  /**
   * The stored post identities among these keys. A key is an item's link, or
   * its title when the item has no link, so an item that already has a post is
   * never imported twice after the marker leaves the feed window.
   */
  findExistingLinks(keys: string[]): Promise<Set<string>>;
  /** Creates one draft post; the RSS source is the caller's default. */
  create(input: PostInput): Promise<{ id: string }>;
  /** Stores the poll result on the feed row. */
  save(feedId: string, state: FeedState): Promise<unknown>;
  now(): Date;
  /** Logs a feed-level or item-level failure; never aborts the other feeds. */
  recordFailure(feedId: string, error: unknown): void;
}

const feedTarget = z.object({
  platform: z.enum(PLATFORMS),
  kind: z.enum(TARGET_KINDS).default("post"),
});

/** The stored jsonb targets that are still well formed; anything else is dropped. */
export function feedTargetList(value: unknown): FeedTarget[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const parsed = feedTarget.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

/** Whether a feed's last check is old enough to poll again. */
export function feedDue(lastCheckedAt: string | null, now: Date): boolean {
  if (!lastCheckedAt) return true;
  const last = new Date(lastCheckedAt).getTime();
  if (Number.isNaN(last)) return true;
  return now.getTime() - last >= FEED_REFRESH_MINUTES * 60_000;
}

/** Fills the feed template; an unknown placeholder is left as written. */
export function templateBody(template: string, item: FeedItem): string {
  return (template.trim() || DEFAULT_FEED_TEMPLATE).replace(
    /\{\{(title|link|content)\}\}/g,
    (_match, key: "title" | "link" | "content") => item[key],
  );
}

/**
 * Most feeds list their newest item first, while `newFeedItems` walks forward
 * from the marker. Put the items in oldest-first order before slicing, so a
 * newest-first feed still yields its new items instead of nothing.
 */
function chronological(items: FeedItem[]): FeedItem[] {
  const dated = items.filter((item) => item.publishedAt);
  if (dated.length < 2) return items;
  const newestFirst = dated[0].publishedAt! > dated[dated.length - 1].publishedAt!;
  return newestFirst ? [...items].reverse() : items;
}

async function listDueFeeds(now: Date): Promise<FeedRow[]> {
  const rows = await getDb().select().from(socialFeeds).where(eq(socialFeeds.active, true));
  return rows.filter((row) => feedDue(row.last_checked_at, now)).map((row) => ({
    id: row.id,
    url: row.url,
    title: row.title,
    targets: feedTargetList(row.targets),
    template: row.template,
    lastSeenGuid: row.last_seen_guid,
  }));
}

async function loadFeed(url: string): Promise<string> {
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(FEED_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Feed returned HTTP ${response.status}.`);
  return response.text();
}

/** What identifies one item against stored posts: its link, else its title. */
function identityKeys(item: FeedItem): string[] {
  const key = item.link || item.title;
  return key ? [key] : [];
}

/** The stored identities (link or title) among the given keys. */
async function findExistingPostKeys(keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const wanted = new Set(keys);
  const rows = await getDb().select({ link: socialPosts.link_url, title: socialPosts.title })
    .from(socialPosts)
    .where(or(inArray(socialPosts.link_url, keys), inArray(socialPosts.title, keys)));
  return new Set(rows
    .flatMap((row) => [row.link, row.title])
    .filter((value): value is string => typeof value === "string" && value !== "" && wanted.has(value)));
}

async function createFeedDraft(input: PostInput): Promise<{ id: string }> {
  return createPost(input, "rss");
}

async function saveFeed(feedId: string, state: FeedState): Promise<void> {
  await getDb().update(socialFeeds).set({
    last_seen_guid: state.lastSeenGuid,
    last_checked_at: state.checkedAt,
    ...(state.title ? { title: state.title } : {}),
  }).where(eq(socialFeeds.id, feedId));
}

function recordFeedFailure(feedId: string, error: unknown): void {
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`[social feeds] ${feedId}: ${message}`);
}

/**
 * Polls due feeds and turns each unseen item into a draft post for the feed's
 * channels. Drafts only: nothing here schedules or publishes. A feed that
 * fails is recorded and skipped; an item that fails stops that feed so the
 * next poll retries it from the same marker.
 */
export async function syncFeeds(deps: Partial<FeedSyncDeps> = {}): Promise<{ feeds: number; drafts: number }> {
  const d: FeedSyncDeps = {
    listFeeds: listDueFeeds,
    load: loadFeed,
    findExistingLinks: findExistingPostKeys,
    create: createFeedDraft,
    save: saveFeed,
    now: () => new Date(),
    recordFailure: recordFeedFailure,
    ...deps,
  };

  const now = d.now();
  const checkedAt = now.toISOString();
  let feeds = 0;
  let drafts = 0;

  for (const feed of await d.listFeeds(now)) {
    let parsed;
    try {
      parsed = parseFeed(await d.load(feed.url));
    } catch (error) {
      d.recordFailure(feed.id, error);
      await d.save(feed.id, { lastSeenGuid: feed.lastSeenGuid, checkedAt });
      continue;
    }
    feeds += 1;

    const fresh = newFeedItems(chronological(parsed.items), feed.lastSeenGuid);
    let existing: Set<string>;
    try {
      existing = await d.findExistingLinks(fresh.flatMap(identityKeys));
    } catch (error) {
      // Without the dedupe check an old item could be imported again: skip this feed.
      d.recordFailure(feed.id, error);
      await d.save(feed.id, {
        lastSeenGuid: feed.lastSeenGuid,
        checkedAt,
        ...(parsed.title ? { title: parsed.title } : {}),
      });
      continue;
    }

    let marker = feed.lastSeenGuid;
    const imported = new Set<string>();
    for (const item of fresh) {
      const keys = identityKeys(item);
      if (keys.some((key) => existing.has(key) || imported.has(key))) {
        // It already has a draft: move the marker past it instead of importing again.
        marker = item.guid;
        continue;
      }
      const body = templateBody(feed.template, item);
      try {
        await d.create({
          title: item.title,
          body,
          linkUrl: item.link || null,
          scheduledAt: null,
          tags: [],
          targets: feed.targets.map((target) => ({
            platform: target.platform,
            kind: target.kind,
            content: body,
            mediaIds: [],
            options: {},
          })),
        });
        drafts += 1;
        marker = item.guid;
        keys.forEach((key) => imported.add(key));
      } catch (error) {
        d.recordFailure(feed.id, error);
        break;
      }
    }

    await d.save(feed.id, {
      lastSeenGuid: marker,
      checkedAt,
      ...(parsed.title ? { title: parsed.title } : {}),
    });
  }

  return { feeds, drafts };
}
