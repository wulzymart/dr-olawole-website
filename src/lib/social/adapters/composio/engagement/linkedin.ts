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

// Not registered in INSIGHT_MAPPINGS yet: LINKEDIN_GET_SHARE_STATS is
// organization-scoped and needs an organization URN, while a PublishResult
// carries a share/post id and InsightMapping.input receives nothing else.
// Register this once a share-scoped stats tool exists or the contract exposes
// the account's author URN.
const post: InsightMapping = {
  tool: COMPOSIO_TOOLS.linkedin.shareStats,
  input: (result) => ({ organizational_entity: result.providerPostId }),
  metrics: shareStatistics,
};

export const linkedin: PlatformInsightMappings = { post };
