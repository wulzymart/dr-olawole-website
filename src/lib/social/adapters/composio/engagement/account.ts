import type { Platform } from "../../../types";
import type { MetricSnapshot } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { numberFrom, type InsightMapping } from "./types";

type Path = (string | number)[];

/** Reads a nested value by key or array index. */
function field(value: unknown, ...path: Path): unknown {
  let current = value;
  for (const key of path) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") return undefined;
    current = (current as Record<string | number, unknown>)[key];
  }
  return current;
}

/** Graph insights put the number in `total_value.value` or `values[0].value`. */
function graphNumber(entry: Record<string, unknown>): number | undefined {
  return numberFrom(field(entry, "total_value", "value"))
    ?? numberFrom(field(entry, "values", 0, "value"))
    ?? numberFrom(field(entry, "value"));
}

/** Reads a follower count from the Graph-style `data: [{ name, values }]` envelope. */
function graphFollowers(value: unknown): number | undefined {
  const data = field(value, "data");
  if (!Array.isArray(data)) return undefined;
  for (const entry of data) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (!/follow|fan/i.test(String(record.name ?? ""))) continue;
    const number = graphNumber(record);
    if (number !== undefined) return number;
  }
  return undefined;
}

/**
 * Normalizes the follower count out of the shapes the account tools return:
 * Graph insights, X public metrics, YouTube channel statistics and TikTok's
 * user object. Unknown payloads yield no metric rather than a wrong zero.
 */
export function followerMetrics(value: unknown): MetricSnapshot {
  const number = graphFollowers(value)
    ?? numberFrom(field(value, "followers_count"))
    ?? numberFrom(field(value, "follower_count"))
    ?? numberFrom(field(value, "public_metrics", "followers_count"))
    ?? numberFrom(field(value, "data", "public_metrics", "followers_count"))
    ?? numberFrom(field(value, "items", 0, "statistics", "subscriberCount"))
    ?? numberFrom(field(value, "statistics", "subscriberCount"))
    ?? numberFrom(field(value, "user", "follower_count"))
    ?? numberFrom(field(value, "data", "user", "follower_count"))
    ?? numberFrom(field(value, "data", "follower_count"));
  return number === undefined ? {} : { followers: number };
}

function accountMapping(
  tool: string,
  input: (result: { providerPostId: string }) => Record<string, unknown>,
): InsightMapping {
  return { tool, input, metrics: followerMetrics };
}

/**
 * Account-level (follower) reads per platform. A platform is absent when no
 * verified account insight tool exists - LinkedIn has none - and the sync then
 * skips it instead of calling a post-scoped tool with an account id.
 * Every slug is unconfirmed until checked against Composio's toolkit listing.
 */
export const ACCOUNT_INSIGHT_MAPPINGS: Partial<Record<Platform, InsightMapping>> = {
  facebook: accountMapping(COMPOSIO_TOOLS.facebook.pageInsights, (result) => ({
    page_id: result.providerPostId,
    metric: "page_fans",
    period: "day",
  })),
  instagram: accountMapping(COMPOSIO_TOOLS.instagram.userInsights, (result) => ({
    ig_user_id: result.providerPostId,
    metric: "follower_count",
    period: "day",
  })),
  x: accountMapping(COMPOSIO_TOOLS.x.userLookup, (result) => ({
    id: result.providerPostId,
    user_fields: ["public_metrics"],
  })),
  threads: accountMapping(COMPOSIO_TOOLS.threads.userInsights, (result) => ({
    user_id: result.providerPostId,
    metric: "followers_count",
  })),
  youtube: accountMapping(COMPOSIO_TOOLS.youtube.channelStatistics, (result) => ({
    channel_id: result.providerPostId,
    part: "statistics",
  })),
  tiktok: accountMapping(COMPOSIO_TOOLS.tiktok.userInfo, (result) => ({
    username: result.providerPostId,
  })),
};
