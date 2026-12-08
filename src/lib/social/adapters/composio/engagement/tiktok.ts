import type { MetricSnapshot } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { numberFrom, type InsightMapping, type MetricKey, type PlatformInsightMappings } from "./types";

const TIKTOK_METRICS: Record<string, MetricKey> = {
  like_count: "likes",
  comment_count: "comments",
  share_count: "shares",
  view_count: "impressions",
};

/** TikTok returns video statistics under `data`. */
function videoStatistics(value: unknown): MetricSnapshot {
  const metrics: MetricSnapshot = {};
  if (!value || typeof value !== "object") return metrics;
  const data = (value as Record<string, unknown>).data;
  if (!data || typeof data !== "object") return metrics;
  for (const [name, key] of Object.entries(TIKTOK_METRICS)) {
    const number = numberFrom((data as Record<string, unknown>)[name]);
    if (number !== undefined) metrics[key] = number;
  }
  return metrics;
}

const video: InsightMapping = {
  tool: COMPOSIO_TOOLS.tiktok.queryVideos,
  input: (result) => ({ video_ids: [result.providerPostId] }),
  metrics: videoStatistics,
};

export const tiktok: PlatformInsightMappings = { video };
