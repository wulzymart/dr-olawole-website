import { PLATFORM_LIMITS } from "../../../platforms";
import type { PublishInput, PublishMedia } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { resultFromLastOutput, type PlatformMappings, type PublishMapping } from "./types";

/** YouTube only publishes video; the first video in the post is the upload. */
function videoMedia(post: PublishInput): PublishMedia {
  const media = post.media.find((item) => item.type.startsWith("video/"));
  if (!media) throw new Error("YouTube needs a video.");
  return media;
}

function title(post: PublishInput): string {
  if (post.title?.trim()) return post.title;
  return post.text.slice(0, PLATFORM_LIMITS[post.platform].title);
}

function tags(post: PublishInput): Record<string, unknown> {
  const value = post.options.tags;
  if (!Array.isArray(value) || value.length === 0) return {};
  return { tags: value.filter((tag): tag is string => typeof tag === "string") };
}

function uploadInput(post: PublishInput): Record<string, unknown> {
  const privacy = post.options.privacy;
  return {
    title: title(post),
    description: post.text,
    video_url: videoMedia(post).url,
    privacy_status: typeof privacy === "string" && privacy ? privacy : "private",
    ...tags(post),
  };
}

/** Shorts are a normal upload; YouTube decides whether a video becomes a Short. */
const upload: PublishMapping = {
  steps: () => [{ tool: COMPOSIO_TOOLS.youtube.uploadVideo, input: uploadInput }],
  result: resultFromLastOutput,
};

export const youtube: PlatformMappings = { video: upload, short: upload };
