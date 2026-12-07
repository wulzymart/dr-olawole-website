import type { PublishInput } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { resultFromLastOutput, type PlatformMappings } from "./types";

function author(post: PublishInput): string {
  if (!post.account.externalId) throw new Error("LinkedIn account is missing its author URN.");
  return post.account.externalId;
}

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
};
