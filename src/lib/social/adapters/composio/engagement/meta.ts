import type { MetricSnapshot } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import {
  numberFrom,
  type InsightMapping,
  type MetricKey,
  type PlatformInsightMappings,
} from "./types";

/** Graph insights put the number in `values[0].value`, or in `total_value.value` for totals. */
function entryValue(entry: Record<string, unknown>): unknown {
  const first = Array.isArray(entry.values) ? entry.values[0] : undefined;
  if (first && typeof first === "object") {
    const value = (first as Record<string, unknown>).value;
    if (value !== undefined) return value;
  }
  const total = entry.total_value;
  if (total && typeof total === "object") return (total as Record<string, unknown>).value;
  return undefined;
}

/** Reads one number, summing breakdown objects such as reactions-by-type. */
function sumNumbers(value: unknown): number | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return numberFrom(value);
  let total = 0;
  let found = false;
  for (const item of Object.values(value as Record<string, unknown>)) {
    const number = numberFrom(item);
    if (number === undefined) continue;
    total += number;
    found = true;
  }
  return found ? total : undefined;
}

/** Normalizes a Graph insights payload by metric name, ignoring unknown names. */
function metaMetrics(value: unknown, names: Record<string, MetricKey>): MetricSnapshot {
  const metrics: MetricSnapshot = {};
  if (!value || typeof value !== "object") return metrics;
  const data = (value as Record<string, unknown>).data;
  if (!Array.isArray(data)) return metrics;
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const key = typeof entry.name === "string" ? names[entry.name] : undefined;
    if (!key) continue;
    const number = sumNumbers(entryValue(entry));
    if (number !== undefined) metrics[key] = number;
  }
  return metrics;
}

const FACEBOOK_POST_METRICS =
  "post_impressions,post_impressions_unique,post_reactions_by_type_total,post_comments,post_shares";

const facebookPost: InsightMapping = {
  tool: COMPOSIO_TOOLS.facebook.postInsights,
  input: (result) => ({ post_id: result.providerPostId, metric: FACEBOOK_POST_METRICS }),
  metrics: (value) =>
    metaMetrics(value, {
      post_impressions: "impressions",
      post_impressions_unique: "reach",
      post_reactions_by_type_total: "likes",
      post_comments: "comments",
      post_shares: "shares",
    }),
};

const INSTAGRAM_MEDIA_METRICS = "reach,likes,comments,shares,saved,views";

function instagramMedia(metric: string): InsightMapping {
  return {
    tool: COMPOSIO_TOOLS.instagram.mediaInsights,
    input: (result) => ({ ig_media_id: result.providerPostId, metric }),
    metrics: (value) =>
      metaMetrics(value, {
        reach: "reach",
        likes: "likes",
        comments: "comments",
        shares: "shares",
        saved: "saves",
        views: "impressions",
      }),
  };
}

export const facebook: PlatformInsightMappings = { post: facebookPost };

export const instagram: PlatformInsightMappings = {
  post: instagramMedia(INSTAGRAM_MEDIA_METRICS),
  reel: instagramMedia(INSTAGRAM_MEDIA_METRICS),
  story: instagramMedia("reach,replies,shares,views"),
};
