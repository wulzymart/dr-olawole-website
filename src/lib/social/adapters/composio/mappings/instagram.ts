import type { PublishInput, PublishMedia } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import {
  outputId,
  resultFromLastOutput,
  type PlatformMappings,
  type PublishMapping,
  type PublishStep,
} from "./types";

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

function publishStep(): PublishStep {
  return { tool: COMPOSIO_TOOLS.instagram.publish, input: publishInput };
}

/** Instagram publishes a single media item in two calls: container, then publish. */
function containerThenPublish(
  containerInput: (post: PublishInput) => Record<string, unknown>,
): PublishMapping {
  return {
    steps: () => [
      { tool: COMPOSIO_TOOLS.instagram.createContainer, input: containerInput },
      publishStep(),
    ],
    result: resultFromLastOutput,
  };
}

/** A carousel needs one child container per media item, then a parent, then publish. */
function carouselSteps(post: PublishInput): PublishStep[] {
  if (post.media.length === 0) throw new Error("Instagram needs media to publish.");
  const children = post.media.map((_, index): PublishStep => ({
    tool: COMPOSIO_TOOLS.instagram.createContainer,
    input: (current) => ({
      ig_user_id: igUserId(current),
      is_carousel_item: true,
      ...mediaField(current.media[index]),
    }),
  }));
  const parent: PublishStep = {
    tool: COMPOSIO_TOOLS.instagram.createContainer,
    input: (current, prior) => ({
      ig_user_id: igUserId(current),
      media_type: "CAROUSEL",
      children: prior.map((output) => outputId(output)),
      caption: current.text,
    }),
  };
  return [...children, parent, publishStep()];
}

export const instagram: PlatformMappings = {
  post: containerThenPublish((post) => container(post, { caption: post.text })),
  story: containerThenPublish((post) => container(post, { media_type: "STORIES" })),
  reel: containerThenPublish((post) => container(post, { media_type: "REELS", caption: post.text })),
  carousel: { steps: carouselSteps, result: resultFromLastOutput },
};
