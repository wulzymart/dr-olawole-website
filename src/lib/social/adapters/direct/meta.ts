import "server-only";
import { PLATFORM_LIMITS } from "../../platforms";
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

const GRAPH = "https://graph.facebook.com/v21.0";
const RECONNECT = "Reconnect this account to keep publishing.";
const TIMEOUT_MS = 30_000;
/** Video uploads move bytes through Meta, so they get a longer leash than a JSON call. */
const UPLOAD_TIMEOUT_MS = 120_000;

/**
 * Facebook Pages and Instagram are Meta's Graph API. This deployment has no
 * Meta developer app, so every endpoint, parameter and insight metric below is
 * the documented shape, not a live-tested one.
 * https://developers.facebook.com/docs/pages-api
 * https://developers.facebook.com/docs/instagram-platform/content-publishing
 *
 * The configured app requests pages_manage_posts and instagram_content_publish
 * for publishing; reading and replying to comments additionally needs
 * pages_manage_engagement (Facebook) and instagram_manage_comments
 * (Instagram), which it does not request yet.
 */

const LABELS = { facebook: "Facebook", instagram: "Instagram" } as const;
type MetaPlatform = keyof typeof LABELS;

/** The platform-side page/IG user id: the connected id, else what metadata kept. */
function platformId(
  externalId: string | null,
  metadata: Record<string, unknown>,
  keys: string[],
): string {
  const direct = externalId?.trim();
  if (direct) return direct;
  for (const key of keys) {
    const value = metadata[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number") return String(value);
  }
  throw new StudioError(409, RECONNECT);
}

/** Meta's Graph error body: `{ error: { message, type, code } }`. */
function metaError(body: unknown): { message: string | null; code: number | null } {
  if (!body || typeof body !== "object") return { message: null, code: null };
  const error = (body as Record<string, unknown>).error;
  if (!error || typeof error !== "object") return { message: null, code: null };
  const record = error as Record<string, unknown>;
  const message = typeof record.message === "string" && record.message.trim()
    ? record.message.trim().slice(0, 300)
    : null;
  const raw = record.code;
  const code = typeof raw === "number" ? raw
    : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
  return { message, code: Number.isFinite(code) ? code : null };
}

/** Maps a provider status to a StudioError the worker can classify and the owner can act on. */
function failure(status: number, body: unknown): StudioError {
  const { message, code } = metaError(body);
  // Meta returns an expired or revoked token as HTTP 400 with code 190.
  if (status === 401 || status === 403 || code === 190) {
    return new StudioError(401, `Meta refused this account's access. ${RECONNECT}`);
  }
  // Throttles arrive as HTTP 400 with an application code, not always a 429.
  if (status === 429 || code === 4 || code === 32 || code === 613) {
    return new StudioError(429, "Meta is rate-limiting this account. Try again later.");
  }
  if (status >= 500) return new StudioError(status, "Meta is temporarily unavailable. Try again later.");
  const detail = message ? `: ${message}` : "";
  return new StudioError(status, `Meta rejected the request (${status})${detail}`);
}

/** Calls a Meta endpoint with the access token; no token ever reaches an error. */
async function metaRequest(url: string, init: RequestInit = {}, timeout = TIMEOUT_MS): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(timeout) });
  } catch {
    throw new StudioError(502, "Meta could not be reached. Try again later.");
  }
  if (!response.ok) throw failure(response.status, await response.json().catch(() => null));
  return response;
}

/** The bearer header every Graph call carries; the token is never part of a message. */
function authHeaders(token: string, contentType?: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    ...(contentType ? { "Content-Type": contentType } : {}),
  };
}

/** Posts form fields, the shape every Graph write uses. */
async function postForm(
  url: string,
  params: Record<string, string | undefined>,
  token: string,
): Promise<Response> {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) body.set(key, value);
  }
  return metaRequest(url, {
    method: "POST",
    headers: authHeaders(token, "application/x-www-form-urlencoded"),
    body,
  });
}

