import type { PublishInput, PublishMedia } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { resultFromLastOutput, type PlatformMappings } from "./types";

function mediaUrlField(media: PublishMedia): Record<string, string> {
  return media.type.startsWith("video/")
    ? { video_url: media.url }
    : { image_url: media.url };
}

function altField(media: PublishMedia): Record<string, string> {
  return media.alt ? { alt_text: media.alt } : {};
}

/** Threads takes one media item per post; carousels take a list. */
function postFields(post: PublishInput): Record<string, unknown> {
  const media = post.media[0];
  if (!media) return { text: post.text };
  return {
    text: post.text,
    media_type: media.type.startsWith("video/") ? "VIDEO" : "IMAGE",
    ...mediaUrlField(media),
    ...altField(media),
  };
}

function carouselFields(post: PublishInput): Record<string, unknown> {
  return {
    text: post.text,
    media_type: "CAROUSEL",
    carousel_items: post.media.map((media) => ({ ...mediaUrlField(media), ...altField(media) })),
  };
}

export const threads: PlatformMappings = {
  post: {
    steps: () => [{ tool: COMPOSIO_TOOLS.threads.createPost, input: postFields }],
    result: resultFromLastOutput,
  },
  carousel: {
    steps: () => [{ tool: COMPOSIO_TOOLS.threads.createPost, input: carouselFields }],
    result: resultFromLastOutput,
  },
};
