import "server-only";
import { and, asc, eq, getTableColumns, gte, inArray, isNotNull, isNull, lte, notInArray } from "drizzle-orm";
import { DateTime } from "luxon";
import { getDb } from "@/lib/db";
import { postgresCode } from "@/lib/db/errors";
import {
  appConfig,
  socialAccounts,
  socialPostMedia,
  socialPostTargets,
  socialPosts,
  socialScheduleSlots,
  siteSettings,
} from "@/lib/db/schema";
import {
  postInput,
  postPatchInput,
  resolveTargetAccounts,
  type PostInput,
  type PostPatchInput,
  type TargetDraft,
} from "./inputs";
import { postStatus } from "./publish-state";
import { nextSlot, type Occupied, type Slot } from "./queue";
import type { Platform, PostStatus, TargetStatus } from "./types";

/** A request-level failure the dashboard or API can map to a response. */
export class StudioError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "StudioError";
    this.status = status;
  }
}

export type PostSource = "dashboard" | "api" | "mcp" | "article" | "assistant" | "rss";

/** Target statuses that no longer change on their own. */
const TERMINAL_TARGET_STATUSES: TargetStatus[] = ["published", "failed", "skipped", "cancelled"];

/** A cancel or reschedule never touches these: history stays, a live publish is not interrupted. */
const UNTOUCHABLE_TARGET_STATUSES: TargetStatus[] = [...TERMINAL_TARGET_STATUSES, "publishing"];

/** A post with these targets is history in motion: editing or deleting it could lose or duplicate a publish. */
const LOCKED_TARGET_STATUSES: TargetStatus[] = ["published", "publishing"];

const WORKER_LAST_RUN_KEY = "social_worker_last_run";

type AccountRow = Pick<typeof socialAccounts.$inferSelect, "id" | "platform" | "provider">;

/** The pool or an open transaction: both expose the same query builders. */
export type DbHandle = Pick<ReturnType<typeof getDb>, "select" | "insert">;

interface ResolvedTarget {
  platform: Platform;
  kind: TargetDraft["kind"];
  accountId: string;
  provider: AccountRow["provider"] | null;
  content: string;
  title?: string;
  mediaIds: string[];
  options: Record<string, unknown>;
}

async function resolveTargets(db: DbHandle, targets: TargetDraft[]): Promise<ResolvedTarget[]> {
  const accounts: AccountRow[] = await db
    .select({ id: socialAccounts.id, platform: socialAccounts.platform, provider: socialAccounts.provider })
    .from(socialAccounts);

  let resolved: ReturnType<typeof resolveTargetAccounts>;
  try {
    resolved = resolveTargetAccounts(targets, accounts);
  } catch (error) {
    // A missing or ambiguous account is a client mistake, not a server fault.
    throw new StudioError(400, error instanceof Error ? error.message : "Check the target accounts.");
  }

  return resolved.map((target) => ({
    ...target,
    provider: accounts.find((account) => account.id === target.accountId)?.provider ?? null,
  }));
}

/** Inserts the media rows for one post, keeping one row per media id. */
async function insertPostMedia(db: DbHandle, postId: string, targets: { mediaIds: string[] }[]): Promise<void> {
  const mediaIds = [...new Set(targets.flatMap((target) => target.mediaIds))];
  if (mediaIds.length === 0) return;
  await db.insert(socialPostMedia).values(
    mediaIds.map((mediaId, position) => ({ post_id: postId, media_id: mediaId, position })),
  );
}

/** Finds the post a previous request stored under this idempotency key, if any. */
async function findByIdempotencyKey(key: string, db: DbHandle = getDb()): Promise<{ id: string } | null> {
  const [post] = await db.select({ id: socialPosts.id }).from(socialPosts)
    .where(eq(socialPosts.idempotency_key, key)).limit(1);
  return post ?? null;
}

export interface CreatePostOptions {
  /** A client-chosen key: a replay returns the post the first request created. */
  idempotencyKey?: string;
  /** The article this post was repurposed from. */
  articleId?: string;
}

