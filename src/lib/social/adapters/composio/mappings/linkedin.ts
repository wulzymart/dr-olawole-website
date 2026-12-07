import type { PublishInput } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { resultFromLastOutput, type PlatformMappings, type PublishMapping } from "./types";

function author(post: PublishInput): string {
  if (!post.account.externalId) throw new Error("LinkedIn account is missing its author URN.");
  return post.account.externalId;
}

/**
 * LinkedIn publishes organic carousels as document posts. The toolkit only
 * exposes the document upload itself, so this step uploads the first media
 * item and the post creation must be verified against the live toolkit.
 */
const documentPost: PublishMapping = {
  steps: () => [
    {
      tool: COMPOSIO_TOOLS.linkedin.uploadDocument,
      input: (post) => {
        const media = post.media[0];
        if (!media) throw new Error("LinkedIn document posts need a document.");
        return { document_url: media.url };
      },
    },
  ],
  result: resultFromLastOutput,
};

export const linkedin: PlatformMappings = {
  post: {
    steps: () => [
      {
        tool: COMPOSIO_TOOLS.linkedin.createPost,
        input: (post) => ({ author: author(post), commentary: post.text }),
      },
    ],
    result: resultFromLastOutput,
  },
  carousel: documentPost,
  document: documentPost,
};
