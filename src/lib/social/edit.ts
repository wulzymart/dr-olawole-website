import type { PostWithTargets } from "./posts";
import type { Platform, TargetKind } from "./types";

export interface ComposerChannelValues {
  platform: Platform;
  accountId: string | null;
  content: string;
  kind: TargetKind;
}

export interface ComposerValues {
  body: string;
  channels: ComposerChannelValues[];
  mediaIds: string[];
  /** Days between repeats, when the post is evergreen. */
  recycleEveryDays?: number;
}

/**
 * The saved post fields the composer needs. Structural so a full
 * `PostWithTargets` fits, while a test can pass just these fields.
 */
type SavedPost = Pick<PostWithTargets, "body"> & {
  recycle_every_days?: number | null;
  targets: Pick<PostWithTargets["targets"][number], "platform" | "kind" | "content" | "account_id">[];
  media: Pick<PostWithTargets["media"][number], "media_id">[];
};

/** Maps a saved post (with its targets and media) back into composer state. */
export function toComposerValues(post: SavedPost): ComposerValues {
  return {
    body: post.body,
    channels: post.targets.map((target) => ({
      platform: target.platform,
      accountId: target.account_id,
      content: target.content,
      kind: target.kind,
    })),
    mediaIds: post.media.map((item) => item.media_id),
    ...(post.recycle_every_days ? { recycleEveryDays: post.recycle_every_days } : {}),
  };
}
