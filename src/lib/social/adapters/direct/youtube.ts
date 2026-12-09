import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { socialAccounts, socialPostTargets } from "@/lib/db/schema";
import { PLATFORM_LIMITS } from "../../platforms";
import { StudioError } from "../../posts";
import type {
  EngagementAdapter,
  MetricSnapshot,
  PublishAdapter,
  PublishInput,
  PublishMedia,
  PublishResult,
} from "../types";
import { ensureFreshToken, type DirectAccount } from "./base";

const UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
const VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";
const WATCH_URL = "https://www.youtube.com/watch?v=";
/** Uploads move video bytes, so they get a longer leash than a JSON call. */
const TIMEOUT_MS = 120_000;
const RECONNECT = "Reconnect this account to keep publishing.";

/** The first video in the post; YouTube publishes video only. */
function videoMedia(input: PublishInput): PublishMedia {
  const media = input.media.find((item) => item.type.startsWith("video/"));
  if (!media) throw new StudioError(400, "YouTube needs a video.");
  return media;
}

/** The explicit title, else the start of the body, never over the platform limit. */
function videoTitle(input: PublishInput): string {
  return (input.title?.trim() || input.text).slice(0, PLATFORM_LIMITS.youtube.title);
}

function videoTags(input: PublishInput): string[] | undefined {
  const value = input.options.tags;
  if (!Array.isArray(value)) return undefined;
  const tags = value.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0);
  return tags.length > 0 ? tags : undefined;
}

function privacyStatus(input: PublishInput): string {
  const value = input.options.privacy;
  return typeof value === "string" && value.trim() ? value.trim() : "private";
}

/** The snippet/status payload of a resumable upload. */
export function youtubeVideoMetadata(input: PublishInput): {
  snippet: { title: string; description: string; tags?: string[] };
  status: { privacyStatus: string; selfDeclaredMadeForKids: false };
} {
  videoMedia(input);
  const tags = videoTags(input);
  return {
    snippet: {
      title: videoTitle(input),
      description: input.text,
      ...(tags ? { tags } : {}),
    },
    status: { privacyStatus: privacyStatus(input), selfDeclaredMadeForKids: false },
  };
}

/** Google's error body: `{ error: { message, errors: [{ reason }] } }`. */
function googleError(body: unknown): { message: string | null; reason: string | null } {
  if (!body || typeof body !== "object") return { message: null, reason: null };
  const error = (body as Record<string, unknown>).error;
  if (!error || typeof error !== "object") return { message: null, reason: null };
  const record = error as Record<string, unknown>;
  const message = typeof record.message === "string" && record.message.trim()
    ? record.message.trim().slice(0, 300)
    : null;
  const first = Array.isArray(record.errors) ? record.errors[0] : undefined;
  const reason = first && typeof first === "object" && typeof (first as Record<string, unknown>).reason === "string"
    ? (first as Record<string, unknown>).reason as string
    : null;
  return { message, reason };
}

/** Maps a provider status to a StudioError the worker can classify and the owner can act on. */
function failure(status: number, body: unknown): StudioError {
  const { message, reason } = googleError(body);
  if (status === 403 && reason === "quotaExceeded") {
    return new StudioError(429, "YouTube's API quota is used up. Try again later.");
  }
  if (status === 401 || status === 403) {
    return new StudioError(status, `YouTube refused this account's access. ${RECONNECT}`);
  }
  if (status === 429) return new StudioError(429, "YouTube is rate-limiting this account. Try again later.");
  if (status === 308) return new StudioError(502, "The video upload did not finish. Try again.");
  if (status >= 500) return new StudioError(status, "YouTube is temporarily unavailable. Try again later.");
  const detail = message ? `: ${message}` : "";
  return new StudioError(status, `YouTube rejected the request (${status})${detail}`);
}

/** Calls a YouTube endpoint with the access token; no token ever reaches an error. */
async function youtubeRequest(url: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new StudioError(502, "YouTube could not be reached. Try again later.");
  }
  if (!response.ok) throw failure(response.status, await response.json().catch(() => null));
  return response;
}