export async function createPost(
  input: PostInput,
  source: PostSource = "dashboard",
  options: CreatePostOptions = {},
  /** The pool, or the transaction that should own every write of this create. */
  db: DbHandle = getDb(),
): Promise<{ id: string }> {
  const data = postInput.parse(input);
  const idempotencyKey = options.idempotencyKey;

  if (idempotencyKey) {
    const existing = await findByIdempotencyKey(idempotencyKey, db);
    if (existing) return existing;
  }

  const targets = await resolveTargets(db, data.targets);
  const scheduledAt = data.scheduledAt;
  const status: "scheduled" | "draft" = scheduledAt ? "scheduled" : "draft";

  let postId: string;
  try {
    const [post] = await db.insert(socialPosts).values({
      title: data.title,
      body: data.body,
      link_url: data.linkUrl,
      status,
      scheduled_at: scheduledAt,
      source,
      tags: data.tags,
      article_id: options.articleId ?? null,
      idempotency_key: idempotencyKey ?? null,
      recycle_every_days: data.recycleEveryDays ?? null,
    }).returning({ id: socialPosts.id });
    postId = post.id;
  } catch (error) {
    // Two requests with the same key raced: the other one inserted first, so
    // the unique constraint fired. Return what it created.
    if (idempotencyKey && postgresCode(error) === "23505") {
      const existing = await findByIdempotencyKey(idempotencyKey, db);
      if (existing) return existing;
    }
    throw error;
  }

  await db.insert(socialPostTargets).values(targets.map((target) => ({
    post_id: postId,
    account_id: target.accountId,
    platform: target.platform,
    kind: target.kind,
    content: target.content,
    title: target.title ?? null,
    options: target.options,
    status,
    scheduled_at: scheduledAt,
    provider: target.provider,
  })));
  await insertPostMedia(db, postId, targets);

  return { id: postId };
}

export async function updatePost(id: string, input: PostPatchInput): Promise<void> {
  const data = postPatchInput.parse(input);
  const db = getDb();

  await db.transaction(async (tx) => {
    // Lock the post and its targets for the whole read-check-write. A worker
    // claim uses `for update skip locked`, so it cannot turn a target into
    // `publishing` between the guard and the replace below.
    const [existing] = await tx.select().from(socialPosts)
      .where(eq(socialPosts.id, id)).for("update");
    if (!existing) throw new StudioError(404, "Post not found.");

    // Any edit is refused once a target has gone out or is going out: replacing
    // targets would delete a publishing row, and even a body edit would change
    // what the remaining targets publish.
    const current = await tx.select({ status: socialPostTargets.status })
      .from(socialPostTargets).where(eq(socialPostTargets.post_id, id)).for("update");
    if (current.some((target) => LOCKED_TARGET_STATUSES.includes(target.status))) {
      throw new StudioError(409, "A post with published or publishing targets cannot be edited.");
    }

    const patch: Partial<typeof socialPosts.$inferInsert> = {};
    if (data.title !== undefined) patch.title = data.title;
    if (data.body !== undefined) patch.body = data.body;
    if (data.linkUrl !== undefined) patch.link_url = data.linkUrl;
    if (data.tags !== undefined) patch.tags = data.tags;
    if (data.recycleEveryDays !== undefined) patch.recycle_every_days = data.recycleEveryDays;
    if (data.scheduledAt !== undefined) {
      patch.scheduled_at = data.scheduledAt;
      patch.status = data.scheduledAt ? "scheduled" : "draft";
    }
    if (Object.keys(patch).length > 0) {
      await tx.update(socialPosts).set(patch).where(eq(socialPosts.id, id));
    }

    if (data.scheduledAt !== undefined && data.targets === undefined) {
      await tx.update(socialPostTargets)
        .set({ scheduled_at: data.scheduledAt, status: data.scheduledAt ? "scheduled" : "draft" })
        .where(and(
          eq(socialPostTargets.post_id, id),
          inArray(socialPostTargets.status, ["draft", "scheduled"]),
        ));
    }

    if (data.targets !== undefined) {
      const targets = await resolveTargets(tx, data.targets);
      const scheduledAt = data.scheduledAt !== undefined ? data.scheduledAt : existing.scheduled_at;
      const targetStatus: "scheduled" | "draft" = scheduledAt ? "scheduled" : "draft";
      await tx.delete(socialPostTargets).where(eq(socialPostTargets.post_id, id));
      await tx.delete(socialPostMedia).where(eq(socialPostMedia.post_id, id));
      await tx.insert(socialPostTargets).values(targets.map((target) => ({
        post_id: id,
        account_id: target.accountId,
        platform: target.platform,
        kind: target.kind,
        content: target.content,
        title: target.title ?? null,
        options: target.options,
        status: targetStatus,
        scheduled_at: scheduledAt,
        provider: target.provider,
      })));
      await insertPostMedia(tx, id, targets);
    }
  });

  await recomputePostStatus(id);
}

export async function cancelPost(id: string): Promise<void> {
  await getDb().update(socialPostTargets)
    .set({ status: "cancelled" })
    .where(and(eq(socialPostTargets.post_id, id), notInArray(socialPostTargets.status, UNTOUCHABLE_TARGET_STATUSES)));
  await recomputePostStatus(id);
}

