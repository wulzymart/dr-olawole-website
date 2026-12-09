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

const API = "https://api.linkedin.com";
const POSTS_URL = `${API}/rest/posts`;
const IMAGES_URL = `${API}/rest/images?action=initializeUpload`;
const DOCUMENTS_URL = `${API}/rest/documents?action=initializeUpload`;
const ANALYTICS_URL = `${API}/rest/memberCreatorPostAnalytics`;
const SOCIAL_ACTIONS_URL = `${API}/rest/socialActions`;
const POST_URL = "https://www.linkedin.com/feed/update/";

/**
 * The versioned API requires a YYYYMM version header; LinkedIn retires
 * versions after roughly a year, so bump this when the app is renewed.
 * Unverified: this deployment has no LinkedIn developer app to call against,
 * so every endpoint below is the documented shape, not a live-tested one.
 */
const LINKEDIN_VERSION = "202610";
const RESTLI_VERSION = "2.0.0";
const RECONNECT = "Reconnect this account to keep publishing.";
const TIMEOUT_MS = 30_000;
/** Uploads move file bytes, so they get a longer leash than a JSON call. */
const UPLOAD_TIMEOUT_MS = 120_000;

/** The Posts API payload for one member post, with attached asset URNs when uploaded. */
export interface LinkedinPostPayload {
  author: string;
  commentary: string;
  visibility: "PUBLIC";
  distribution: { feedDistribution: "MAIN_FEED" };
  content?: { media: { id: string } } | { multiImage: { images: { id: string }[] } };
}

/**
 * The member author URN: LinkedIn hands back either the numeric member id or
 * an already-qualified URN, and the Posts API wants `urn:li:person:<id>`.
 */
function memberUrn(externalId: string | null): string {
  const id = externalId?.trim();
  if (!id) throw new StudioError(409, RECONNECT);
  return id.startsWith("urn:li:") ? id : `urn:li:person:${id}`;
}

/**
 * The post payload. Asset URNs are optional because an image or document only
 * has one after its upload finishes; text-only posts never pass any.
 */
export function linkedinPostPayload(input: PublishInput, mediaUrns: string[] = []): LinkedinPostPayload {
  const payload: LinkedinPostPayload = {
    author: memberUrn(input.account.externalId),
    commentary: input.text,
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED" },
  };
  if (mediaUrns.length === 1) payload.content = { media: { id: mediaUrns[0] } };
  if (mediaUrns.length > 1) payload.content = { multiImage: { images: mediaUrns.map((id) => ({ id })) } };
  return payload;
}

/** The REST headers every versioned LinkedIn call carries. */
function restHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "LinkedIn-Version": LINKEDIN_VERSION,
    "X-Restli-Protocol-Version": RESTLI_VERSION,
  };
}

/** LinkedIn's error body is `{ status, code, message }`; keep only the message. */
function linkedinError(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const message = (body as Record<string, unknown>).message;
  return typeof message === "string" && message.trim() ? message.trim().slice(0, 300) : null;
}

/** Maps a provider status to a StudioError the worker can classify and the owner can act on. */
function failure(status: number, body: unknown): StudioError {
  const message = linkedinError(body);
  if (status === 401 || status === 403) {
    return new StudioError(status, "LinkedIn refused this account's access. Reconnect this account to keep publishing.");
  }
  if (status === 429) return new StudioError(429, "LinkedIn is rate-limiting this account. Try again later.");
  if (status >= 500) return new StudioError(status, "LinkedIn is temporarily unavailable. Try again later.");
  const detail = message ? `: ${message}` : "";
  return new StudioError(status, `LinkedIn rejected the request (${status})${detail}`);
}

/** Calls a LinkedIn endpoint with the access token; no token ever reaches an error. */
async function linkedinRequest(url: string, init: RequestInit = {}, timeout = TIMEOUT_MS): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(timeout) });
  } catch {
    throw new StudioError(502, "LinkedIn could not be reached. Try again later.");
  }
  if (!response.ok) throw failure(response.status, await response.json().catch(() => null));
  return response;
}

/** Downloads the short-lived signed media URL the worker built; it is not a LinkedIn endpoint. */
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

/**
 * Initializes a LinkedIn asset upload, pushes the bytes and returns the asset
 * URN the post references. Images and PDF documents use separate endpoints.
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api
 */
