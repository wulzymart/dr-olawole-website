import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { socialAccounts, socialInboxItems } from "@/lib/db/schema";
import { splitThread } from "../../content";
import { PLATFORM_LIMITS, textLimit } from "../../platforms";
import { StudioError } from "../../posts";
import type {
  EngagementAdapter,
  InboxRecord,
  MetricSnapshot,
  PublishAdapter,
  PublishInput,
  PublishMedia,
  PublishResult,
} from "../types";
import { directAccountFor, directTargetFor, ensureFreshToken } from "./base";

const API = "https://api.x.com";
const TWEETS_URL = `${API}/2/tweets`;
const USERS_URL = `${API}/2/users`;
/**
 * Media still uploads through the v1.1 service, using the OAuth 2 user token
 * with the media.write scope. This deployment has no X developer app, so the
 * upload commands, the mention fields and the analytics fields below are the
 * documented shapes, not live-tested ones.
 */
const MEDIA_URL = "https://upload.twitter.com/1.1/media/upload.json";
const POST_URL = "https://x.com/i/status/";
const RECONNECT = "Reconnect this account to keep publishing.";
const TIMEOUT_MS = 30_000;
/** Uploads move file bytes, so they get a longer leash than a JSON call. */
const UPLOAD_TIMEOUT_MS = 120_000;

/** One tweet request body: text, optional media, and the thread link. */
export interface XTweetPayload {
  text: string;
  media?: { media_ids: string[] };
  reply?: { in_reply_to_tweet_id: string };
}

/**
 * The payload of one tweet. Media ids are attached only after their upload
 * finished, so a text-only post never carries a media object.
 */
export function xPostPayload(input: PublishInput, mediaIds: string[] = []): XTweetPayload {
  return {
    text: input.text,
    ...(mediaIds.length > 0 ? { media: { media_ids: mediaIds } } : {}),
  };
}

/** A thread split at X's text limit, one tweet per part. */
export function xThreadPayload(input: PublishInput): { text: string }[] {
  return splitThread(input.text, textLimit("x")).map((text) => ({ text }));
}

/** X's error body: `{ title, detail, errors: [{ message }] }` or an OAuth `{ error, error_description }`. */
function xError(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const first = Array.isArray(record.errors) ? record.errors[0] : undefined;
  const candidates = [
    record.detail,
    first && typeof first === "object" ? (first as Record<string, unknown>).message : undefined,
    record.title,
    record.error_description,
    record.error,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim().slice(0, 300);
  }
  return null;
}

/** Maps a provider status to a StudioError the worker can classify and the owner can act on. */
function failure(status: number, body: unknown): StudioError {
  const message = xError(body);
  if (status === 401 || status === 403) {
    return new StudioError(status, `X refused this account's access. ${RECONNECT}`);
  }
  if (status === 429) return new StudioError(429, "X is rate-limiting this account. Try again later.");
  if (status >= 500) return new StudioError(status, "X is temporarily unavailable. Try again later.");
  const detail = message ? `: ${message}` : "";
  return new StudioError(status, `X rejected the request (${status})${detail}`);
}

/** Calls an X endpoint with the access token; no token ever reaches an error. */
async function xRequest(url: string, init: RequestInit = {}, timeout = TIMEOUT_MS): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(timeout) });
  } catch {
    throw new StudioError(502, "X could not be reached. Try again later.");
  }
  if (!response.ok) throw failure(response.status, await response.json().catch(() => null));
  return response;
}

/** The bearer header every X call carries; the token is never part of a message. */
function authHeaders(token: string, contentType?: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    ...(contentType ? { "Content-Type": contentType } : {}),
  };
}

