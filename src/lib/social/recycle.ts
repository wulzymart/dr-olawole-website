import "server-only";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { socialPostMedia, socialPostTargets, socialPosts } from "@/lib/db/schema";
import type { PostStatus } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How many evergreen posts one pass looks at. */
export const RECYCLE_LIMIT = 10;

/**
 * Whether one evergreen post should be cloned now. It must be published,
 * carry a repeat interval, and have neither published nor been cloned since
 * that interval started. The most recent publish or clone is the anchor, so
 * a post is cloned at most once per interval.
 *
 * `recycledFrom` marks a clone. A published clone is evergreen too, so the
 * chain keeps repeating; it is accepted so a stored post row can be passed as is.
 */
export function recycleDecision(
  post: { status: PostStatus; recycledFrom: string | null },
  lastPublishedAt: string | null,
  lastCloneAt: string | null,
  everyDays: number | null,
  now: string,
): boolean {
  if (post.status !== "published") return false;
  if (!everyDays || !Number.isInteger(everyDays) || everyDays < 1) return false;
  if (!lastPublishedAt) return false;

  const nowMs = Date.parse(now);
  const publishedMs = Date.parse(lastPublishedAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(publishedMs)) return false;

  // A clone after the last publish restarts the interval, so the source post
  // clones at most once per interval. A clone time that cannot be read is
  // treated as not due: cloning early on corrupt data is worse than skipping.
  const cloneMs = lastCloneAt ? Date.parse(lastCloneAt) : Number.NaN;
  if (lastCloneAt && !Number.isFinite(cloneMs)) return false;
  const anchor = Number.isFinite(cloneMs) && cloneMs > publishedMs ? cloneMs : publishedMs;
  return nowMs - anchor >= everyDays * DAY_MS;
}

/** One published post that may be due, with the timestamps the decision needs. */
export interface RecycleCandidate {
  id: string;
  status: PostStatus;
  recycledFrom: string | null;
  everyDays: number | null;
  /** The newest publish across the post's targets. */
  lastPublishedAt: string | null;
  /** When the newest clone of this post was created. */
  lastCloneAt: string | null;
}

export interface RecycleDeps {
  /** Published posts carrying a repeat interval. */
  listCandidates(): Promise<RecycleCandidate[]>;
  /** Clones one post into a fresh draft; returns the new id, or null when it is no longer due. */
  clone(postId: string): Promise<string | null>;
  now(): string;
  /** Logs one post's failure; never aborts the other posts. */
  recordFailure(postId: string, error: unknown): void;
}

/** The newest value for one post among rows keyed by post id. */
function latest(rows: { postId: string | null; at: string | null }[], postId: string): string | null {
  let newest: string | null = null;
  for (const row of rows) {
    if (row.postId !== postId || !row.at) continue;
    if (!newest || row.at > newest) newest = row.at;
  }
  return newest;
}

async function listRecycleCandidates(): Promise<RecycleCandidate[]> {
  const db = getDb();
  const posts = await db.select({
    id: socialPosts.id,
    status: socialPosts.status,
    recycledFrom: socialPosts.recycled_from,
    everyDays: socialPosts.recycle_every_days,
  }).from(socialPosts)
    .where(and(eq(socialPosts.status, "published"), isNotNull(socialPosts.recycle_every_days)))
    .orderBy(asc(socialPosts.updated_at));
  if (posts.length === 0) return [];

  const ids = posts.map((post) => post.id);
  const [publishes, clones] = await Promise.all([
    db.select({ postId: socialPostTargets.post_id, at: socialPostTargets.published_at })
      .from(socialPostTargets)
      .where(and(inArray(socialPostTargets.post_id, ids), isNotNull(socialPostTargets.published_at))),
    db.select({ postId: socialPosts.recycled_from, at: socialPosts.created_at })
      .from(socialPosts)
      .where(inArray(socialPosts.recycled_from, ids)),
  ]);

  return posts.map((post) => ({
    ...post,
    lastPublishedAt: latest(publishes, post.id),
    lastCloneAt: latest(clones, post.id),
  }));
}