/** Reads one string field from a Graph response; ids sometimes come back numeric. */
function stringField(body: unknown, field: string): string | null {
  if (!body || typeof body !== "object") return null;
  const value = (body as Record<string, unknown>)[field];
  if (typeof value === "string" && value) return value;
  if (typeof value === "number") return String(value);
  return null;
}

function idFrom(body: unknown): string | null {
  return stringField(body, "id");
}

function publishedAt(): string {
  return new Date().toISOString();
}

/** The params of a Facebook page post; a link rides along only when set. */
export type FacebookPostParams = { message: string; link?: string };

export function facebookPostParams(input: PublishInput): FacebookPostParams {
  const link = input.options.link;
  return {
    message: input.text,
    ...(typeof link === "string" && link.trim() ? { link: link.trim() } : {}),
  };
}

/** The first video of a post; the reel and video-story edges only take video. */
function firstVideo(input: PublishInput, message: string): PublishMedia {
  const media = input.media.find((item) => item.type.startsWith("video/"));
  if (!media) throw new StudioError(400, message);
  return media;
}

/**
 * Opens a video upload session on a page edge, hands Meta the hosted file URL
 * and returns the video id the finish phase publishes.
 * https://developers.facebook.com/docs/video-api/guides/reels-publishing
 */
async function startVideoUpload(
  pageId: string,
  edge: "video_reels" | "video_stories",
  media: PublishMedia,
  token: string,
): Promise<string> {
  const started = await postForm(`${GRAPH}/${encodeURIComponent(pageId)}/${edge}`, { upload_phase: "start" }, token);
  const body: unknown = await started.json().catch(() => null);
  const videoId = stringField(body, "video_id");
  const uploadUrl = stringField(body, "upload_url");
  if (!videoId || !uploadUrl) {
    throw new StudioError(502, "Facebook did not return an upload session. Try again.");
  }
  // The upload host is rupload.facebook.com and authenticates with OAuth, not Bearer.
  await metaRequest(uploadUrl, {
    method: "POST",
    headers: { Authorization: `OAuth ${token}`, file_url: media.url },
  }, UPLOAD_TIMEOUT_MS);
  return videoId;
}

async function publishFacebookPost(pageId: string, input: PublishInput, token: string): Promise<PublishResult> {
  const images = input.media.filter((media) => media.type.startsWith("image/"));
  const videos = input.media.filter((media) => media.type.startsWith("video/"));
  if (images.length > 0 && videos.length > 0) {
    throw new StudioError(400, "Facebook cannot mix photos and video in one post.");
  }

  if (videos.length > 0) {
    if (videos.length > 1) throw new StudioError(400, "Facebook publishes one video per post.");
    const media = videos[0];
    const response = await postForm(
      `${GRAPH}/${encodeURIComponent(pageId)}/videos`,
      { file_url: media.url, description: input.text },
      token,
    );
    const id = idFrom(await response.json().catch(() => null));
    if (!id) throw new StudioError(502, "Facebook did not return the published video. Try again.");
    return { providerPostId: id, url: `https://www.facebook.com/watch/?v=${id}`, publishedAt: publishedAt() };
  }

  if (images.length === 1) {
    const response = await postForm(
      `${GRAPH}/${encodeURIComponent(pageId)}/photos`,
      { url: images[0].url, caption: input.text },
      token,
    );
    const body: unknown = await response.json().catch(() => null);
    const id = stringField(body, "post_id") ?? idFrom(body);
    if (!id) throw new StudioError(502, "Facebook did not return the published photo. Try again.");
    return { providerPostId: id, url: `https://www.facebook.com/${id}`, publishedAt: publishedAt() };
  }

  if (images.length > 1) {
    // Several photos attach to one feed post: stage each unpublished, then
    // reference them from the post. https://developers.facebook.com/docs/graph-api/reference/page/photos
    const photoIds: string[] = [];
    for (const media of images) {
      const uploaded = await postForm(
        `${GRAPH}/${encodeURIComponent(pageId)}/photos`,
        { url: media.url, published: "false" },
        token,
      );
      const photoId = idFrom(await uploaded.json().catch(() => null));
      if (!photoId) throw new StudioError(502, "Facebook did not return the uploaded photo. Try again.");
      photoIds.push(photoId);
    }
    const response = await postForm(`${GRAPH}/${encodeURIComponent(pageId)}/feed`, {
      message: facebookPostParams(input).message,
      attached_media: JSON.stringify(photoIds.map((id) => ({ media_fbid: id }))),
    }, token);
    const id = idFrom(await response.json().catch(() => null));
    if (!id) throw new StudioError(502, "Facebook did not return the published post. Try again.");
    return { providerPostId: id, url: `https://www.facebook.com/${id}`, publishedAt: publishedAt() };
  }

  const response = await postForm(`${GRAPH}/${encodeURIComponent(pageId)}/feed`, { ...facebookPostParams(input) }, token);
  const id = idFrom(await response.json().catch(() => null));
  if (!id) throw new StudioError(502, "Facebook did not return the published post. Try again.");
  return { providerPostId: id, url: `https://www.facebook.com/${id}`, publishedAt: publishedAt() };
}

