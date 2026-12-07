import { DateTime } from "luxon";
import { z } from "zod";
import { withApiKey } from "@/lib/api/auth";
import { apiError, apiJson } from "@/lib/api/http";
import { loadSettings } from "@/lib/booking/core";
import { groupPostsByDay } from "@/lib/social/calendar";
import { listPosts } from "@/lib/social/posts";
import type { PostStatus } from "@/lib/social/types";

export const dynamic = "force-dynamic";

const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 366;

const rangeQuery = z.object({ from: z.iso.date(), to: z.iso.date() });

/** The post fields the calendar needs, without the full post body. */
interface PostSummary {
  id: string;
  title: string;
  status: PostStatus;
  scheduledAt: string | null;
}

/**
 * Lists the posts scheduled in a range and groups them by the site's local
 * day. `from` and `to` are inclusive ISO dates interpreted in
 * `site_settings.timezone`; the response echoes the UTC instants queried.
 */
export function GET(request: Request, _context: RouteContext<"/api/v1/calendar">): Promise<Response> {
  return withApiKey(request, "calendar:read", async () => {
    const query = rangeQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) {
      return apiError(400, "invalid_request", "Send from and to as ISO dates (YYYY-MM-DD).", query.error.issues);
    }

    const fromDay = Date.parse(`${query.data.from}T00:00:00.000Z`);
    const toDay = Date.parse(`${query.data.to}T00:00:00.000Z`);
    const span = Math.round((toDay - fromDay) / DAY_MS);
    if (span < 0) return apiError(400, "invalid_request", "from must be on or before to.");
    if (span > MAX_RANGE_DAYS) {
      return apiError(400, "invalid_request", `The range must be ${MAX_RANGE_DAYS} days or fewer.`);
    }

    const { site } = await loadSettings();
    const timezone = site.timezone;
    const from = DateTime.fromISO(query.data.from, { zone: timezone }).startOf("day").toUTC().toISO()!;
    const to = DateTime.fromISO(query.data.to, { zone: timezone }).endOf("day").toUTC().toISO()!;
    const posts = await listPosts({ from, to });

    const summaries = new Map<string, PostSummary>(posts.map((post) => [post.id, {
      id: post.id,
      title: post.title,
      status: post.status,
      scheduledAt: post.scheduled_at,
    }]));
    const days: Record<string, PostSummary[]> = {};
    for (const [day, entries] of Object.entries(groupPostsByDay(posts, timezone))) {
      days[day] = entries.flatMap(({ id }) => summaries.get(id) ?? []);
    }

    return apiJson({ from, to, timezone, days });
  });
}