/** Target statuses a "publish now" brings forward; live publishes and history stay untouched. */
const PUBLISHABLE_TARGET_STATUSES: TargetStatus[] = ["draft", "scheduled", "failed"];

/**
 * Brings a post's pending targets forward to now so the worker publishes them
 * on its next run. Locks the post first, so a concurrent publish or edit sees
 * a consistent set of targets. Refuses when nothing is left to publish.
 */
export async function publishPost(id: string): Promise<void> {
  await getDb().transaction(async (tx) => {
    const [post] = await tx.select().from(socialPosts)
      .where(eq(socialPosts.id, id)).for("update");
    if (!post) throw new StudioError(404, "Post not found.");

    const targets = await tx.select({ status: socialPostTargets.status })
      .from(socialPostTargets).where(eq(socialPostTargets.post_id, id)).for("update");
    if (targets.length === 0) throw new StudioError(409, "Add at least one network before publishing.");
    if (!targets.some((target) => PUBLISHABLE_TARGET_STATUSES.includes(target.status))) {
      throw new StudioError(409, "Every network on this post has already been handled.");
    }

    const at = new Date().toISOString();
    await tx.update(socialPostTargets)
      .set({ scheduled_at: at, status: "scheduled", next_attempt_at: null })
      .where(and(
        eq(socialPostTargets.post_id, id),
        inArray(socialPostTargets.status, PUBLISHABLE_TARGET_STATUSES),
      ));
    await tx.update(socialPosts).set({ scheduled_at: at, status: "scheduled" }).where(eq(socialPosts.id, id));
  });
}

/**
 * Deletes a post that has no published or publishing targets. The foreign
 * keys cascade, so its targets and media links go with it.
 */
export async function deletePost(id: string): Promise<void> {
  const db = getDb();

  await db.transaction(async (tx) => {
    // The same lock as updatePost: a claim in between would leave a publishing
    // row behind a cascade delete.
    const [existing] = await tx.select().from(socialPosts)
      .where(eq(socialPosts.id, id)).for("update");
    if (!existing) throw new StudioError(404, "Post not found.");

    const targets = await tx.select({ status: socialPostTargets.status })
      .from(socialPostTargets).where(eq(socialPostTargets.post_id, id)).for("update");
    if (targets.some((target) => LOCKED_TARGET_STATUSES.includes(target.status))) {
      throw new StudioError(409, "A post with published or publishing targets cannot be deleted.");
    }

    await tx.delete(socialPosts).where(eq(socialPosts.id, id));
  });
}

/**
 * Moves one target to a new time and re-derives the post's position. The
 * target row is locked first, so a worker claim cannot make it `publishing`
 * between the status check and the update.
 */
export async function rescheduleTarget(targetId: string, scheduledAt: string): Promise<string> {
  const at = new Date(scheduledAt).toISOString();
  const db = getDb();
  let postId = "";

  await db.transaction(async (tx) => {
    const [target] = await tx.select().from(socialPostTargets)
      .where(eq(socialPostTargets.id, targetId)).for("update");
    if (!target) throw new StudioError(404, "That post could not be found.");
    if (target.status !== "draft" && target.status !== "scheduled") {
      throw new StudioError(409, "This post can no longer be moved.");
    }
    postId = target.post_id;

    await tx.update(socialPostTargets)
      .set({ scheduled_at: at, status: "scheduled" })
      .where(and(
        eq(socialPostTargets.id, targetId),
        inArray(socialPostTargets.status, ["draft", "scheduled"]),
      ));

    const [upcoming] = await tx.select({ at: socialPostTargets.scheduled_at })
      .from(socialPostTargets)
      .where(and(
        eq(socialPostTargets.post_id, target.post_id),
        inArray(socialPostTargets.status, ["draft", "scheduled", "publishing"]),
        isNotNull(socialPostTargets.scheduled_at),
      ))
      .orderBy(asc(socialPostTargets.scheduled_at))
      .limit(1);
    if (upcoming?.at) {
      await tx.update(socialPosts).set({ scheduled_at: upcoming.at }).where(eq(socialPosts.id, target.post_id));
    }
  });

  await recomputePostStatus(postId);
  return postId;
}

export interface PostFilters {
  from?: string;
  to?: string;
  status?: PostStatus;
  platform?: Platform;
  /** Only the posts with no scheduled time (drafts and ideas). */
  unscheduled?: boolean;
}

