import "server-only";
import { and, eq, getTableColumns, gte, isNotNull, lte, notInArray } from "drizzle-orm";
import { DateTime } from "luxon";
import { getDb } from "@/lib/db";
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

async function resolveTargets(targets: TargetDraft[]): Promise<ResolvedTarget[]> {
  const accounts: AccountRow[] = await getDb()
    .select({ id: socialAccounts.id, platform: socialAccounts.platform, provider: socialAccounts.provider })
    .from(socialAccounts);
  return resolveTargetAccounts(targets, accounts).map((target) => ({
    ...target,
    provider: accounts.find((account) => account.id === target.accountId)?.provider ?? null,
  }));
}

/** Inserts the media rows for one post, keeping one row per media id. */
async function insertPostMedia(postId: string, targets: { mediaIds: string[] }[]): Promise<void> {
  const mediaIds = [...new Set(targets.flatMap((target) => target.mediaIds))];
  if (mediaIds.length === 0) return;
  await getDb().insert(socialPostMedia).values(
    mediaIds.map((mediaId, position) => ({ post_id: postId, media_id: mediaId, position })),
  );
}

export async function createPost(input: PostInput, source: PostSource = "dashboard"): Promise<{ id: string }> {
  const data = postInput.parse(input);
  const targets = await resolveTargets(data.targets);
  const scheduledAt = data.scheduledAt;
  const status: "scheduled" | "draft" = scheduledAt ? "scheduled" : "draft";

  const [post] = await getDb().insert(socialPosts).values({
    title: data.title,
    body: data.body,
    link_url: data.linkUrl,
    status,
    scheduled_at: scheduledAt,
    source,
    tags: data.tags,
  }).returning({ id: socialPosts.id });

  await getDb().insert(socialPostTargets).values(targets.map((target) => ({
    post_id: post.id,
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
  await insertPostMedia(post.id, targets);

  return { id: post.id };
}

export async function updatePost(id: string, input: PostPatchInput): Promise<void> {
  const data = postPatchInput.parse(input);
  const db = getDb();
  const [existing] = await db.select().from(socialPosts).where(eq(socialPosts.id, id));
  if (!existing) throw new StudioError(404, "Post not found.");

  // Any edit is refused once a target has gone out or is going out: replacing
  // targets would delete a publishing row, and even a body edit would change
  // what the remaining targets publish.
  const current = await db.select({ status: socialPostTargets.status })
    .from(socialPostTargets).where(eq(socialPostTargets.post_id, id));
  if (current.some((target) => LOCKED_TARGET_STATUSES.includes(target.status))) {
    throw new StudioError(409, "A post with published or publishing targets cannot be edited.");
  }

  const patch: Partial<typeof socialPosts.$inferInsert> = {};
  if (data.title !== undefined) patch.title = data.title;
  if (data.body !== undefined) patch.body = data.body;
  if (data.linkUrl !== undefined) patch.link_url = data.linkUrl;
  if (data.tags !== undefined) patch.tags = data.tags;
  if (data.scheduledAt !== undefined) {
    patch.scheduled_at = data.scheduledAt;
    patch.status = data.scheduledAt ? "scheduled" : "draft";
  }
  if (Object.keys(patch).length > 0) {
    await db.update(socialPosts).set(patch).where(eq(socialPosts.id, id));
  }

  if (data.scheduledAt !== undefined && data.targets === undefined) {
    await db.update(socialPostTargets)
      .set({ scheduled_at: data.scheduledAt, status: data.scheduledAt ? "scheduled" : "draft" })
      .where(and(eq(socialPostTargets.post_id, id), notInArray(socialPostTargets.status, UNTOUCHABLE_TARGET_STATUSES)));
  }

  if (data.targets !== undefined) {
    const targets = await resolveTargets(data.targets);
    const scheduledAt = data.scheduledAt !== undefined ? data.scheduledAt : existing.scheduled_at;
    const targetStatus: "scheduled" | "draft" = scheduledAt ? "scheduled" : "draft";
    await db.delete(socialPostTargets).where(eq(socialPostTargets.post_id, id));
    await db.delete(socialPostMedia).where(eq(socialPostMedia.post_id, id));
    await db.insert(socialPostTargets).values(targets.map((target) => ({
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
    await insertPostMedia(id, targets);
  }

  await recomputePostStatus(id);
}

export async function cancelPost(id: string): Promise<void> {
  await getDb().update(socialPostTargets)
    .set({ status: "cancelled" })
    .where(and(eq(socialPostTargets.post_id, id), notInArray(socialPostTargets.status, UNTOUCHABLE_TARGET_STATUSES)));
  await recomputePostStatus(id);
}

/**
 * Deletes a post that has no published or publishing targets. The foreign
 * keys cascade, so its targets and media links go with it.
 */
export async function deletePost(id: string): Promise<void> {
  const db = getDb();
  const [existing] = await db.select().from(socialPosts).where(eq(socialPosts.id, id));
  if (!existing) throw new StudioError(404, "Post not found.");

  const targets = await db.select({ status: socialPostTargets.status })
    .from(socialPostTargets).where(eq(socialPostTargets.post_id, id));
  if (targets.some((target) => LOCKED_TARGET_STATUSES.includes(target.status))) {
    throw new StudioError(409, "A post with published or publishing targets cannot be deleted.");
  }

  await db.delete(socialPosts).where(eq(socialPosts.id, id));
}

export interface PostFilters {
  from?: string;
  to?: string;
  status?: PostStatus;
  platform?: Platform;
}

export async function listPosts(filters: PostFilters = {}) {
  const conditions = [];
  if (filters.from) conditions.push(gte(socialPosts.scheduled_at, filters.from));
  if (filters.to) conditions.push(lte(socialPosts.scheduled_at, filters.to));
  if (filters.status) conditions.push(eq(socialPosts.status, filters.status));
  if (filters.platform) conditions.push(eq(socialPostTargets.platform, filters.platform));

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
