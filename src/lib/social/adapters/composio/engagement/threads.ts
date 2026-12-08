import type { MetricSnapshot } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { numberFrom, type InsightMapping, type MetricKey, type PlatformInsightMappings } from "./types";

const THREADS_METRICS: Record<string, MetricKey> = {
  views: "impressions",
  likes: "likes",
  replies: "comments",
  reposts: "shares",
};

const THREADS_METRIC_NAMES = Object.keys(THREADS_METRICS);

/** Graph insight entries put the number in `values[0].value`. */
function entryValue(entry: Record<string, unknown>): unknown {
  const first = Array.isArray(entry.values) ? entry.values[0] : undefined;
  if (!first || typeof first !== "object") return undefined;
  return (first as Record<string, unknown>).value;
}

/** Threads returns flat metric fields, or Graph insight entries under `data`. */
function postMetrics(value: unknown): MetricSnapshot {
  const metrics: MetricSnapshot = {};
  if (!value || typeof value !== "object") return metrics;
  const payload = value as Record<string, unknown>;
  for (const [name, key] of Object.entries(THREADS_METRICS)) {
    const number = numberFrom(payload[name]);
    if (number !== undefined) metrics[key] = number;
  }
  const data = payload.data;
  if (!Array.isArray(data)) return metrics;
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const key = typeof entry.name === "string" ? THREADS_METRICS[entry.name] : undefined;
    if (!key) continue;
    const number = numberFrom(entryValue(entry));
    if (number !== undefined) metrics[key] = number;
  }
  return metrics;
}

const post: InsightMapping = {
  tool: COMPOSIO_TOOLS.threads.postInsights,
  input: (result) => ({ post_id: result.providerPostId, metrics: THREADS_METRIC_NAMES }),
  metrics: postMetrics,
};

export const threads: PlatformInsightMappings = { post };