/** Downloads the short-lived signed media URL the worker built; it is not an X endpoint. */
async function mediaBytes(media: PublishMedia): Promise<ArrayBuffer> {
  let response: Response;
  try {
    response = await fetch(media.url, { cache: "no-store", signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
  } catch {
    throw new StudioError(502, "The media file could not be downloaded. Try again.");
  }
  if (!response.ok) {
    throw new StudioError(502, "The media file could not be downloaded. Re-upload it and try again.");
  }
  return response.arrayBuffer();
}

/** X needs the category for video and GIF uploads; images are inferred from the type. */
function mediaCategory(type: string): string | undefined {
  if (type.startsWith("video/")) return "tweet_video";
  if (type === "image/gif") return "tweet_gif";
  return undefined;
}

/** The processing state of a just-finalized upload, when X reports one (video). */
function processingState(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const processing = (body as Record<string, unknown>).processing_info;
  if (!processing || typeof processing !== "object") return null;
  const state = (processing as Record<string, unknown>).state;
  return typeof state === "string" ? state : null;
}

/**
 * Uploads one file through the v1.1 chunked media flow: INIT declares the
 * size and type, one APPEND segment carries the bytes, FINALIZE closes it.
 * The returned id is what a tweet references in `media.media_ids`.
 */
async function uploadMedia(media: PublishMedia, token: string): Promise<string> {
  const bytes = await mediaBytes(media);
  const category = mediaCategory(media.type);
  const init = await xRequest(MEDIA_URL, {
    method: "POST",
    headers: authHeaders(token, "application/x-www-form-urlencoded"),
    body: new URLSearchParams({
      command: "INIT",
      total_bytes: String(bytes.byteLength),
      media_type: media.type,
      ...(category ? { media_category: category } : {}),
    }),
  }, UPLOAD_TIMEOUT_MS);
  const created: unknown = await init.json().catch(() => null);
  const mediaId = created && typeof created === "object"
    ? (created as Record<string, unknown>).media_id_string
    : undefined;
  if (typeof mediaId !== "string" || !mediaId) {
    throw new StudioError(502, "X did not return a media id. Try again.");
  }

  // One segment carries the whole file; X only requires chunking for very large videos.
  await xRequest(
    `${MEDIA_URL}?command=APPEND&media_id=${encodeURIComponent(mediaId)}&segment_index=0`,
    { method: "POST", headers: authHeaders(token, media.type), body: bytes },
    UPLOAD_TIMEOUT_MS,
  );

  const finalized = await xRequest(MEDIA_URL, {
    method: "POST",
    headers: authHeaders(token, "application/x-www-form-urlencoded"),
    body: new URLSearchParams({ command: "FINALIZE", media_id: mediaId }),
  }, UPLOAD_TIMEOUT_MS);
  // Video is transcoded asynchronously; tweeting before it succeeds fails at X.
  const state = processingState(await finalized.json().catch(() => null));
  if (state && state !== "succeeded") {
    throw new StudioError(502, "X is still processing the media. Try again in a moment.");
  }
  return mediaId;
}

/** The id of the created tweet from `{ data: { id } }`. */
function tweetId(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const data = (body as Record<string, unknown>).data;
  if (!data || typeof data !== "object") return null;
  const id = (data as Record<string, unknown>).id;
  return typeof id === "string" && id ? id : null;
}

export const xAdapter: PublishAdapter = {
  provider: "direct",

  supports(platform, kind) {
    return platform === "x" && PLATFORM_LIMITS.x.kinds.includes(kind);
  },

  async publish(input: PublishInput): Promise<PublishResult> {
    if (!xAdapter.supports(input.platform, input.kind)) {
      throw new StudioError(400, `X cannot publish a ${input.kind}.`);
    }
    const account = await directAccountFor(input.account, input.platform);
    const token = await ensureFreshToken(account);

    const mediaIds: string[] = [];
    for (const media of input.media) mediaIds.push(await uploadMedia(media, token));

    const parts = input.kind === "thread" ? xThreadPayload(input) : [xPostPayload(input)];
    if (parts.length === 0) throw new StudioError(400, "X needs some text to publish.");

    const ids: string[] = [];
    for (const part of parts) {
      const payload: XTweetPayload = { ...part };
      // Media belongs to the first tweet; later tweets only continue the thread.
      if (ids.length === 0 && mediaIds.length > 0) payload.media = { media_ids: mediaIds };
      const previous = ids[ids.length - 1];
      if (previous) payload.reply = { in_reply_to_tweet_id: previous };

      const response = await xRequest(TWEETS_URL, {
        method: "POST",
        headers: authHeaders(token, "application/json"),
        body: JSON.stringify(payload),
      });
      const id = tweetId(await response.json().catch(() => null));
      if (!id) throw new StudioError(502, "X did not return the published post. Try again.");
      ids.push(id);
    }

    const first = ids[0];
    if (!first) throw new StudioError(502, "X did not return the published post. Try again.");
    return { providerPostId: first, url: `${POST_URL}${first}`, publishedAt: new Date().toISOString() };
  },
};

/** X's public metrics, one field per studio metric. Quote tweets are not folded into shares. */
const PUBLIC_METRIC_KEYS: Record<string, keyof MetricSnapshot> = {
  impression_count: "impressions",
  like_count: "likes",
  reply_count: "comments",
  retweet_count: "shares",
  bookmark_count: "saves",
};

/** Reads `data[0].public_metrics` from a tweet lookup; missing counts stay unknown, never zero. */
function publicMetrics(body: unknown): MetricSnapshot {
  const metrics: MetricSnapshot = {};
  if (!body || typeof body !== "object") return metrics;
  const data = (body as Record<string, unknown>).data;
  const tweet = Array.isArray(data) ? data[0] : data;
  if (!tweet || typeof tweet !== "object") return metrics;
  const counts = (tweet as Record<string, unknown>).public_metrics;
  if (!counts || typeof counts !== "object") return metrics;
  for (const [name, key] of Object.entries(PUBLIC_METRIC_KEYS)) {
    const raw = (counts as Record<string, unknown>)[name];
    const value = typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
    if (Number.isFinite(value)) metrics[key] = value;
  }
  return metrics;
}

/** The mention fields the inbox needs: timestamps, authors and the replied-to tweet. */
const MENTIONS_QUERY = "max_results=100&tweet.fields=created_at,author_id,referenced_tweets&expansions=author_id&user.fields=name,username,profile_image_url";

/**
 * Resolves one direct account from its platform-side id and returns a fresh
 * token. Direct accounts store the platform id as both external and connected id.
 */
async function tokenForExternalId(externalId: string): Promise<string> {
  const account = await directAccountFor(
    { provider: "direct", connectedAccountId: externalId, externalId },
    "x",
  );
  return ensureFreshToken(account);
}

/** The expanded authors of a mentions payload, keyed by user id. */
function mentionUsers(body: unknown): Map<string, Record<string, unknown>> {
  const users = new Map<string, Record<string, unknown>>();
  if (!body || typeof body !== "object") return users;
  const includes = (body as Record<string, unknown>).includes;
  const expanded = includes && typeof includes === "object"
    ? (includes as Record<string, unknown>).users
    : undefined;
  if (!Array.isArray(expanded)) return users;
  for (const user of expanded) {
    if (!user || typeof user !== "object") continue;
    const record = user as Record<string, unknown>;
    if (typeof record.id === "string") users.set(record.id, record);
  }
  return users;
}

/** Flattens the mentions payload into inbox records with their authors resolved. */
function mentionRecords(body: unknown): InboxRecord[] {
  if (!body || typeof body !== "object") return [];
  const data = (body as Record<string, unknown>).data;
  if (!Array.isArray(data)) return [];
  const users = mentionUsers(body);
  const records: InboxRecord[] = [];
  for (const entry of data) {
    if (!entry || typeof entry !== "object") continue;
    const tweet = entry as Record<string, unknown>;
    const id = typeof tweet.id === "string" ? tweet.id : "";
    if (!id) continue;
    const author = users.get(typeof tweet.author_id === "string" ? tweet.author_id : "");
    const username = typeof author?.username === "string" ? author.username : null;
    const name = typeof author?.name === "string" ? author.name : username;
    const repliedTo = Array.isArray(tweet.referenced_tweets)
      ? tweet.referenced_tweets.find((ref) => ref && typeof ref === "object"
        && (ref as Record<string, unknown>).type === "replied_to")
      : undefined;
    records.push({
      externalId: id,
      kind: "mention",
      authorName: name ?? "X user",
      authorAvatar: typeof author?.profile_image_url === "string" ? author.profile_image_url : null,
      body: typeof tweet.text === "string" ? tweet.text : "",
      permalink: username ? `https://x.com/${username}/status/${id}` : `https://x.com/i/status/${id}`,
      parentExternalId: repliedTo && typeof (repliedTo as Record<string, unknown>).id === "string"
        ? (repliedTo as Record<string, unknown>).id as string
        : null,
      receivedAt: typeof tweet.created_at === "string" ? tweet.created_at : "",
    });
  }
  return records;
}

/**
 * Resolves the direct account that owns a stored inbox item. The item row is
 * the only place the owning account survives into a reply, so it is read by
 * its unique platform/tweet key before the account's token is refreshed.
 */
async function tokenForInboxItem(item: InboxRecord): Promise<string> {
  const [row] = await getDb().select({
    connectedAccountId: socialAccounts.connected_account_id,
    externalId: socialAccounts.external_id,
  })
    .from(socialInboxItems)
    .innerJoin(socialAccounts, eq(socialAccounts.id, socialInboxItems.account_id))
    .where(and(
      eq(socialInboxItems.platform, "x"),
      eq(socialInboxItems.external_id, item.externalId),
    ))
    .limit(1);
  if (!row) throw new StudioError(409, RECONNECT);
  const account = await directAccountFor(
    { provider: "direct", connectedAccountId: row.connectedAccountId, externalId: row.externalId },
    "x",
  );
  return ensureFreshToken(account);
}

/**
 * X engagement. The configured OAuth app requests tweet.read, users.read and
 * tweet.write, which cover analytics, mentions and replies; there is no X app
 * in this deployment to verify them against.
 */
export const xEngagement: EngagementAdapter = {
  async analytics(result: PublishResult): Promise<MetricSnapshot> {
    const target = await directTargetFor(result.providerPostId, "x");
    const token = await ensureFreshToken(await directAccountFor(target.account, target.platform));
    const response = await xRequest(
      `${TWEETS_URL}?ids=${encodeURIComponent(result.providerPostId)}&tweet.fields=public_metrics`,
      { headers: authHeaders(token) },
    );
    const metrics = publicMetrics(await response.json().catch(() => null));
    if (Object.keys(metrics).length === 0) {
      throw new StudioError(502, "X returned no usable post metrics. Try again later.");
    }
    return metrics;
  },

  inboxKinds: () => ["mention"],

  async listInbox({ since, account }): Promise<InboxRecord[]> {
    const userId = account.externalId;
    if (!userId) throw new StudioError(409, RECONNECT);
    const token = await tokenForExternalId(userId);
    const response = await xRequest(
      `${USERS_URL}/${encodeURIComponent(userId)}/mentions?${MENTIONS_QUERY}`,
      { headers: authHeaders(token) },
    );
    return mentionRecords(await response.json().catch(() => null))
      .filter((record) => record.receivedAt >= since);
  },

  async reply(item: InboxRecord, body: string): Promise<void> {
    const token = await tokenForInboxItem(item);
    await xRequest(TWEETS_URL, {
      method: "POST",
      headers: authHeaders(token, "application/json"),
      body: JSON.stringify({
        text: body,
        reply: { in_reply_to_tweet_id: item.externalId },
      }),
    });
  },
};
