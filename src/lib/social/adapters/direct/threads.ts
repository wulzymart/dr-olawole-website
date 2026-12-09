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

const BASE = "https://graph.threads.net/v1.0";
const RECONNECT = "Reconnect this account to keep publishing.";
const TIMEOUT_MS = 30_000;

/**
 * Threads is Meta's Graph API over the threads.net host. This deployment has
 * no Threads developer app, so the endpoints, the container fields and the
 * insight metric names below are the documented shapes, not live-tested ones.
 * https://developers.facebook.com/docs/threads
 */

/** The params of one Threads media container; a carousel carries the media to create first. */
export type ThreadsContainerParams =
  | { media_type: "TEXT"; text: string }
  | { media_type: "IMAGE"; text: string; image_url: string; alt_text?: string }
  | { media_type: "VIDEO"; text: string; video_url: string; alt_text?: string }
  | { media_type: "CAROUSEL"; text: string; children: PublishMedia[] };

/**
 * The container params for one target. Threads takes one media item per
 * container, so more than one item (or the carousel kind) becomes a carousel
 * whose children the publish step creates first.
 */
export function threadsContainerParams(input: PublishInput): ThreadsContainerParams {
  if (input.kind === "carousel" || input.media.length > 1) {
    return { media_type: "CAROUSEL", text: input.text, children: input.media };
  }
  const media = input.media[0];
  if (!media) return { media_type: "TEXT", text: input.text };
  const alt = media.alt ? { alt_text: media.alt } : {};
  return media.type.startsWith("video/")
    ? { media_type: "VIDEO", text: input.text, video_url: media.url, ...alt }
    : { media_type: "IMAGE", text: input.text, image_url: media.url, ...alt };
}

/** One carousel item container: it carries no text, only its media. */
function carouselItemParams(media: PublishMedia): Record<string, string> {
  const isVideo = media.type.startsWith("video/");
  return {
    media_type: isVideo ? "VIDEO" : "IMAGE",
    is_carousel_item: "true",
    ...(isVideo ? { video_url: media.url } : { image_url: media.url }),
    ...(media.alt ? { alt_text: media.alt } : {}),
  };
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
    return new StudioError(401, `Threads refused this account's access. ${RECONNECT}`);
  }
  if (status === 429 || code === 4 || code === 32 || code === 613) {
    return new StudioError(429, "Threads is rate-limiting this account. Try again later.");
  }
  if (status >= 500) return new StudioError(status, "Threads is temporarily unavailable. Try again later.");
  const detail = message ? `: ${message}` : "";
  return new StudioError(status, `Threads rejected the request (${status})${detail}`);
}

/** Calls a Threads endpoint with the access token; no token ever reaches an error. */
async function threadsRequest(url: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new StudioError(502, "Threads could not be reached. Try again later.");
  }
  if (!response.ok) throw failure(response.status, await response.json().catch(() => null));
  return response;
}

/** The bearer header every Threads call carries; the token is never part of a message. */
function authHeaders(token: string, contentType?: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    ...(contentType ? { "Content-Type": contentType } : {}),
  };
}

/** The `{ id }` every container and publish response carries. */
function idFrom(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const id = (body as Record<string, unknown>).id;
  return typeof id === "string" && id ? id : null;
}

/** Creates one media container and returns its id. */
async function createContainer(
  userId: string,
  params: Record<string, string>,
  token: string,
): Promise<string> {
  const response = await threadsRequest(`${BASE}/${encodeURIComponent(userId)}/threads`, {
    method: "POST",
    headers: authHeaders(token, "application/x-www-form-urlencoded"),
    body: new URLSearchParams(params),
  });
  const id = idFrom(await response.json().catch(() => null));
  if (!id) throw new StudioError(502, "Threads did not return a media container. Try again.");
  return id;
}

const MAX_STATUS_CHECKS = 15;
const STATUS_DELAY_MS = 2_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A video container is transcoded asynchronously and Threads rejects a
 * publish that beats it. Polls the documented status field and gives up with
 * a retryable error rather than hanging the worker.
 */
