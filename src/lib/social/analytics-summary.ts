import { DateTime } from "luxon";
import type { MetricSnapshot } from "./adapters/types";

/** The interactions counted as engagement: everything but reach, impressions and clicks. */
export function engagements(metrics: MetricSnapshot): number {
  return (metrics.likes ?? 0) + (metrics.comments ?? 0) + (metrics.shares ?? 0) + (metrics.saves ?? 0);
}

/**
 * Interactions per unit of reach, or null when the platform reports no reach:
 * a rate without a denominator would read as infinite engagement.
 */
export function engagementRate(metrics: MetricSnapshot): number | null {
  const reach = metrics.reach ?? 0;
  if (reach <= 0) return null;
  return engagements(metrics) / reach;
}

/** A post with the moment it went live and the metrics it collected. */
export interface DatedMetrics {
  publishedAt: string;
  metrics: MetricSnapshot;
}

/** One site-local hour and how the posts published in it performed. */
export interface HourScore {
  hour: number;
  score: number;
  posts: number;
}

/**
 * Ranks the site-local hours by the average engagement of the posts published
 * in them. Times are stored UTC and grouped only after conversion to
 * `timezone`; rows with an unreadable time or an unknown zone are ignored.
 * Ties prefer the hour with more posts, then the earlier hour, so the order is
 * stable for the dashboard.
 */
export function bestHours(rows: DatedMetrics[], timezone: string, top = 3): HourScore[] {
  const buckets = new Map<number, { total: number; posts: number }>();
  for (const row of rows) {
    const local = DateTime.fromISO(row.publishedAt, { zone: "utc" }).setZone(timezone);
    if (!local.isValid) continue;
    const bucket = buckets.get(local.hour) ?? { total: 0, posts: 0 };
    bucket.total += engagements(row.metrics);
    bucket.posts += 1;
    buckets.set(local.hour, bucket);
  }
  return [...buckets.entries()]
    .map(([hour, bucket]) => ({ hour, score: bucket.total / bucket.posts, posts: bucket.posts }))
    .sort((a, b) => b.score - a.score || b.posts - a.posts || a.hour - b.hour)
    .slice(0, Math.max(top, 0));
}

/**
 * The rows with the most engagement, highest first, capped at `limit`. Generic
 * so a caller keeps its own fields (post title, platform, id) on each row; ties
 * prefer the wider reach. The input array is not reordered.
 */
export function topPosts<T extends { metrics: MetricSnapshot }>(rows: T[], limit = 5): T[] {
  return [...rows]
    .sort(
      (a, b) =>
        engagements(b.metrics) - engagements(a.metrics) ||
        (b.metrics.reach ?? 0) - (a.metrics.reach ?? 0),
    )
    .slice(0, Math.max(limit, 0));
}