async function publishFacebookReel(pageId: string, input: PublishInput, token: string): Promise<PublishResult> {
  const media = firstVideo(input, "Facebook needs a video to publish a reel.");
  const videoId = await startVideoUpload(pageId, "video_reels", media, token);
  await postForm(`${GRAPH}/${encodeURIComponent(pageId)}/video_reels`, {
    upload_phase: "finish",
    video_id: videoId,
    video_state: "PUBLISHED",
    description: input.text,
  }, token);
  return {
    providerPostId: videoId,
    url: `https://www.facebook.com/reel/${videoId}`,
    publishedAt: publishedAt(),
  };
}

async function publishFacebookStory(pageId: string, input: PublishInput, token: string): Promise<PublishResult> {
  const media = input.media[0];
  if (!media) throw new StudioError(400, "Facebook needs media to publish a story.");
  if (input.media.length > 1) throw new StudioError(400, "A Facebook story takes one media item.");

  let postId: string | null;
  if (media.type.startsWith("video/")) {
    const videoId = await startVideoUpload(pageId, "video_stories", media, token);
    const finished = await postForm(`${GRAPH}/${encodeURIComponent(pageId)}/video_stories`, {
      upload_phase: "finish",
      video_id: videoId,
    }, token);
    postId = stringField(await finished.json().catch(() => null), "post_id");
  } else {
    // A photo story is an unpublished photo first, then the story edge.
    const uploaded = await postForm(
      `${GRAPH}/${encodeURIComponent(pageId)}/photos`,
      { url: media.url, published: "false" },
      token,
    );
    const photoId = idFrom(await uploaded.json().catch(() => null));
    if (!photoId) throw new StudioError(502, "Facebook did not return the uploaded photo. Try again.");
    const story = await postForm(
      `${GRAPH}/${encodeURIComponent(pageId)}/photo_stories`,
      { photo_id: photoId },
      token,
    );
    postId = stringField(await story.json().catch(() => null), "post_id");
  }
  if (!postId) throw new StudioError(502, "Facebook did not return the published story. Try again.");
  return { providerPostId: postId, url: `https://www.facebook.com/${postId}`, publishedAt: publishedAt() };
}

/** The page-id metadata keys older connections may have stored instead. */
const FACEBOOK_ID_KEYS = ["page_id", "facebook_page_id"];
const INSTAGRAM_ID_KEYS = ["ig_user_id", "instagram_user_id", "instagram_business_account_id"];

