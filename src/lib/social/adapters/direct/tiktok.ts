import "server-only";
import { PLATFORM_LIMITS } from "../../platforms";
import { StudioError } from "../../posts";
import type {
  EngagementAdapter,
  HistoryRecord,
  MetricSnapshot,
  PublishAdapter,
  PublishInput,
  PublishMedia,
  PublishResult,
} from "../types";
import { directAccountFor, directTargetFor, ensureFreshToken } from "./base";

const API = "https://open.tiktokapis.com";
const VIDEO_INIT_URL = `${API}/v2/post/publish/video/init/`;
const PHOTO_INIT_URL = `${API}/v2/post/publish/content/init/`;
const STATUS_URL = `${API}/v2/post/publish/status/fetch/`;
const VIDEO_LIST_URL = `${API}/v2/video/list/`;
const VIDEO_QUERY_URL = `${API}/v2/video/query/`;
const RECONNECT = "Reconnect this account to keep publishing.";
const TIMEOUT_MS = 30_000;
const MAX_STATUS_CHECKS = 15;
const STATUS_DELAY_MS = 2_000;
/** A photo post's title is much shorter than a video's; the caption goes in the description. */
const PHOTO_TITLE_LIMIT = 90;
/** The Display API fields the analytics and history reads need. */
const VIDEO_FIELDS = "id,title,video_description,create_time,share_url,like_count,comment_count,share_count,view_count";

/**
 * TikTok's Content Posting and Display APIs. This deployment has no TikTok
 * developer app, so every endpoint, parameter and field below is the
 * documented shape, not a live-tested one.
 * https://developers.tiktok.com/doc/content-posting-api-get-started
 * https://developers.tiktok.com/doc/display-api-get-started
 *
 * The configured app requests user.info.basic, video.publish, video.upload
 * and video.list. Comment reads and replies need the separate Comment API
 * scopes, so the engagement adapter leaves the inbox empty.
 */

/** The caption: the explicit title, else the body, never over TikTok's limit. */
function caption(input: PublishInput): string {
  return (input.title?.trim() || input.text).slice(0, PLATFORM_LIMITS.tiktok.title);
}

/**
 * The requested visibility. The app is unaudited, so TikTok only allows
 * private posts until it approves a wider posting scope: SELF_ONLY is the
 * safe default, and only an explicit privacy_level overrides it.
 */
function privacyLevel(input: PublishInput): string {
  const value = input.options.privacy_level;
  return typeof value === "string" && value.trim() ? value.trim() : "SELF_ONLY";
}

/** The first video in the post; the video endpoint publishes video only. */
function videoMedia(input: PublishInput): PublishMedia {
  const media = input.media.find((item) => item.type.startsWith("video/"));
  if (!media) throw new StudioError(400, "TikTok needs a video.");
  return media;
}

/** The images of a photo post; TikTok takes up to 35 per post. */
function photoMedia(input: PublishInput): string[] {
  const urls = input.media
    .filter((item) => item.type.startsWith("image/"))
    .map((item) => item.url);
  if (urls.length === 0) throw new StudioError(400, "TikTok needs an image.");
  return urls;
}

/** The body of a direct video post. */
export function tiktokVideoParams(input: PublishInput): {
  post_info: { title: string; privacy_level: string };
  source_info: { source: "PULL_FROM_URL"; video_url: string };
} {
  const media = videoMedia(input);
  return {
    post_info: { title: caption(input), privacy_level: privacyLevel(input) },
    source_info: { source: "PULL_FROM_URL", video_url: media.url },
  };
}

/** The body of a direct photo post; TikTok pulls every image from its URL. */
export function tiktokPhotoParams(input: PublishInput): {
  post_info: { title: string; description: string; privacy_level: string };
  source_info: { source: "PULL_FROM_URL"; photo_cover_index: number; photo_images: string[] };
  post_mode: "DIRECT_POST";
  media_type: "PHOTO";
} {
  const photoImages = photoMedia(input);
  return {
    post_info: {
      title: (input.title?.trim() || input.text).slice(0, PHOTO_TITLE_LIMIT),
      description: input.text,
      privacy_level: privacyLevel(input),
    },
    source_info: { source: "PULL_FROM_URL", photo_cover_index: 0, photo_images: photoImages },
    post_mode: "DIRECT_POST",
    media_type: "PHOTO",
  };
}