export async function listPosts(filters: PostFilters = {}) {
  const conditions = [];
  if (filters.from) conditions.push(gte(socialPosts.scheduled_at, filters.from));
  if (filters.to) conditions.push(lte(socialPosts.scheduled_at, filters.to));
  if (filters.status) conditions.push(eq(socialPosts.status, filters.status));
  if (filters.platform) conditions.push(eq(socialPostTargets.platform, filters.platform));
  if (filters.unscheduled) conditions.push(isNull(socialPosts.scheduled_at));

  return getDb().selectDistinct(getTableColumns(socialPosts))
    .from(socialPosts)
    .innerJoin(socialPostTargets, eq(socialPostTargets.post_id, socialPosts.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(socialPosts.scheduled_at);
}

export type PostWithTargets = typeof socialPosts.$inferSelect & {
  targets: (typeof socialPostTargets.$inferSelect)[];
  media: (typeof socialPostMedia.$inferSelect)[];
};

export async function getPost(id: string): Promise<PostWithTargets | null> {
  const db = getDb();
  const [post] = await db.select().from(socialPosts).where(eq(socialPosts.id, id));
  if (!post) return null;
  const [targets, media] = await Promise.all([
    db.select().from(socialPostTargets).where(eq(socialPostTargets.post_id, id)),
    db.select().from(socialPostMedia).where(eq(socialPostMedia.post_id, id)).orderBy(socialPostMedia.position),
  ]);
  return { ...post, targets, media };
}

export async function recomputePostStatus(postId: string): Promise<PostStatus> {
  const db = getDb();
  const targets = await db.select({ status: socialPostTargets.status })
    .from(socialPostTargets).where(eq(socialPostTargets.post_id, postId));
  // postStatus ignores cancelled targets, so an all-cancelled post would read
  // as a draft; keep the cancellation visible instead.
  const status: PostStatus = targets.length > 0 && targets.every((target) => target.status === "cancelled")
    ? "cancelled"
    : postStatus(targets);
  await db.update(socialPosts).set({ status }).where(eq(socialPosts.id, postId));
  return status;
}

/**
 * Fills unscheduled targets with the next free queue slots. Returns the
 * earliest scheduled time once every target has one.
 */
export async function enqueueTargets(postId: string): Promise<string> {
  const db = getDb();
  const [[site], slotRows, [post], targets, occupiedRows] = await Promise.all([
    db.select({ timezone: siteSettings.timezone }).from(siteSettings).where(eq(siteSettings.id, 1)),
    db.select().from(socialScheduleSlots).where(eq(socialScheduleSlots.active, true)),
    db.select().from(socialPosts).where(eq(socialPosts.id, postId)),
    db.select().from(socialPostTargets).where(eq(socialPostTargets.post_id, postId)),
    db.select({
      at: socialPostTargets.scheduled_at,
      platform: socialPostTargets.platform,
      accountId: socialPostTargets.account_id,
    }).from(socialPostTargets).where(and(
      eq(socialPostTargets.status, "scheduled"),
      isNotNull(socialPostTargets.scheduled_at),
    )),
  ]);
  if (!post) throw new StudioError(404, "Post not found.");

  const slots: Slot[] = slotRows.map((slot) => ({
    weekday: slot.weekday,
    time: slot.time,
    platform: slot.platform,
    accountId: slot.account_id,
    capacity: slot.capacity,
    active: slot.active,
  }));
  const occupied: Occupied[] = occupiedRows.map((row) => ({
    at: row.at!,
    platform: row.platform,
    accountId: row.accountId,
  }));

  const zone = site?.timezone ?? "Africa/Lagos";
  const from = DateTime.now().setZone(zone);
  const times = targets.flatMap((target) => (target.scheduled_at ? [target.scheduled_at] : []));

  for (const target of targets) {
    if (target.scheduled_at || TERMINAL_TARGET_STATUSES.includes(target.status)) continue;
    const at = nextSlot(slots, occupied, from, target.platform, target.account_id);
    if (!at) throw new StudioError(409, "No queue slot is available.");
    await db.update(socialPostTargets)
      .set({ scheduled_at: at, status: "scheduled" })
      .where(eq(socialPostTargets.id, target.id));
    occupied.push({ at, platform: target.platform, accountId: target.account_id });
    times.push(at);
  }

  const earliest = times.sort()[0];
  if (!earliest) throw new StudioError(409, "No queue slot is available.");

  await db.update(socialPosts).set({ status: "scheduled", scheduled_at: earliest }).where(eq(socialPosts.id, postId));
  return earliest;
}

/** Records when the publishing worker last completed, for the status strip. */
export async function recordWorkerRun(at: string): Promise<void> {
  await getDb().insert(appConfig)
    .values({ key: WORKER_LAST_RUN_KEY, value: at })
    .onConflictDoUpdate({ target: appConfig.key, set: { value: at } });
}