/** Downloads the short-lived signed media URL the worker built; it is not a YouTube endpoint. */
async function mediaBytes(media: PublishMedia): Promise<ArrayBuffer> {
  let response: Response;
  try {
    response = await fetch(media.url, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new StudioError(502, "The video file could not be downloaded. Try again.");
  }
  if (!response.ok) {
    throw new StudioError(502, "The video file could not be downloaded. Re-upload it and try again.");
  }
  return response.arrayBuffer();
}

type AccountRow = typeof socialAccounts.$inferSelect;

function toDirectAccount(row: AccountRow): DirectAccount {
  return {
    id: row.id,
    platform: row.platform,
    externalId: row.external_id,
    accessTokenCiphertext: row.access_token_ciphertext,
    refreshTokenCiphertext: row.refresh_token_ciphertext,
    tokenExpiresAt: row.token_expires_at,
    metadata: row.metadata,
  };
}

/** The direct account a publish target points at, keyed by its connected-account id. */
async function publishAccount(input: PublishInput): Promise<DirectAccount> {
  const [row] = await getDb().select().from(socialAccounts)
    .where(and(
      eq(socialAccounts.provider, "direct"),
      eq(socialAccounts.platform, input.platform),
      eq(socialAccounts.connected_account_id, input.account.connectedAccountId),
    ))
    .limit(1);
  if (!row) throw new StudioError(409, RECONNECT);
  return toDirectAccount(row);
}

/** The direct account that published a video, resolved from its target row. */
async function videoAccount(videoId: string): Promise<DirectAccount> {
  const db = getDb();
  const [target] = await db.select({ accountId: socialPostTargets.account_id })
    .from(socialPostTargets)
    .where(eq(socialPostTargets.provider_post_id, videoId))
    .limit(1);
  if (!target?.accountId) throw new StudioError(404, "That YouTube video is not linked to a connected account.");
  const [row] = await db.select().from(socialAccounts)
    .where(eq(socialAccounts.id, target.accountId))
    .limit(1);
  if (!row) throw new StudioError(409, RECONNECT);
  return toDirectAccount(row);
}

export const youtubeAdapter: PublishAdapter = {
  provider: "direct",

  supports(platform, kind) {
    return platform === "youtube" && PLATFORM_LIMITS.youtube.kinds.includes(kind);
  },

  async publish(input: PublishInput): Promise<PublishResult> {
    if (!youtubeAdapter.supports(input.platform, input.kind)) {
      throw new StudioError(400, `YouTube cannot publish a ${input.kind}.`);
    }
    const media = videoMedia(input);
    const token = await ensureFreshToken(await publishAccount(input));

    // Resumable upload: start a session, then send the bytes to its URL.
    // https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol
    const session = await youtubeRequest(UPLOAD_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": media.type,
      },
      body: JSON.stringify(youtubeVideoMetadata(input)),
    });
    const uploadUrl = session.headers.get("location");
    if (!uploadUrl) throw new StudioError(502, "YouTube did not return an upload URL. Try again.");

    const bytes = await mediaBytes(media);
    const uploaded = await youtubeRequest(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": media.type },
      body: bytes,
    });
    const body: unknown = await uploaded.json().catch(() => null);
    const id = body && typeof body === "object" && typeof (body as Record<string, unknown>).id === "string"
      ? (body as Record<string, unknown>).id as string
      : null;
    if (!id) throw new StudioError(502, "YouTube did not return the uploaded video. Try again.");
    return { providerPostId: id, url: `${WATCH_URL}${id}`, publishedAt: new Date().toISOString() };
  },
};

/** YouTube statistics arrive as numeric strings per video. */
const STATISTIC_KEYS: Record<string, keyof MetricSnapshot> = {
  viewCount: "impressions",
  likeCount: "likes",
  commentCount: "comments",
};

function statistics(body: unknown): MetricSnapshot {
  const metrics: MetricSnapshot = {};
  if (!body || typeof body !== "object") return metrics;
  const items = (body as Record<string, unknown>).items;
  const first = Array.isArray(items) ? items[0] : undefined;
  const stats = first && typeof first === "object"
    ? (first as Record<string, unknown>).statistics
    : undefined;
  if (!stats || typeof stats !== "object") return metrics;
  for (const [name, key] of Object.entries(STATISTIC_KEYS)) {
    const value = Number((stats as Record<string, unknown>)[name]);
    if (Number.isFinite(value)) metrics[key] = value;
  }
  return metrics;
}

export const youtubeEngagement: EngagementAdapter = {
  async analytics(result: PublishResult): Promise<MetricSnapshot> {
    const token = await ensureFreshToken(await videoAccount(result.providerPostId));
    const response = await youtubeRequest(
      `${VIDEOS_URL}?part=statistics&id=${encodeURIComponent(result.providerPostId)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    return statistics(await response.json().catch(() => null));
  },

  inboxKinds: () => [],

  async listInbox() {
    return [];
  },
};