/** TikTok's error body: `{ error: { code, message, log_id } }`; "ok" means no error. */
function tiktokError(body: unknown): { code: string | null; message: string | null } {
  if (!body || typeof body !== "object") return { code: null, message: null };
  const error = (body as Record<string, unknown>).error;
  if (!error || typeof error !== "object") return { code: null, message: null };
  const record = error as Record<string, unknown>;
  const raw = record.code;
  const code = typeof raw === "string" && raw.trim() && raw.trim() !== "ok" ? raw.trim() : null;
  const message = typeof record.message === "string" && record.message.trim()
    ? record.message.trim().slice(0, 300)
    : null;
  return { code, message };
}

/** Maps a provider status to a StudioError the worker can classify and the owner can act on. */
function failure(status: number, body: unknown): StudioError {
  const { code, message } = tiktokError(body);
  // TikTok reports an expired or revoked token with its own error codes, often under HTTP 200.
  if (status === 401 || status === 403
    || code === "access_token_invalid" || code === "scope_not_authorized"
    || code === "scope_permission_missed" || code === "unauthorized") {
    return new StudioError(401, `TikTok refused this account's access. ${RECONNECT}`);
  }
  if (status === 429
    || code === "rate_limit_exceeded" || code === "spam_risk_too_many_posts" || code === "reached_active_user_cap") {
    return new StudioError(429, "TikTok is rate-limiting this account. Try again later.");
  }
  if (code === "video_pull_failed") {
    return new StudioError(502, "TikTok could not download the media. Check the media URL and try again.");
  }
  if (status >= 500 || code === "internal_error") {
    return new StudioError(502, "TikTok is temporarily unavailable. Try again later.");
  }
  // An error body under HTTP 200 is still a rejection, never a success status.
  const normalized = status >= 400 ? status : 400;
  const detail = message ? `: ${message}` : "";
  return new StudioError(normalized, `TikTok rejected the request (${normalized})${detail}`);
}

/** Calls a TikTok endpoint with the access token; no token ever reaches an error. */
async function tiktokRequest(url: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new StudioError(502, "TikTok could not be reached. Try again later.");
  }
  if (!response.ok) throw failure(response.status, await response.json().catch(() => null));
  return response;
}

/**
 * Calls a TikTok endpoint and reads its JSON. TikTok often answers HTTP 200
 * with the failure in `error.code`, so the body is checked, not just the status.
 */
async function tiktokJson(url: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const response = await tiktokRequest(url, init);
  const body: unknown = await response.json().catch(() => null);
  if (tiktokError(body).code) throw failure(response.status, body);
  return body && typeof body === "object" ? body as Record<string, unknown> : {};
}

/** The `data` object every TikTok response wraps its payload in. */
function dataOf(body: Record<string, unknown>): Record<string, unknown> {
  const data = body.data;
  return data && typeof data === "object" ? data as Record<string, unknown> : {};
}

/** The bearer header every TikTok call carries; the token is never part of a message. */
function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" };
}

/** Starts one direct post and returns the publish id its status is polled by. */
async function initPublish(url: string, params: object, token: string): Promise<string> {
  const body = await tiktokJson(url, {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify(params),
  });
  const publishId = dataOf(body).publish_id;
  if (typeof publishId !== "string" || !publishId) {
    throw new StudioError(502, "TikTok did not return a publish id. Try again.");
  }
  return publishId;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * TikTok downloads and processes the media asynchronously after the init
 * call, so the publish is complete only once the status says so. Gives up with
 * a retryable error rather than hanging the worker.
 */
async function waitForPublish(publishId: string, token: string): Promise<string> {
  for (let check = 0; check < MAX_STATUS_CHECKS; check++) {
    const body = await tiktokJson(STATUS_URL, {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({ publish_id: publishId }),
    });
    const data = dataOf(body);
    const status = typeof data.status === "string" ? data.status : "";
    if (status === "PUBLISH_COMPLETE") return publishedPostId(data, publishId);
    if (status === "FAILED") {
      const reason = typeof data.fail_reason === "string" && data.fail_reason
        ? `: ${data.fail_reason.slice(0, 200)}`
        : "";
      throw new StudioError(502, `TikTok could not publish this post${reason}`);
    }
    if (check < MAX_STATUS_CHECKS - 1) await sleep(STATUS_DELAY_MS);
  }
  throw new StudioError(502, "TikTok is still processing this post. Try again in a moment.");
}

/**
 * The public post id from a completed publish. The field is TikTok's own
 * spelling; the publish id stands in when TikTok has not exposed one so the
 * target still resolves to the account that owns it.
 */
function publishedPostId(data: Record<string, unknown>, publishId: string): string {
  const ids = data.publicaly_available_post_id;
  const first = Array.isArray(ids) ? ids[0] : undefined;
  if (typeof first === "string" && first) return first;
  if (typeof first === "number" && Number.isFinite(first)) return String(first);
  return publishId;
}

export const tiktokAdapter: PublishAdapter = {
  provider: "direct",

  supports(platform, kind) {
    return platform === "tiktok" && PLATFORM_LIMITS.tiktok.kinds.includes(kind);
  },

  async publish(input: PublishInput): Promise<PublishResult> {
    if (!tiktokAdapter.supports(input.platform, input.kind)) {
      throw new StudioError(400, `TikTok cannot publish a ${input.kind}.`);
    }
    // Build the payload first so bad media fails before any account lookup.
    const isVideo = input.kind === "video";
    const url = isVideo ? VIDEO_INIT_URL : PHOTO_INIT_URL;
    const params = isVideo ? tiktokVideoParams(input) : tiktokPhotoParams(input);

    const token = await ensureFreshToken(await directAccountFor(input.account, input.platform));
    const publishId = await initPublish(url, params, token);
    const providerPostId = await waitForPublish(publishId, token);
    return { providerPostId, publishedAt: new Date().toISOString() };
  },
};

/** Display API count names, one field per studio metric. */
const VIDEO_METRIC_KEYS: Record<string, keyof MetricSnapshot> = {
  like_count: "likes",
  comment_count: "comments",
  share_count: "shares",
  view_count: "impressions",
};

/** Reads one number, accepting the numeric strings TikTok sometimes returns. */
function numberFrom(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
  }
  return undefined;
}

