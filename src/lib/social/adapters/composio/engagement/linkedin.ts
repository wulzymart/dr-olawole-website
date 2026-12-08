import type { MetricSnapshot } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { numberFrom, type InsightMapping, type MetricKey, type PlatformInsightMappings } from "./types";

const LINKEDIN_METRICS: Record<string, MetricKey> = {
  impressionCount: "impressions",
  likeCount: "likes",
  commentCount: "comments",
  shareCount: "shares",
};

/** LinkedIn returns one element per share, each with total share statistics. */
function shareStatistics(value: unknown): MetricSnapshot {
  const metrics: MetricSnapshot = {};
  if (!value || typeof value !== "object") return metrics;
  const elements = (value as Record<string, unknown>).elements;
  if (!Array.isArray(elements)) return metrics;
  for (const item of elements) {
    if (!item || typeof item !== "object") continue;
    const statistics = (item as Record<string, unknown>).totalShareStatistics;
    if (!statistics || typeof statistics !== "object") continue;
    for (const [name, key] of Object.entries(LINKEDIN_METRICS)) {
      const number = numberFrom((statistics as Record<string, unknown>)[name]);
      if (number !== undefined) metrics[key] = number;
    }
  }
  return metrics;
}

const post: InsightMapping = {
  tool: COMPOSIO_TOOLS.linkedin.shareStats,
  // Share statistics are organization-scoped; the stored provider id is the
  // only identifier the mapping contract receives.
  input: (result) => ({ organizational_entity: result.providerPostId }),
  metrics: shareStatistics,
};

export const linkedin: PlatformInsightMappings = { post };