async function waitForContainer(id: string, token: string): Promise<void> {
  for (let check = 0; check < MAX_STATUS_CHECKS; check++) {
    const response = await threadsRequest(
      `${BASE}/${encodeURIComponent(id)}?fields=status,error_message`,
      { headers: authHeaders(token) },
    );
    const body: unknown = await response.json().catch(() => null);
    const record = body && typeof body === "object" ? body as Record<string, unknown> : {};
    const status = typeof record.status === "string" ? record.status : "";
    if (status === "FINISHED") return;
    if (status === "ERROR" || status === "EXPIRED") {
      const detail = typeof record.error_message === "string"
        ? `: ${record.error_message.slice(0, 200)}`
        : "";
      throw new StudioError(502, `Threads could not process the video${detail}`);
    }
    if (check < MAX_STATUS_CHECKS - 1) await sleep(STATUS_DELAY_MS);
  }
  throw new StudioError(502, "Threads is still processing the video. Try again in a moment.");
}

export const threadsAdapter: PublishAdapter = {
  provider: "direct",

  supports(platform, kind) {
    return platform === "threads" && PLATFORM_LIMITS.threads.kinds.includes(kind);
  },

  async publish(input: PublishInput): Promise<PublishResult> {
    if (!threadsAdapter.supports(input.platform, input.kind)) {
      throw new StudioError(400, `Threads cannot publish a ${input.kind}.`);
    }
    const userId = input.account.externalId;
    if (!userId) throw new StudioError(409, RECONNECT);
    const token = await ensureFreshToken(await directAccountFor(input.account, input.platform));

    const params = threadsContainerParams(input);
    let creationId: string;
    if (params.media_type === "CAROUSEL") {
      if (params.children.length < 2) {
        throw new StudioError(400, "A Threads carousel needs at least two items.");
      }
      const childIds: string[] = [];
      for (const media of params.children) {
        const childId = await createContainer(userId, carouselItemParams(media), token);
        // A video child must finish processing before the carousel container is created.
        if (media.type.startsWith("video/")) await waitForContainer(childId, token);
        childIds.push(childId);
      }
      creationId = await createContainer(
        userId,
        { media_type: "CAROUSEL", text: params.text, children: childIds.join(",") },
        token,
      );
    } else {
      creationId = await createContainer(userId, { ...params }, token);
      if (params.media_type === "VIDEO") await waitForContainer(creationId, token);
    }

    // The second step publishes the finished container.
    const published = await threadsRequest(
      `${BASE}/${encodeURIComponent(userId)}/threads_publish`,
      {
        method: "POST",
        headers: authHeaders(token, "application/x-www-form-urlencoded"),
        body: new URLSearchParams({ creation_id: creationId }),
      },
    );
    const id = idFrom(await published.json().catch(() => null));
    if (!id) throw new StudioError(502, "Threads did not return the published post. Try again.");
    return { providerPostId: id, publishedAt: new Date().toISOString() };
  },
};

/** Threads insight names, one field per studio metric. Quotes are not folded into shares. */
const INSIGHT_METRICS: Record<string, keyof MetricSnapshot> = {
  views: "impressions",
  likes: "likes",
  replies: "comments",
  reposts: "shares",
  saved: "saves",
};

const REQUESTED_METRICS = Object.keys(INSIGHT_METRICS).filter((name) => name !== "saved");

/**
 * Reads Graph insight entries `{ data: [{ name, values: [{ value }] }] }`;
 * a missing or non-numeric value stays unknown, never zero.
 */
function insightMetrics(body: unknown): MetricSnapshot {
  const metrics: MetricSnapshot = {};
  if (!body || typeof body !== "object") return metrics;
  const data = (body as Record<string, unknown>).data;
  if (!Array.isArray(data)) return metrics;
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const key = typeof entry.name === "string" ? INSIGHT_METRICS[entry.name] : undefined;
    if (!key) continue;
    const first = Array.isArray(entry.values) ? entry.values[0] : undefined;
    const raw = first && typeof first === "object" ? (first as Record<string, unknown>).value : undefined;
    const value = typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
    if (Number.isFinite(value)) metrics[key] = value;
  }
  return metrics;
}