export const facebookAdapter: PublishAdapter = {
  provider: "direct",

  supports(platform, kind) {
    return platform === "facebook" && PLATFORM_LIMITS.facebook.kinds.includes(kind);
  },

  async publish(input: PublishInput): Promise<PublishResult> {
    if (!facebookAdapter.supports(input.platform, input.kind)) {
      throw new StudioError(400, `Facebook cannot publish a ${input.kind}.`);
    }
    const account = await directAccountFor(input.account, input.platform);
    const token = await ensureFreshToken(account);
    const pageId = platformId(input.account.externalId, account.metadata, FACEBOOK_ID_KEYS);
    if (input.kind === "story") return publishFacebookStory(pageId, input, token);
    if (input.kind === "reel") return publishFacebookReel(pageId, input, token);
    return publishFacebookPost(pageId, input, token);
  },
};

/** One Instagram story container: exactly one media URL. */
type InstagramStoryParams = { media_type: "STORIES" } & ({ image_url: string } | { video_url: string });

/** The params of one Instagram media container; a carousel carries its items. */
export type InstagramContainerParams =
  | { media_type: "IMAGE"; image_url: string; caption: string }
  | { media_type: "REELS"; video_url: string; caption: string }
  | InstagramStoryParams
  | { media_type: "CAROUSEL"; caption: string; children: PublishMedia[] };

/** A single-media container (everything but the carousel parent). */
type InstagramMediaParams = Exclude<InstagramContainerParams, { media_type: "CAROUSEL" }>;

export function instagramContainerParams(input: PublishInput): InstagramContainerParams {
  if (input.kind === "story") {
    const media = input.media[0];
    if (!media) throw new StudioError(400, "Instagram needs media to publish a story.");
    if (input.media.length > 1) throw new StudioError(400, "An Instagram story takes one media item.");
    return media.type.startsWith("video/")
      ? { media_type: "STORIES", video_url: media.url }
      : { media_type: "STORIES", image_url: media.url };
  }
  if (input.kind === "reel") {
    const media = input.media[0];
    if (!media) throw new StudioError(400, "Instagram needs a video to publish a reel.");
    if (!media.type.startsWith("video/")) throw new StudioError(400, "An Instagram reel needs a video.");
    return { media_type: "REELS", video_url: media.url, caption: input.text };
  }
  if (input.kind === "carousel" || input.media.length > 1) {
    return { media_type: "CAROUSEL", caption: input.text, children: input.media };
  }
  const media = input.media[0];
  if (!media) throw new StudioError(400, "Instagram needs media to publish.");
  return media.type.startsWith("video/")
    ? { media_type: "REELS", video_url: media.url, caption: input.text }
    : { media_type: "IMAGE", image_url: media.url, caption: input.text };
}

/** The form fields of one container; an image container is inferred from image_url. */
function instagramContainerFields(params: InstagramMediaParams): Record<string, string> {
  switch (params.media_type) {
    case "IMAGE":
      return { image_url: params.image_url, caption: params.caption };
    case "REELS":
      return { media_type: "REELS", video_url: params.video_url, caption: params.caption };
    case "STORIES":
      return {
        media_type: "STORIES",
        ...("video_url" in params ? { video_url: params.video_url } : { image_url: params.image_url }),
      };
  }
}

/** One carousel item container: no caption, only its media. */
function instagramCarouselItemParams(media: PublishMedia): Record<string, string> {
  return media.type.startsWith("video/")
    ? { is_carousel_item: "true", media_type: "VIDEO", video_url: media.url }
    : { is_carousel_item: "true", image_url: media.url };
}

function isVideoContainer(params: InstagramMediaParams): boolean {
  return params.media_type === "REELS" || (params.media_type === "STORIES" && "video_url" in params);
}

const MAX_STATUS_CHECKS = 15;
const STATUS_DELAY_MS = 2_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A video container is transcoded asynchronously and Instagram rejects a
 * publish that beats it. Polls the documented status field and gives up with a
 * retryable error rather than hanging the worker.
 */