function stringFrom(value: unknown): string | null {
  if (typeof value === "string" && value) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

/** The video entries of a Display API response: `data.videos`. */
function videoEntries(body: unknown): Record<string, unknown>[] {
  if (!body || typeof body !== "object") return [];
  const data = (body as Record<string, unknown>).data;
  const videos = data && typeof data === "object" ? (data as Record<string, unknown>).videos : undefined;
  if (!Array.isArray(videos)) return [];
  return videos.filter((video): video is Record<string, unknown> =>
    Boolean(video) && typeof video === "object" && !Array.isArray(video));
}

/** One video's counters; missing values stay unknown, never zero. */
function videoMetrics(video: Record<string, unknown>): MetricSnapshot {
  const metrics: MetricSnapshot = {};
  for (const [name, key] of Object.entries(VIDEO_METRIC_KEYS)) {
    const value = numberFrom(video[name]);
    if (value !== undefined) metrics[key] = value;
  }
  return metrics;
}

/** Resolves one direct account from its platform-side id and returns a fresh token. */
async function tokenForExternalId(externalId: string | null): Promise<string> {
  if (!externalId) throw new StudioError(409, RECONNECT);
  // Direct accounts store the platform id as both external and connected id.
  const account = await directAccountFor(
    { provider: "direct", connectedAccountId: externalId, externalId },
    "tiktok",
  );
  return ensureFreshToken(account);
}

/**
 * TikTok engagement. Analytics queries the one published video by id, which
 * the Display API's video.list scope covers; the paginated list read backs the
 * published history. Comments need the Comment API scopes the app lacks.
 */
export const tiktokEngagement: EngagementAdapter = {
  async analytics(result: PublishResult): Promise<MetricSnapshot> {
    const target = await directTargetFor(result.providerPostId, "tiktok");
    const token = await ensureFreshToken(await directAccountFor(target.account, target.platform));
    const body = await tiktokJson(`${VIDEO_QUERY_URL}?fields=${VIDEO_FIELDS}`, {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({ filters: { video_ids: [result.providerPostId] } }),
    });
    const video = videoEntries(body)[0];
    const metrics = video ? videoMetrics(video) : {};
    if (Object.keys(metrics).length === 0) {
      throw new StudioError(502, "TikTok returned no usable post metrics. Try again later.");
    }
    return metrics;
  },

  inboxKinds: () => [],

  async listInbox() {
    return [];
  },

  async listHistory({ account }): Promise<HistoryRecord[]> {
    const token = await tokenForExternalId(account.externalId);
    const body = await tiktokJson(`${VIDEO_LIST_URL}?fields=${VIDEO_FIELDS}`, {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({ max_count: 20 }),
    });
    const records: HistoryRecord[] = [];
    for (const video of videoEntries(body)) {
      const externalId = stringFrom(video.id);
      const createdAt = numberFrom(video.create_time);
      if (!externalId || createdAt === undefined) continue;
      records.push({
        externalId,
        body: stringFrom(video.video_description) ?? stringFrom(video.title) ?? "",
        permalink: stringFrom(video.share_url),
        publishedAt: new Date(createdAt * 1000).toISOString(),
        metrics: videoMetrics(video),
      });
    }
    return records;
  },
};