/** Resolves one direct account from its platform-side id and returns a fresh token. */
async function tokenForExternalId(externalId: string | null): Promise<string> {
  if (!externalId) throw new StudioError(409, RECONNECT);
  // Direct accounts store the platform id as both external and connected id.
  const account = await directAccountFor(
    { provider: "direct", connectedAccountId: externalId, externalId },
    "threads",
  );
  return ensureFreshToken(account);
}

/** The fields a replies read needs to build an inbox record. */
const REPLY_FIELDS = "id,text,timestamp,username,permalink,replied_to,owner";

/** Flattens one reply entry into an inbox record; entries without an id or time are skipped. */
function replyRecord(value: unknown, postId: string): InboxRecord | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Record<string, unknown>;
  const externalId = typeof entry.id === "string" ? entry.id : "";
  const receivedAt = typeof entry.timestamp === "string" ? entry.timestamp : "";
  if (!externalId || !receivedAt) return null;
  const owner = entry.owner && typeof entry.owner === "object"
    ? entry.owner as Record<string, unknown>
    : {};
  const repliedTo = entry.replied_to && typeof entry.replied_to === "object"
    ? entry.replied_to as Record<string, unknown>
    : {};
  const username = typeof entry.username === "string" && entry.username
    ? entry.username
    : typeof owner.username === "string" ? owner.username : "";
  return {
    externalId,
    kind: "comment",
    authorName: username || "Threads user",
    authorAvatar: typeof owner.profile_pic === "string" ? owner.profile_pic : null,
    body: typeof entry.text === "string" ? entry.text : "",
    permalink: typeof entry.permalink === "string" ? entry.permalink : null,
    // The post a reply hangs under; the post being read when Threads omits it.
    parentExternalId: typeof repliedTo.id === "string" ? repliedTo.id : postId,
    receivedAt,
  };
}

/**
 * Threads engagement. The configured Meta app requests threads_manage_insights
 * and threads_read_replies, which cover the insight read and the replies edge;
 * there is no Threads app in this deployment to verify them against.
 */
export const threadsEngagement: EngagementAdapter = {
  async analytics(result: PublishResult): Promise<MetricSnapshot> {
    const target = await directTargetFor(result.providerPostId, "threads");
    const token = await ensureFreshToken(await directAccountFor(target.account, target.platform));
    const response = await threadsRequest(
      `${BASE}/${encodeURIComponent(result.providerPostId)}/insights?metric=${REQUESTED_METRICS.join(",")}`,
      { headers: authHeaders(token) },
    );
    const metrics = insightMetrics(await response.json().catch(() => null));
    if (Object.keys(metrics).length === 0) {
      throw new StudioError(502, "Threads returned no usable post metrics. Try again later.");
    }
    return metrics;
  },

  inboxKinds: () => ["comment"],

  async listInbox({ since, account, posts }): Promise<InboxRecord[]> {
    const token = await tokenForExternalId(account.externalId);
    const records: InboxRecord[] = [];
    for (const post of posts) {
      const response = await threadsRequest(
        `${BASE}/${encodeURIComponent(post.providerPostId)}/replies?fields=${REPLY_FIELDS}`,
        { headers: authHeaders(token) },
      );
      const body: unknown = await response.json().catch(() => null);
      const data = body && typeof body === "object"
        ? (body as Record<string, unknown>).data
        : undefined;
      if (!Array.isArray(data)) continue;
      for (const entry of data) {
        const record = replyRecord(entry, post.providerPostId);
        if (record) records.push(record);
      }
    }
    return records.filter((record) => record.receivedAt >= since);
  },

  async reply(item: InboxRecord, body: string): Promise<void> {
    // The parent post both owns the account and is the media the reply hangs under.
    const postId = item.parentExternalId;
    if (!postId) throw new StudioError(400, "This reply is not linked to a Threads post.");
    const target = await directTargetFor(postId, "threads");
    const token = await ensureFreshToken(await directAccountFor(target.account, target.platform));
    await threadsRequest(`${BASE}/${encodeURIComponent(postId)}/replies`, {
      method: "POST",
      headers: authHeaders(token, "application/x-www-form-urlencoded"),
      body: new URLSearchParams({ media_type: "TEXT", text: body, reply_to_id: postId }),
    });
  },
};
