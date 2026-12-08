import type { MetricSnapshot } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { numberFrom, type InsightMapping, type MetricKey, type PlatformInsightMappings } from "./types";

const X_METRICS: Record<string, MetricKey> = {
  impression_count: "impressions",
  like_count: "likes",
  reply_count: "comments",
  retweet_count: "shares",
};

/** X nests public metrics under `data.public_metrics`. */
function publicMetrics(value: unknown): MetricSnapshot {
  const metrics: MetricSnapshot = {};
  if (!value || typeof value !== "object") return metrics;
  const data = (value as Record<string, unknown>).data;
  if (!data || typeof data !== "object") return metrics;
  const counts = (data as Record<string, unknown>).public_metrics;
  if (!counts || typeof counts !== "object") return metrics;
  for (const [name, key] of Object.entries(X_METRICS)) {
    const number = numberFrom((counts as Record<string, unknown>)[name]);
    if (number !== undefined) metrics[key] = number;
  }
  return metrics;
}

const post: InsightMapping = {
  tool: COMPOSIO_TOOLS.x.postLookup,
  input: (result) => ({ id: result.providerPostId, tweet_fields: ["public_metrics"] }),
  metrics: publicMetrics,
};

export const x: PlatformInsightMappings = { post };
