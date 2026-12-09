import type { SecretKey } from "../../secrets-meta";
import type { Platform } from "../types";

/**
 * Everything the direct OAuth flow needs to know about a network. Only the
 * *names* of the secret keys live here; the values are read server-side.
 */
export type DirectProviderConfig = {
  authUrl: string;
  tokenUrl: string;
  scopes: string[];
  /** How the provider wants the scope list joined; most use a space. */
  scopeSeparator?: " " | ",";
  clientIdKey: SecretKey;
  clientSecretKey: SecretKey;
  pkce: boolean;
};

const META_AUTH_URL = "https://www.facebook.com/v21.0/dialog/oauth";
const META_TOKEN_URL = "https://graph.facebook.com/v21.0/oauth/access_token";

/**
 * Per-network OAuth apps. Scopes are the minimum each adapter needs to
 * publish and read back its own content; a network without an approved app
 * simply cannot be connected directly.
 */
export const DIRECT_PROVIDERS: Record<Platform, DirectProviderConfig> = {
  youtube: {
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
    ],
    clientIdKey: "google_client_id",
    clientSecretKey: "google_client_secret",
    pkce: false,
  },
  facebook: {
    authUrl: META_AUTH_URL,
    tokenUrl: META_TOKEN_URL,
    scopes: ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "read_insights"],
    scopeSeparator: ",",
    clientIdKey: "meta_app_id",
    clientSecretKey: "meta_app_secret",
    pkce: false,
  },
  instagram: {
    authUrl: META_AUTH_URL,
    tokenUrl: META_TOKEN_URL,
    scopes: ["instagram_basic", "instagram_content_publish", "instagram_manage_insights", "pages_show_list", "pages_read_engagement"],
    scopeSeparator: ",",
    clientIdKey: "meta_app_id",
    clientSecretKey: "meta_app_secret",
    pkce: false,
  },
  threads: {
    authUrl: META_AUTH_URL,
    tokenUrl: META_TOKEN_URL,
    scopes: ["threads_basic", "threads_content_publish", "threads_manage_insights", "threads_read_replies"],
    scopeSeparator: ",",
    clientIdKey: "meta_app_id",
    clientSecretKey: "meta_app_secret",
    pkce: false,
  },
  linkedin: {
    authUrl: "https://www.linkedin.com/oauth/v2/authorization",
    tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
    scopes: ["openid", "profile", "w_member_social"],
    clientIdKey: "linkedin_client_id",
    clientSecretKey: "linkedin_client_secret",
    pkce: false,
  },
  x: {
    authUrl: "https://twitter.com/i/oauth2/authorize",
    tokenUrl: "https://api.twitter.com/2/oauth2/token",
    scopes: ["tweet.read", "tweet.write", "users.read", "media.write", "offline.access"],
    clientIdKey: "x_client_id",
    clientSecretKey: "x_client_secret",
    pkce: true,
  },
  tiktok: {
    authUrl: "https://www.tiktok.com/v2/auth/authorize/",
    tokenUrl: "https://open.tiktokapis.com/v2/oauth/token/",
    scopes: ["user.info.basic", "video.publish", "video.upload", "video.list"],
    scopeSeparator: ",",
    clientIdKey: "tiktok_client_key",
    clientSecretKey: "tiktok_client_secret",
    pkce: false,
  },
};

/** TikTok calls the client identifier `client_key`; everyone else says `client_id`. */
export function clientIdParam(config: DirectProviderConfig): "client_id" | "client_key" {
  return config.clientIdKey === "tiktok_client_key" ? "client_key" : "client_id";
}

/**
 * Builds the provider consent URL. `clientId` is optional so the pure
 * parameters can be tested and rendered without the secret; the connect
 * route passes `getSecret(config.clientIdKey)`.
 */
export function buildAuthorizeUrl(
  config: DirectProviderConfig,
  input: { state: string; redirectUri: string; codeChallenge?: string; clientId?: string },
): string {
  const url = new URL(config.authUrl);
  const params = url.searchParams;
  params.set("response_type", "code");
  params.set("redirect_uri", input.redirectUri);
  params.set("scope", config.scopes.join(config.scopeSeparator ?? " "));
  params.set("state", input.state);
  if (input.clientId) params.set(clientIdParam(config), input.clientId);
  if (input.codeChallenge) {
    params.set("code_challenge", input.codeChallenge);
    params.set("code_challenge_method", "S256");
  }
  return url.toString();
}