async function uploadAsset(media: PublishMedia, owner: string, token: string): Promise<string> {
  const isImage = media.type.startsWith("image/");
  const isDocument = media.type === "application/pdf";
  if (!isImage && !isDocument) {
    throw new StudioError(400, "LinkedIn needs an image or a PDF document.");
  }
  // Read the bytes first so an unreachable file fails before an upload is created.
  const bytes = await mediaBytes(media);
  const response = await linkedinRequest(isImage ? IMAGES_URL : DOCUMENTS_URL, {
    method: "POST",
    headers: { ...restHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({ initializeUploadRequest: { owner } }),
  });
  const body: unknown = await response.json().catch(() => null);
  const value = body && typeof body === "object" ? (body as Record<string, unknown>).value : undefined;
  const uploadUrl = value && typeof value === "object" ? (value as Record<string, unknown>).uploadUrl : undefined;
  const urn = value && typeof value === "object"
    ? (value as Record<string, unknown>)[isImage ? "image" : "document"]
    : undefined;
  if (typeof uploadUrl !== "string" || typeof urn !== "string") {
    throw new StudioError(502, "LinkedIn did not return an upload URL. Try again.");
  }

  await linkedinRequest(uploadUrl, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": media.type },
    body: bytes,
  }, UPLOAD_TIMEOUT_MS);
  return urn;
}

export const linkedinAdapter: PublishAdapter = {
  provider: "direct",

  supports(platform, kind) {
    return platform === "linkedin" && PLATFORM_LIMITS.linkedin.kinds.includes(kind);
  },

  async publish(input: PublishInput): Promise<PublishResult> {
    if (!linkedinAdapter.supports(input.platform, input.kind)) {
      throw new StudioError(400, `LinkedIn cannot publish a ${input.kind}.`);
    }
    const account = await directAccountFor(input.account, input.platform);
    const token = await ensureFreshToken(account);
    const author = memberUrn(input.account.externalId);

    if (input.media.length > 1 && input.media.some((media) => !media.type.startsWith("image/"))) {
      throw new StudioError(400, "LinkedIn can attach one document per post.");
    }
    const mediaUrns: string[] = [];
    for (const media of input.media) mediaUrns.push(await uploadAsset(media, author, token));

    const response = await linkedinRequest(POSTS_URL, {
      method: "POST",
      headers: { ...restHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify(linkedinPostPayload(input, mediaUrns)),
    });
    const id = response.headers.get("x-restli-id");
    if (!id) throw new StudioError(502, "LinkedIn did not return the published post. Try again.");
    return { providerPostId: id, url: `${POST_URL}${id}/`, publishedAt: new Date().toISOString() };
  },
};

/** One metric per request: the member analytics API does not batch query types. */
const ANALYTICS_METRICS: { queryType: string; metric: keyof MetricSnapshot }[] = [
  { queryType: "IMPRESSION", metric: "impressions" },
  { queryType: "MEMBERS_REACHED", metric: "reach" },
  { queryType: "REACTION", metric: "likes" },
  { queryType: "COMMENT", metric: "comments" },
];

/**
 * The entity finder wraps the post URN by its type: `(share:urn%3A...)` for a
 * share and `(ugc:urn%3A...)` for a ugcPost.
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics
 */
function analyticsEntity(urn: string): string {
  const type = /^urn:li:([^:]+):/.exec(urn)?.[1];
  const wrapper = type === "ugcPost" ? "ugc" : type === "share" ? "share" : null;
  const encoded = encodeURIComponent(urn);
  return wrapper ? `(${wrapper}:${encoded})` : encoded;
}

/**
 * Reads one metric from the documented response
 * `{ elements: [{ count, metricType, targetEntity }], paging }`. The element
 * matching the requested metric wins; a null or non-numeric count is unknown,
 * never zero.
 */
function metricCount(body: unknown, metricType: string): number | undefined {
  if (!body || typeof body !== "object") return undefined;
  const elements = (body as Record<string, unknown>).elements;
  if (!Array.isArray(elements)) return undefined;
  const element = elements.find((item) => item && typeof item === "object"
    && (item as Record<string, unknown>).metricType === metricType)
    ?? elements[0];
  if (!element || typeof element !== "object") return undefined;
  const raw = (element as Record<string, unknown>).count;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw === "string" && raw.trim() !== "") {
    const count = Number(raw);
    return Number.isFinite(count) ? count : undefined;
  }
  return undefined;
}

/** The comment thread URL for one post URN. */
function commentsUrl(postUrn: string): string {
  return `${SOCIAL_ACTIONS_URL}/${encodeURIComponent(postUrn)}/comments`;
}

