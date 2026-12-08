import type { MetricSnapshot } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { numberFrom, type InsightMapping, type MetricKey, type PlatformInsightMappings } from "./types";

const YOUTUBE_STATISTICS: Record<string, MetricKey> = {
  viewCount: "impressions",
  likeCount: "likes",
  commentCount: "comments",
};

/** YouTube returns statistics as numeric strings, one object per video. */
function videoStatistics(value: unknown): MetricSnapshot {
  const metrics: MetricSnapshot = {};
  if (!value || typeof value !== "object") return metrics;
  const statistics = (value as Record<string, unknown>).statistics;
  if (!statistics || typeof statistics !== "object") return metrics;
  for (const [name, key] of Object.entries(YOUTUBE_STATISTICS)) {
    const number = numberFrom((statistics as Record<string, unknown>)[name]);
    if (number !== undefined) metrics[key] = number;
  }
  return metrics;
}

const video: InsightMapping = {
  tool: COMPOSIO_TOOLS.youtube.videoStatistics,
  input: (result) => ({ video_id: result.providerPostId }),
  metrics: videoStatistics,
};

/** Shorts are ordinary videos; YouTube reports the same statistics. */
export const youtube: PlatformInsightMappings = { video, short: video };