async function waitForInstagramContainer(id: string, token: string): Promise<void> {
  for (let check = 0; check < MAX_STATUS_CHECKS; check++) {
    const response = await metaRequest(
      `${GRAPH}/${encodeURIComponent(id)}?fields=status_code`,
      { headers: authHeaders(token) },
    );
    const status = stringField(await response.json().catch(() => null), "status_code") ?? "";
    if (status === "FINISHED" || status === "PUBLISHED") return;
    if (status === "ERROR" || status === "EXPIRED") {
      throw new StudioError(502, `Instagram could not process the media (${status}). Try again.`);
    }
    if (check < MAX_STATUS_CHECKS - 1) await sleep(STATUS_DELAY_MS);
  }
  throw new StudioError(502, "Instagram is still processing the media. Try again in a moment.");
}

async function createInstagramContainer(
  igId: string,
  params: Record<string, string>,
  token: string,
): Promise<string> {
  const response = await postForm(`${GRAPH}/${encodeURIComponent(igId)}/media`, params, token);
  const id = idFrom(await response.json().catch(() => null));
  if (!id) throw new StudioError(502, "Instagram did not return a media container. Try again.");
  return id;
}

export const instagramAdapter: PublishAdapter = {
  provider: "direct",

  supports(platform, kind) {
    return platform === "instagram" && PLATFORM_LIMITS.instagram.kinds.includes(kind);
  },

  async publish(input: PublishInput): Promise<PublishResult> {
    if (!instagramAdapter.supports(input.platform, input.kind)) {
      throw new StudioError(400, `Instagram cannot publish a ${input.kind}.`);
    }
    const account = await directAccountFor(input.account, input.platform);
    const token = await ensureFreshToken(account);
    const igId = platformId(input.account.externalId, account.metadata, INSTAGRAM_ID_KEYS);

    const params = instagramContainerParams(input);
    let creationId: string;
    if (params.media_type === "CAROUSEL") {
      if (params.children.length < 2) {
        throw new StudioError(400, "An Instagram carousel needs at least two items.");
      }
      const childIds: string[] = [];
      for (const media of params.children) {
        const childId = await createInstagramContainer(igId, instagramCarouselItemParams(media), token);
        if (media.type.startsWith("video/")) await waitForInstagramContainer(childId, token);
        childIds.push(childId);
      }
      creationId = await createInstagramContainer(igId, {
        media_type: "CAROUSEL",
        children: childIds.join(","),
        caption: params.caption,
      }, token);
    } else {
      creationId = await createInstagramContainer(igId, instagramContainerFields(params), token);
      if (isVideoContainer(params)) await waitForInstagramContainer(creationId, token);
    }

    // The second step publishes the finished container.
    const published = await postForm(
      `${GRAPH}/${encodeURIComponent(igId)}/media_publish`,
      { creation_id: creationId },
      token,
    );
    const id = idFrom(await published.json().catch(() => null));
    if (!id) throw new StudioError(502, "Instagram did not return the published post. Try again.");
    return { providerPostId: id, publishedAt: publishedAt() };
  },
};

/** The two Meta publish adapters, keyed by platform. */
export const metaAdapters: { facebook: PublishAdapter; instagram: PublishAdapter } = {
  facebook: facebookAdapter,
  instagram: instagramAdapter,
};

/** Graph insight names, one field per studio metric. */
const FACEBOOK_METRIC_KEYS: Record<string, keyof MetricSnapshot> = {
  post_impressions: "impressions",
  post_impressions_unique: "reach",
  post_reactions_by_type_total: "likes",
  post_comments: "comments",
  post_shares: "shares",
  post_video_views: "impressions",
};

const INSTAGRAM_METRIC_KEYS: Record<string, keyof MetricSnapshot> = {
  reach: "reach",
  likes: "likes",
  comments: "comments",
  shares: "shares",
  saved: "saves",
  views: "impressions",
  replies: "comments",
};

