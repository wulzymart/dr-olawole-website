import type { PublishInput, PublishMedia } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { resultFromLastOutput, type PlatformMappings } from "./types";

function pageId(post: PublishInput): string {
  if (!post.account.externalId) throw new Error("Facebook account is missing its page id.");
  return post.account.externalId;
}

function firstMediaUrl(post: PublishInput): string {
  const media = post.media[0];
  if (!media) throw new Error("Facebook needs media to publish.");
  return media.url;
}

function mediaField(media: PublishMedia): Record<string, string> {
  return media.type.startsWith("video/")
    ? { video_url: media.url }
    : { photo_url: media.url };
}

export const facebook: PlatformMappings = {
  post: {
    steps: () => [
      {
        tool: COMPOSIO_TOOLS.facebook.createPost,
        input: (post) => {
          const input: Record<string, unknown> = { page_id: pageId(post), message: post.text };
          if (typeof post.options.link === "string" && post.options.link) input.link = post.options.link;
          const media = post.media[0];
          if (media) Object.assign(input, mediaField(media));
          return input;
        },
      },
    ],
    result: resultFromLastOutput,
  },
  story: {
    steps: () => [
      {
        tool: COMPOSIO_TOOLS.facebook.createPhotoStory,
        input: (post) => ({ page_id: pageId(post), photo_url: firstMediaUrl(post) }),
      },
    ],
    result: resultFromLastOutput,
  },
  reel: {
    steps: () => [
      {
        tool: COMPOSIO_TOOLS.facebook.createReel,
        input: (post) => ({
          page_id: pageId(post),
          file_url: firstMediaUrl(post),
          description: post.text,
          video_state: "PUBLISHED",
        }),
      },
    ],
    result: resultFromLastOutput,
  },
};
