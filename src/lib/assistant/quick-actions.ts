/** The ids of the starter prompts offered above the chat composer. */
export type QuickActionId = "plan-week" | "article-to-posts" | "what-worked" | "draft-post";

/** One quick action: a stable id, the button label and the message it sends. */
export type QuickAction = {
  id: QuickActionId;
  label: string;
  prompt: string;
};

/**
 * The starter prompts shown in the assistant. Kept client-safe (no database or
 * server-only imports) so the buttons and the prompt lookup share one source of
 * truth.
 */
export const QUICK_ACTIONS: QuickAction[] = [
  {
    id: "plan-week",
    label: "Plan my week",
    prompt:
      "Plan my week. Look at my content calendar and tell me what to post each day, as a content calendar table.",
  },
  {
    id: "article-to-posts",
    label: "Article to posts",
    prompt:
      "Turn one of my articles into social posts. Ask me which article first, then draft a post for each platform.",
  },
  {
    id: "what-worked",
    label: "What worked?",
    prompt:
      "What performed well recently? If analytics are unavailable, say so and tell me what I should check instead.",
  },
  {
    id: "draft-post",
    label: "Draft a post",
    prompt:
      "Draft a post about a topic. Ask me which topic, platform and tone you need before writing.",
  },
];

/** The prompt for a quick action; an unknown id is a programming error. */
export function quickActionPrompt(id: QuickActionId): string {
  const action = QUICK_ACTIONS.find((item) => item.id === id);
  if (!action) throw new Error(`Unknown quick action: ${id}`);
  return action.prompt;
}
