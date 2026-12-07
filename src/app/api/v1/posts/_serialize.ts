import type { socialPostMedia, socialPostTargets, socialPosts } from "@/lib/db/schema";

type PostRow = typeof socialPosts.$inferSelect;
type TargetRow = typeof socialPostTargets.$inferSelect;
type MediaRow = typeof socialPostMedia.$inferSelect;

/**
 * The public JSON for a post. Internal columns (idempotency key, metadata,
 * recycle bookkeeping) stay in the database.
 */
export function postJson(post: PostRow) {
  return {
    id: post.id,
    title: post.title,
    body: post.body,
    linkUrl: post.link_url,
    status: post.status,
    scheduledAt: post.scheduled_at,
    timezone: post.timezone,
    articleId: post.article_id,
    source: post.source,
    tags: post.tags,
    createdAt: post.created_at,
    updatedAt: post.updated_at,
  };
}

export function targetJson(target: TargetRow) {
  return {
    id: target.id,
    platform: target.platform,
    kind: target.kind,
    accountId: target.account_id,
    content: target.content,
    title: target.title,
    options: target.options,
    status: target.status,
    scheduledAt: target.scheduled_at,
    providerPostId: target.provider_post_id,
    providerUrl: target.provider_url,
    error: target.error,
    attempts: target.attempts,
    publishedAt: target.published_at,
  };
}

export function mediaJson(media: MediaRow) {
  return {
    id: media.id,
    mediaId: media.media_id,
    position: media.position,
    alt: media.alt,
  };
}

export function postWithTargetsJson(post: PostRow & { targets: TargetRow[]; media: MediaRow[] }) {
  return {
    ...postJson(post),
    targets: post.targets.map(targetJson),
    media: post.media.map(mediaJson),
  };
}
