import type { PublishInput, PublishMedia } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { outputId, resultFromLastOutput, type PlatformMappings, type PublishMapping } from "./types";

function igUserId(post: PublishInput): string {
  if (!post.account.externalId) throw new Error("Instagram account is missing its user id.");
  return post.account.externalId;
}

function requireMedia(post: PublishInput): PublishMedia {
  const media = post.media[0];
  if (!media) throw new Error("Instagram needs media to publish.");
  return media;
}

function mediaField(media: PublishMedia): Record<string, string> {
  return media.type.startsWith("video/")
    ? { video_url: media.url }
    : { image_url: media.url };
}

/** A single-media container with the given extra fields. */
function container(post: PublishInput, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { ig_user_id: igUserId(post), ...extra, ...mediaField(requireMedia(post)) };
}

function publishInput(post: PublishInput, prior: unknown[]): Record<string, unknown> {
  return { ig_user_id: igUserId(post), creation_id: outputId(prior.at(-1)) };
}

/** Instagram publishes in two calls: create a container, then publish it. */
function containerThenPublish(
  containerInput: (post: PublishInput) => Record<string, unknown>,
): PublishMapping {
  return {
    steps: [
      { tool: COMPOSIO_TOOLS.instagram.createContainer, input: containerInput },
      { tool: COMPOSIO_TOOLS.instagram.publish, input: publishInput },
    ],
    result: resultFromLastOutput,
  };
}

export const instagram: PlatformMappings = {
  post: containerThenPublish((post) => container(post, { caption: post.text })),
  story: containerThenPublish((post) => container(post, { media_type: "STORIES" })),
  reel: containerThenPublish((post) => container(post, { media_type: "REELS", caption: post.text })),
  carousel: containerThenPublish((post) => {
    if (post.media.length === 0) throw new Error("Instagram needs media to publish.");
    return {
      ig_user_id: igUserId(post),
      media_type: "CAROUSEL",
      children: post.media.map((media) => media.url),
      caption: post.text,
    };
  }),
};
