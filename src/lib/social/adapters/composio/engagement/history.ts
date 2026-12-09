import type { Platform } from "../../../types";
import type { HistoryRecord, MetricSnapshot } from "../../types";
import { COMPOSIO_TOOLS } from "../tools";
import { numberFrom, type MetricKey } from "./types";

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as UnknownRecord) : null;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Reads the entries of a payload: a bare array, or the `data`/`items` array the
 * Graph and YouTube-style tools return.
 */
function entries(value: unknown): UnknownRecord[] {
  const record = asRecord(value);
  const list = [value, record?.data, record?.items].find((candidate) => Array.isArray(candidate));
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    const item = asRecord(entry);
    return item ? [item] : [];
  });
}

/** Normalizes a platform timestamp to UTC ISO; unparseable values are dropped. */
function toIso(value: unknown): string {
  const text = asText(value);
  if (!text) return "";
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

/** Keeps only the finite numbers, so a missing metric is absent rather than zero. */
function compactMetrics(metrics: MetricSnapshot): MetricSnapshot {
  const kept: MetricSnapshot = {};
  for (const [key, value] of Object.entries(metrics)) {
    if (typeof value === "number" && Number.isFinite(value)) kept[key as MetricKey] = value;
  }
  return kept;
}

interface RecordFields {
  externalId: unknown;
  body?: unknown;
  permalink?: unknown;
  publishedAt: unknown;
  metrics?: MetricSnapshot;
}

/** Builds the canonical record, skipping entries without an id or timestamp. */
function toRecord(fields: RecordFields): HistoryRecord | null {
  const externalId = asText(fields.externalId);
  const publishedAt = toIso(fields.publishedAt);
  if (!externalId || !publishedAt) return null;
  return {
    externalId,
    body: asText(fields.body),
    permalink: asText(fields.permalink) || null,
    publishedAt,
    metrics: compactMetrics(fields.metrics ?? {}),
  };
}

/** Reads a metric table from a flat record, summing fields that map to the same key. */
function metricsFrom(source: UnknownRecord | null, names: Record<string, MetricKey>): MetricSnapshot {
  const metrics: MetricSnapshot = {};
  if (!source) return metrics;
  for (const [name, key] of Object.entries(names)) {
    const number = numberFrom(source[name]);
    if (number !== undefined) metrics[key] = (metrics[key] ?? 0) + number;
  }
  return metrics;
}

const X_METRICS: Record<string, MetricKey> = {
  impression_count: "impressions",
  like_count: "likes",
  reply_count: "comments",
  retweet_count: "shares",
  quote_count: "shares",
};

function xItems(value: unknown): HistoryRecord[] {
  return entries(value).flatMap((entry) => {
    const id = asText(entry.id);
    const item = toRecord({
      externalId: id,
      body: entry.text,
      permalink: id ? `https://x.com/i/status/${id}` : undefined,
      publishedAt: entry.created_at,
      metrics: metricsFrom(asRecord(entry.public_metrics), X_METRICS),
    });
    return item ? [item] : [];
  });
}

function instagramItems(value: unknown): HistoryRecord[] {
  return entries(value).flatMap((entry) => {
    const item = toRecord({
      externalId: entry.id,
      body: entry.caption,
      permalink: entry.permalink,
      publishedAt: entry.timestamp,
      metrics: {
        likes: numberFrom(entry.like_count),
        comments: numberFrom(entry.comments_count),
      },
    });
    return item ? [item] : [];
  });
}

function facebookItems(value: unknown): HistoryRecord[] {
  return entries(value).flatMap((entry) => {
    const item = toRecord({
      externalId: entry.id,
      body: entry.message,
      permalink: entry.permalink_url,
      publishedAt: entry.created_time,
      metrics: {
        likes: numberFrom(asRecord(asRecord(entry.reactions)?.summary)?.total_count),
        comments: numberFrom(asRecord(asRecord(entry.comments)?.summary)?.total_count),
        shares: numberFrom(asRecord(entry.shares)?.count),
      },
    });
    return item ? [item] : [];
  });
}

const THREADS_METRICS: Record<string, MetricKey> = {
  views: "impressions",
  likes: "likes",
  replies: "comments",
  reposts: "shares",
};

function threadsItems(value: unknown): HistoryRecord[] {
  return entries(value).flatMap((entry) => {
    const item = toRecord({
      externalId: entry.id,
      body: entry.text,
      permalink: entry.permalink,
      publishedAt: entry.timestamp,
      metrics: metricsFrom(entry, THREADS_METRICS),
    });
    return item ? [item] : [];
  });
}

const YOUTUBE_STATISTICS: Record<string, MetricKey> = {
  viewCount: "impressions",
  likeCount: "likes",
  commentCount: "comments",
};

function youtubeItems(value: unknown): HistoryRecord[] {
  return entries(value).flatMap((entry) => {
    const snippet = asRecord(entry.snippet) ?? {};
    const rawId = entry.id;
    const videoId = typeof rawId === "string"
      ? rawId
      : asText(asRecord(rawId)?.videoId)
        || asText(asRecord(snippet.resourceId)?.videoId)
        || asText(entry.videoId);
    const item = toRecord({
      externalId: videoId,
      body: snippet.title ?? snippet.description,
      permalink: videoId ? `https://www.youtube.com/watch?v=${videoId}` : undefined,
      publishedAt: snippet.publishedAt ?? entry.publishedAt,
      metrics: metricsFrom(asRecord(entry.statistics), YOUTUBE_STATISTICS),
    });
    return item ? [item] : [];
  });
}

/** The history read for one platform. */
export interface HistoryMapping {
  tool: string;
  /** Builds the tool payload from the connected account's platform id. */
  input: (externalId: string) => Record<string, unknown>;
  /** Normalizes the tool output into the records the studio stores. */
  items: (value: unknown) => HistoryRecord[];
}

/**
 * History mappings per platform. A platform is absent when its toolkit has no
 * "list my published posts" tool, and the adapter then returns an empty
 * history instead of guessing a tool.
 */
export const HISTORY_MAPPINGS: Partial<Record<Platform, HistoryMapping>> = {
  facebook: {
    tool: COMPOSIO_TOOLS.facebook.listPosts,
    input: (pageId) => ({
      page_id: pageId,
      fields: "id,message,created_time,permalink_url,shares,reactions.summary(true),comments.summary(true)",
      limit: 100,
    }),
    items: facebookItems,
  },
  instagram: {
    tool: COMPOSIO_TOOLS.instagram.listMedia,
    input: (userId) => ({
      ig_user_id: userId,
      fields: "id,caption,permalink,timestamp,like_count,comments_count,media_type",
      limit: 100,
    }),
    items: instagramItems,
  },
  x: {
    tool: COMPOSIO_TOOLS.x.listPosts,
    input: (userId) => ({
      id: userId,
      max_results: 100,
      tweet_fields: ["created_at", "public_metrics"],
    }),
    items: xItems,
  },
  threads: {
    tool: COMPOSIO_TOOLS.threads.listPosts,
    input: (userId) => ({ user_id: userId, limit: 100 }),
    items: threadsItems,
  },
  youtube: {
    tool: COMPOSIO_TOOLS.youtube.listVideos,
    input: (channelId) => ({ channel_id: channelId, part: "snippet,statistics", maxResults: 50 }),
    items: youtubeItems,
  },
};
