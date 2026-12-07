import { splitThread } from "../../../content";
import { textLimit } from "../../../platforms";
import type { PublishInput } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { outputId, resultFromLastOutput, type PlatformMappings } from "./types";

/** Media fields for a single X post. */
function mediaFields(post: PublishInput): Record<string, unknown> {
  if (post.media.length === 0) return {};
  return {
    media_urls: post.media.map((media) => media.url),
    alt_text: post.media.map((media) => media.alt),
  };
}

export const x: PlatformMappings = {
  post: {
    steps: () => [
      {
        tool: COMPOSIO_TOOLS.x.createPost,
        input: (post) => ({ text: post.text, ...mediaFields(post) }),
      },
    ],
    result: resultFromLastOutput,
  },
  thread: {
    steps: (post) =>
      splitThread(post.text, textLimit(post.platform)).map((part, index) => ({
        tool: COMPOSIO_TOOLS.x.createPost,
        input: (current, prior) => {
          const previous = prior.at(-1);
          return {
            text: part,
            ...(previous ? { reply_in_reply_to_tweet_id: outputId(previous) } : {}),
            ...(index === 0 ? mediaFields(current) : {}),
          };
        },
      })),
    result: resultFromLastOutput,
  },
};
