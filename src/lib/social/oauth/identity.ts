import "server-only";
import type { Platform } from "../types";

/**
 * The identity of the account a direct connection belongs to. `externalId` is
 * the platform-side account id the publish adapters address, not our row id.
 */
export interface AccountIdentity {
  externalId: string;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
  /**
   * A network-issued credential to store instead of the exchanged token.
   * Meta hands out a Page token here, and only the Page token can publish to
   * a Page or its Instagram account.
   */
  accessToken?: string;
}

const TIMEOUT_MS = 15_000;
/** One generic message: a provider body could echo the token or its own details. */
const IDENTITY_ERROR = "Could not read the connected account from the network. Try again.";

function text(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number") return String(value);
  return null;
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function requiredId(value: unknown): string {
  const id = text(value);
  if (!id) throw new Error(IDENTITY_ERROR);
  return id;
}

/** The Page token is the credential that can actually publish; without it the connect fails. */
function requiredPageToken(page: Record<string, unknown>): string {
  const token = text(page.access_token);
  if (!token) throw new Error(IDENTITY_ERROR);
  return token;
}

/**
 * Calls one user-info endpoint with the access token in the header, never in
 * the URL, and discards the provider's error body.
 */
async function getJson(url: string, accessToken: string): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error(IDENTITY_ERROR);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !body || typeof body !== "object") throw new Error(IDENTITY_ERROR);
  return body as Record<string, unknown>;
}

async function xIdentity(accessToken: string): Promise<AccountIdentity> {
  const body = await getJson("https://api.x.com/2/users/me?user.fields=profile_image_url", accessToken);
  const data = object(body.data);
  const username = text(data.username);
  return {
    externalId: requiredId(data.id),
    displayName: text(data.name) ?? username ?? "X",
    username,
    avatarUrl: text(data.profile_image_url),
  };
}

async function youtubeIdentity(accessToken: string): Promise<AccountIdentity> {
  const body = await getJson("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", accessToken);
  const channel = object(list(body.items)[0]);
  const snippet = object(channel.snippet);
  return {
    externalId: requiredId(channel.id),
    displayName: text(snippet.title) ?? "YouTube",
    username: text(snippet.customUrl),
    avatarUrl: text(object(object(snippet.thumbnails).default).url),
  };
}

async function facebookIdentity(accessToken: string): Promise<AccountIdentity> {
  // The adapter publishes as a Page, so the Page id is the account id and the
  // Page token is the credential. The first Page is used; a deployment with
  // several picks one by reconnecting.
  const body = await getJson(
    "https://graph.facebook.com/v21.0/me/accounts?fields=id,name,username,picture{url},access_token",
    accessToken,
  );
  const page = object(list(body.data)[0]);
  const picture = object(page.picture);
  return {
    externalId: requiredId(page.id),
    displayName: text(page.name) ?? "Facebook",
    username: text(page.username),
    avatarUrl: text(object(picture.data).url) ?? text(picture.url),
    accessToken: requiredPageToken(page),
  };
}

async function instagramIdentity(accessToken: string): Promise<AccountIdentity> {
  const body = await getJson(
    "https://graph.facebook.com/v21.0/me/accounts?fields=id,name,instagram_business_account{id,username,profile_picture_url},access_token",
    accessToken,
  );
  const page = list(body.data).map(object).find((item) => text(object(item.instagram_business_account).id));
  const account = object(page?.instagram_business_account);
  const username = text(account.username);
  return {
    externalId: requiredId(account.id),
    displayName: username ?? "Instagram",
    username,
    avatarUrl: text(account.profile_picture_url),
    // The IG account is published through its owning Page, so it needs the Page token.
    accessToken: requiredPageToken(object(page)),
  };
}

async function threadsIdentity(accessToken: string): Promise<AccountIdentity> {
  const body = await getJson(
    "https://graph.threads.net/v1.0/me?fields=id,username,threads_profile_picture_url",
    accessToken,
  );
  const username = text(body.username);
  return {
    externalId: requiredId(body.id),
    displayName: username ?? "Threads",
    username,
    avatarUrl: text(body.threads_profile_picture_url),
  };
}

async function linkedinIdentity(accessToken: string): Promise<AccountIdentity> {
  const body = await getJson("https://api.linkedin.com/v2/userinfo", accessToken);
  const name = text(body.name)
    ?? [text(body.given_name), text(body.family_name)].filter(Boolean).join(" ").trim();
  return {
    externalId: requiredId(body.sub),
    displayName: name || "LinkedIn",
    username: null,
    avatarUrl: text(body.picture),
  };
}

async function tiktokIdentity(accessToken: string): Promise<AccountIdentity> {
  const body = await getJson(
    "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username,avatar_url",
    accessToken,
  );
  const user = object(object(body.data).user);
  const username = text(user.username);
  return {
    externalId: requiredId(user.open_id),
    displayName: text(user.display_name) ?? username ?? "TikTok",
    username,
    avatarUrl: text(user.avatar_url),
  };
}

/**
 * Resolves who a fresh access token belongs to, straight from the network's
 * own user-info endpoint. Throws a generic error when the network refuses or
 * the payload has no account id, so the caller never stores a half-account.
 */
export function fetchAccountIdentity(platform: Platform, accessToken: string): Promise<AccountIdentity> {
  switch (platform) {
    case "x": return xIdentity(accessToken);
    case "youtube": return youtubeIdentity(accessToken);
    case "facebook": return facebookIdentity(accessToken);
    case "instagram": return instagramIdentity(accessToken);
    case "threads": return threadsIdentity(accessToken);
    case "linkedin": return linkedinIdentity(accessToken);
    case "tiktok": return tiktokIdentity(accessToken);
  }
}