const FACEBOOK_POST_METRICS =
  "post_impressions,post_impressions_unique,post_reactions_by_type_total,post_comments,post_shares";

/** Reels and stories are video objects with their own documented metric names. */
const FACEBOOK_KIND_METRICS: Partial<Record<string, string>> = {
  reel: "post_video_views,post_reactions_by_type_total,post_comments,post_shares",
  story: "post_impressions,post_impressions_unique,post_reactions_by_type_total",
};

const INSTAGRAM_MEDIA_METRICS = "reach,likes,comments,shares,saved,views";
const INSTAGRAM_STORY_METRICS = "reach,replies,shares,views";

function facebookMetricNames(kind: string): string {
  return FACEBOOK_KIND_METRICS[kind] ?? FACEBOOK_POST_METRICS;
}

function instagramMetricNames(kind: string): string {
  return kind === "story" ? INSTAGRAM_STORY_METRICS : INSTAGRAM_MEDIA_METRICS;
}

/** Reads one number, accepting Graph's numeric strings. */
function numberFrom(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
  }
  return undefined;
}

/** Graph insights put the number in `values[0].value`, or in `total_value.value` for totals. */
function insightValue(entry: Record<string, unknown>): unknown {
  const values = entry.values;
  if (Array.isArray(values)) {
    const first = values[0];
    if (first && typeof first === "object") {
      const value = (first as Record<string, unknown>).value;
      if (value !== undefined) return value;
    }
  }
  const total = entry.total_value;
  if (total && typeof total === "object") return (total as Record<string, unknown>).value;
  return undefined;
}

/** Sums breakdown objects such as reactions-by-type into one count. */
function sumNumbers(value: unknown): number | undefined {
  const direct = numberFrom(value);
  if (direct !== undefined) return direct;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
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

/** Normalizes a Graph insights payload by metric name; missing values stay unknown, never zero. */
function insightMetrics(
  body: unknown,
  names: Record<string, keyof MetricSnapshot>,
): MetricSnapshot {
  const metrics: MetricSnapshot = {};
  if (!body || typeof body !== "object") return metrics;
  const data = (body as Record<string, unknown>).data;
  if (!Array.isArray(data)) return metrics;
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const key = typeof entry.name === "string" ? names[entry.name] : undefined;
    if (!key) continue;
    const value = sumNumbers(insightValue(entry));
    if (value !== undefined) metrics[key] = value;
  }
  return metrics;
}

async function readMetaAnalytics(
  platform: MetaPlatform,
  result: PublishResult,
  kind: string,
): Promise<MetricSnapshot> {
  const target = await directTargetFor(result.providerPostId, platform);
  const token = await ensureFreshToken(await directAccountFor(target.account, target.platform));
  const metrics = platform === "facebook" ? facebookMetricNames(kind) : instagramMetricNames(kind);
  const response = await metaRequest(
    `${GRAPH}/${encodeURIComponent(result.providerPostId)}/insights?metric=${metrics}`,
    { headers: authHeaders(token) },
  );
  const snapshot = insightMetrics(
    await response.json().catch(() => null),
    platform === "facebook" ? FACEBOOK_METRIC_KEYS : INSTAGRAM_METRIC_KEYS,
  );
  if (Object.keys(snapshot).length === 0) {
    throw new StudioError(502, `${LABELS[platform]} returned no usable post metrics. Try again later.`);
  }
  return snapshot;
}

/** Resolves one direct account from its platform-side id and returns a fresh token. */
async function tokenForExternalId(platform: MetaPlatform, externalId: string | null): Promise<string> {
  if (!externalId) throw new StudioError(409, RECONNECT);
  // Direct accounts store the platform id as both external and connected id.
  const account = await directAccountFor(
    { provider: "direct", connectedAccountId: externalId, externalId },
    platform,
  );
  return ensureFreshToken(account);
}

