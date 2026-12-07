import type { PublishInput, PublishMedia } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { resultFromLastOutput, type PlatformMappings, type PublishMapping } from "./types";

function videoMedia(post: PublishInput): PublishMedia {
  const media = post.media.find((item) => item.type.startsWith("video/"));
  if (!media) throw new Error("TikTok needs a video.");
  return media;
}

function caption(post: PublishInput): string {
  return post.title ?? post.text;
}

/** The app defaults to private until TikTok approves a wider posting scope. */
function privacyLevel(post: PublishInput): string {
  const value = post.options.privacy_level ?? post.options.privacy;
  return typeof value === "string" && value ? value : "SELF_ONLY";
}

function interactionFlag(post: PublishInput, key: string): boolean {
  return post.options[key] === true;
}

const video: PublishMapping = {
  steps: () => [
    {
      tool: COMPOSIO_TOOLS.tiktok.uploadVideo,
      input: (post) => ({
        title: caption(post),
        video_url: videoMedia(post).url,
        privacy_level: privacyLevel(post),
        disable_comment: interactionFlag(post, "disable_comment"),
        disable_duet: interactionFlag(post, "disable_duet"),
        disable_stitch: interactionFlag(post, "disable_stitch"),
      }),
    },
  ],
  result: resultFromLastOutput,
};

function photoInput(post: PublishInput): Record<string, unknown> {
  return {
    title: caption(post),
    photo_urls: post.media.filter((item) => item.type.startsWith("image/")).map((item) => item.url),
  };
}

const photos: PublishMapping = {
  steps: () => [{ tool: COMPOSIO_TOOLS.tiktok.uploadPhotos, input: photoInput }],
  result: resultFromLastOutput,
};

export const tiktok: PlatformMappings = { video, post: photos, carousel: photos };
