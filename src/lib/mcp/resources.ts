import { PLATFORM_LABELS, PLATFORM_LIMITS } from "@/lib/social/platforms";
import { listPosts } from "@/lib/social/posts";
import type { Platform } from "@/lib/social/types";
import type { McpResource } from "./types";

const DAY_MS = 86_400_000;
/** How far ahead the upcoming-calendar resource looks. */
const CALENDAR_DAYS = 14;

export const studioResources: McpResource[] = [
  {
    uri: "studio://platform-limits",
    name: "Platform limits",
    description: "Text, title, image and video limits for every network the studio can post to.",
    mimeType: "application/json",
    read: async () => ({
      platforms: (Object.keys(PLATFORM_LIMITS) as Platform[]).map((platform) => ({
        platform,
        label: PLATFORM_LABELS[platform],
        ...PLATFORM_LIMITS[platform],
      })),
    }),
  },
  {
    uri: "studio://upcoming-calendar",
    name: "Upcoming calendar",
    description: "The posts scheduled in the next 14 days.",
    mimeType: "application/json",
    scope: "calendar:read",
    read: async () => {
      const from = new Date().toISOString();
      const to = new Date(Date.now() + CALENDAR_DAYS * DAY_MS).toISOString();
      const posts = await listPosts({ from, to });
      return {
        from,
        to,
        posts: posts.map((post) => ({
          id: post.id,
          title: post.title,
          status: post.status,
          scheduledAt: post.scheduled_at,
        })),
      };
    },
  },
];