const FACEBOOK_COMMENT_QUERY = "fields=id,message,created_time,from,parent,permalink_url&filter=stream&limit=100";
const INSTAGRAM_COMMENT_QUERY = "fields=id,text,username,timestamp,parent_id,from";

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/** Flattens one Graph comment into an inbox record; entries without an id or time are skipped. */
function commentRecord(value: unknown, platform: MetaPlatform, postId: string): InboxRecord | null {
  const entry = record(value);
  const externalId = text(entry.id);
  const receivedAt = text(entry.timestamp ?? entry.created_time);
  if (!externalId || !receivedAt) return null;
  const from = record(entry.from);
  const parent = record(entry.parent);
  const picture = record(record(from.picture).data);
  return {
    externalId,
    kind: "comment",
    authorName: text(entry.username) || text(from.username) || text(from.name) || `${LABELS[platform]} user`,
    authorAvatar: text(entry.profile_pic_url) || text(from.profile_pic_url) || text(picture.url) || null,
    body: text(entry.text ?? entry.message),
    permalink: text(entry.permalink_url) || text(entry.permalink) || null,
    // The post a comment hangs under; the post being read when Graph omits it.
    parentExternalId: text(entry.parent_id) || text(parent.id) || postId,
    receivedAt,
  };
}

async function listMetaInbox(
  platform: MetaPlatform,
  input: { since: string; account: { externalId: string | null }; posts: { providerPostId: string }[] },
): Promise<InboxRecord[]> {
  const token = await tokenForExternalId(platform, input.account.externalId);
  const query = platform === "facebook" ? FACEBOOK_COMMENT_QUERY : INSTAGRAM_COMMENT_QUERY;
  const records: InboxRecord[] = [];
  for (const post of input.posts) {
    const response = await metaRequest(
      `${GRAPH}/${encodeURIComponent(post.providerPostId)}/comments?${query}`,
      { headers: authHeaders(token) },
    );
    const body: unknown = await response.json().catch(() => null);
    const data = body && typeof body === "object" ? (body as Record<string, unknown>).data : undefined;
    if (!Array.isArray(data)) continue;
    for (const entry of data) {
      const item = commentRecord(entry, platform, post.providerPostId);
      if (item) records.push(item);
    }
  }
  return records.filter((item) => item.receivedAt >= input.since);
}

async function replyToMetaComment(
  platform: MetaPlatform,
  item: InboxRecord,
  body: string,
): Promise<void> {
  // The parent post both owns the account and is the object the comment hangs under.
  const postId = item.parentExternalId;
  if (!postId) throw new StudioError(400, `This comment is not linked to a ${LABELS[platform]} post.`);
  const target = await directTargetFor(postId, platform);
  const token = await ensureFreshToken(await directAccountFor(target.account, target.platform));
  // Facebook replies on the comment's own comments edge; Instagram has a replies edge.
  const url = platform === "facebook"
    ? `${GRAPH}/${encodeURIComponent(item.externalId)}/comments`
    : `${GRAPH}/${encodeURIComponent(item.externalId)}/replies`;
  await postForm(url, { message: body }, token);
}

function metaEngagement(platform: MetaPlatform): EngagementAdapter {
  return {
    analytics: (result, kind) => readMetaAnalytics(platform, result, kind),
    inboxKinds: () => ["comment"],
    listInbox: (input) => listMetaInbox(platform, input),
    reply: (item, body) => replyToMetaComment(platform, item, body),
  };
}

/**
 * Meta engagement. Reads run on the page/IG token stored with the account;
 * insights need read_insights / instagram_manage_insights and comments need
 * pages_manage_engagement / instagram_manage_comments, which the configured
 * app does not request yet. Like LinkedIn, these adapters stay out of
 * `registry.ts` until that product access exists, so no call is guaranteed
 * to 403.
 */
export const facebookEngagement: EngagementAdapter = metaEngagement("facebook");
export const instagramEngagement: EngagementAdapter = metaEngagement("instagram");
