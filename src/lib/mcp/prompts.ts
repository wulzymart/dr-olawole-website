import type { McpPrompt } from "./types";

export const studioPrompts: McpPrompt[] = [
  {
    name: "hook-ideas",
    description: "Write opening hooks for one topic, ready to test as the first line of a post or reel.",
    arguments: [
      { name: "topic", description: "What the content is about.", required: true },
      { name: "audience", description: "Who it is for." },
      { name: "count", description: "How many hooks to write (default 5)." },
    ],
    get: async (args) => {
      const count = args.count?.trim() || "5";
      const audience = args.audience?.trim();
      return [
        `Write ${count} opening hooks for short-form social content about: ${args.topic}`,
        audience ? `The audience is: ${audience}` : "",
        "Each hook must be one line, specific, and readable in under two seconds.",
        "Avoid generic openers (\"In today's world\", \"Let's talk about\") and never promise a result the content cannot show.",
        "Keep captions within each network's limit in studio://platform-limits.",
        "Return them as a numbered list, best first.",
      ].filter(Boolean).join("\n");
    },
  },
  {
    name: "article-to-social",
    description: "Turn one article into per-network social posts and schedule them.",
    arguments: [
      { name: "article", description: "The article title, URL or full text.", required: true },
      { name: "networks", description: "Comma-separated networks to write for (default: every connected account)." },
    ],
    get: async (args) => [
      "Turn this article into social posts:",
      args.article,
      "",
      args.networks?.trim()
        ? `Write for these networks: ${args.networks}`
        : "Call accounts_list and write for every connected network.",
      "Keep each variant's specific claims and numbers, not the article's structure.",
      "One idea per post, no hashtag stuffing, and stay within each network's limit in studio://platform-limits.",
      "Create drafts with post_create and place them with post_schedule; do not publish anything without asking first.",
      "Return the draft ids grouped by network.",
    ].join("\n"),
  },
  {
    name: "weekly-plan",
    description: "Plan the coming week of posts around what is already scheduled.",
    arguments: [
      { name: "focus", description: "The theme or campaign for the week." },
      { name: "timezone", description: "The timezone the plan should be in (default: the studio's)." },
    ],
    get: async (args) => [
      "Plan next week's social calendar.",
      "First read studio://upcoming-calendar and accounts_list so you do not duplicate what is already scheduled.",
      args.focus?.trim() ? `This week's focus: ${args.focus}` : "",
      args.timezone?.trim() ? `Express times in ${args.timezone}.` : "",
      "Propose a mix of posts, reels and threads across the connected networks, one line per item with network, day and time, and the hook.",
      "Keep each item within its network's limit (studio://platform-limits) and leave gaps between posts on the same network.",
      "Do not create anything yet: show the plan and ask which items to schedule.",
    ].filter(Boolean).join("\n"),
  },
];