/** LinkedIn's comment resource, flattened to the inbox record. */
function commentRecord(value: unknown, postUrn: string): InboxRecord {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const message = record.message && typeof record.message === "object"
    ? record.message as Record<string, unknown>
    : {};
  const created = record.created && typeof record.created === "object"
    ? record.created as Record<string, unknown>
    : {};
  const time = Number(created.time);
  const externalId = typeof record.$URN === "string"
    ? record.$URN
    : typeof record.id === "string" ? record.id : "";
  return {
    externalId,
    kind: "comment",
    authorName: actorName(record.actor),
    body: typeof message.text === "string" ? message.text : "",
    permalink: `${POST_URL}${postUrn}/`,
    parentExternalId: typeof record.object === "string" ? record.object : postUrn,
    receivedAt: Number.isFinite(time) ? new Date(time).toISOString() : "",
  };
}

/** The commenter's display name when the API returns one; the actor is usually only a URN. */
function actorName(actor: unknown): string {
  if (actor && typeof actor === "object") {
    const name = (actor as Record<string, unknown>).name;
    if (typeof name === "string" && name.trim()) return name.trim();
    if (name && typeof name === "object") {
      const text = (name as Record<string, unknown>).text;
      if (typeof text === "string" && text.trim()) return text.trim();
    }
  }
  return "LinkedIn member";
}

/** Resolves one direct account from its platform-side id and returns a fresh token. */
async function tokenForExternalId(externalId: string | null): Promise<string> {
  if (!externalId) throw new StudioError(409, RECONNECT);
  // Direct accounts store the platform id as both external and connected id.
  const account = await directAccountFor(
    { provider: "direct", connectedAccountId: externalId, externalId },
    "linkedin",
  );
  return ensureFreshToken(account);
}

/**
 * LinkedIn engagement needs permissions the configured OAuth app does not
 * request yet: `r_member_postAnalytics` for post analytics and
 * `r_member_social` for reading and replying to comments. `registry.ts` does
 * not register this adapter until that product access exists, so every call
 * cannot 403.
 */
export const linkedinEngagement: EngagementAdapter = {
  async analytics(result: PublishResult): Promise<MetricSnapshot> {
    const target = await directTargetFor(result.providerPostId, "linkedin");
    const token = await ensureFreshToken(await directAccountFor(target.account, target.platform));
    const entity = analyticsEntity(result.providerPostId);
    const reads = ANALYTICS_METRICS.map(async ({ queryType, metric }) => {
      const response = await linkedinRequest(
        `${ANALYTICS_URL}?q=entity&entity=${entity}&queryType=${queryType}&aggregation=TOTAL`,
        { headers: restHeaders(token) },
      );
      return { metric, count: metricCount(await response.json().catch(() => null), queryType) };
    });

    // Each metric is its own request; keep what succeeded, but surface a
    // failure when nothing could be read (a dead token must not look like zero).
    const settled = await Promise.allSettled(reads);
    const metrics: MetricSnapshot = {};
    let firstError: unknown;
    for (const outcome of settled) {
      if (outcome.status === "fulfilled") {
        if (outcome.value.count !== undefined) metrics[outcome.value.metric] = outcome.value.count;
      } else {
        firstError ??= outcome.reason;
      }
    }
    if (Object.keys(metrics).length === 0) {
      if (firstError) throw firstError;
      throw new StudioError(502, "LinkedIn returned no usable post metrics. Try again later.");
    }
    return metrics;
  },

  inboxKinds: () => ["comment"],

  async listInbox({ since, account, posts }): Promise<InboxRecord[]> {
    const token = await tokenForExternalId(account.externalId);
    const records: InboxRecord[] = [];
    for (const post of posts) {
      const response = await linkedinRequest(commentsUrl(post.providerPostId), { headers: restHeaders(token) });
      const body: unknown = await response.json().catch(() => null);
      const elements = body && typeof body === "object"
        ? (body as Record<string, unknown>).elements
        : undefined;
      if (!Array.isArray(elements)) continue;
      for (const element of elements) records.push(commentRecord(element, post.providerPostId));
    }
    return records.filter((record) => record.receivedAt >= since);
  },

  async reply(item: InboxRecord, body: string): Promise<void> {
    const postUrn = item.parentExternalId;
    if (!postUrn) throw new StudioError(400, "This comment is not linked to a LinkedIn post.");
    const target = await directTargetFor(postUrn, "linkedin");
    const token = await ensureFreshToken(await directAccountFor(target.account, target.platform));
    await linkedinRequest(commentsUrl(postUrn), {
      method: "POST",
      headers: { ...restHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify({
        actor: memberUrn(target.account.externalId),
        object: postUrn,
        message: { text: body },
      }),
    });
  },
};