/**
 * The post row a recycle writes. It is an inert copy: the text, channels and
 * media are duplicated, but it carries no repeat interval of its own. The
 * source post stays the single evergreen post, so evergreen posts never
 * multiply with each interval.
 */
export function recycledPostValues(
  post: Pick<
    typeof socialPosts.$inferSelect,
    "id" | "title" | "body" | "link_url" | "timezone" | "tags" | "source"
  >,
): typeof socialPosts.$inferInsert {
  return {
    title: post.title,
    body: post.body,
    link_url: post.link_url,
    // A clone starts as a draft: nothing is auto-published.
    status: "draft",
    timezone: post.timezone,
    tags: post.tags,
    recycled_from: post.id,
    source: post.source,
  };
}

/**
 * Clones one evergreen post, its targets and its media into a fresh draft.
 * The post row is locked first, and the decision is made again under the lock,
 * so two workers cannot clone the same post twice.
 */
async function cloneRecycledPost(postId: string): Promise<string | null> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const [post] = await tx.select().from(socialPosts)
      .where(eq(socialPosts.id, postId)).for("update", { skipLocked: true });
    if (!post) return null;

    const [targets, clones, media] = await Promise.all([
      tx.select().from(socialPostTargets).where(eq(socialPostTargets.post_id, postId)),
      tx.select({ at: socialPosts.created_at }).from(socialPosts).where(eq(socialPosts.recycled_from, postId)),
      tx.select().from(socialPostMedia).where(eq(socialPostMedia.post_id, postId)).orderBy(socialPostMedia.position),
    ]);

    const lastPublishedAt = targets
      .flatMap((target) => (target.published_at ? [target.published_at] : []))
      .sort()
      .at(-1) ?? null;
    const lastCloneAt = clones.map((clone) => clone.at).sort().at(-1) ?? null;

    // Re-check under the lock: a publish or a clone may have landed since the scan.
    if (!recycleDecision(
      { status: post.status, recycledFrom: post.recycled_from },
      lastPublishedAt,
      lastCloneAt,
      post.recycle_every_days,
      new Date().toISOString(),
    )) return null;

    const [clone] = await tx.insert(socialPosts).values(recycledPostValues(post)).returning({ id: socialPosts.id });

    if (targets.length > 0) {
      await tx.insert(socialPostTargets).values(targets.map((target) => ({
        post_id: clone.id,
        account_id: target.account_id,
        platform: target.platform,
        kind: target.kind,
        content: target.content,
        title: target.title,
        options: target.options,
        provider: target.provider,
      })));
    }
    if (media.length > 0) {
      await tx.insert(socialPostMedia).values(media.map((item) => ({
        post_id: clone.id,
        media_id: item.media_id,
        position: item.position,
        alt: item.alt,
      })));
    }

    return clone.id;
  });
}

function recordRecycleFailure(postId: string, error: unknown): void {
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`[social recycle] ${postId}: ${message}`);
}

/**
 * Clones the evergreen posts whose interval has elapsed since their most
 * recent publish or clone, at most `limit` clones per pass. Returns how many
 * drafts were created. One post's failure is recorded and never stops the
 * others.
 */
export async function recycleDue(
  limit: number = RECYCLE_LIMIT,
  deps: Partial<RecycleDeps> = {},
): Promise<number> {
  const d: RecycleDeps = {
    listCandidates: listRecycleCandidates,
    clone: cloneRecycledPost,
    now: () => new Date().toISOString(),
    recordFailure: recordRecycleFailure,
    ...deps,
  };

  const now = d.now();
  let recycled = 0;

  for (const candidate of await d.listCandidates()) {
    if (recycled >= limit) break;
    const due = recycleDecision(
      { status: candidate.status, recycledFrom: candidate.recycledFrom },
      candidate.lastPublishedAt,
      candidate.lastCloneAt,
      candidate.everyDays,
      now,
    );
    if (!due) continue;

    try {
      if (await d.clone(candidate.id)) recycled += 1;
    } catch (error) {
      d.recordFailure(candidate.id, error);
    }
  }

  return recycled;
}
