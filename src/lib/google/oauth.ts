import "server-only";
import { createAdminClient } from "../supabase/admin";
import { randomToken, safeEqual } from "../crypto";
import { getSecret } from "../secrets";

/**
 * Google OAuth for the doctor's Calendar connection. The patient never sees
 * this flow: only an admin starts it from the dashboard, and only the
 * calendar events scope is requested — never mail or contacts.
 *
 * CSRF protection uses `google_oauth_states` rows that live for ten
 * minutes and are consumed by deleting them on use. The callback never
 * logs token material.
 */

export const GOOGLE_SCOPES = "openid email https://www.googleapis.com/auth/calendar.events";
const STATE_TTL_MS = 10 * 60 * 1000;
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";

function redirectUri() {
  return `${process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000"}/api/auth/google/callback`;
}

/** Creates a fresh 10-minute state and prunes any states that expired. */
export async function newOAuthState(adminUserId: string): Promise<string> {
  const db = createAdminClient();
  await db.from("google_oauth_states").delete().lt("expires_at", new Date().toISOString());
  const state = randomToken(24);
  const { error } = await db.from("google_oauth_states").insert({
    state,
    admin_user_id: adminUserId,
    expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString(),
  });
  if (error) throw new Error("Could not start the Google sign-in. Please try again.");
  return state;
}

export async function authorizeUrl(state: string): Promise<string> {
  const clientId = await getSecret("google_client_id");
  if (!clientId) throw new Error("Save your Google client ID and secret under Settings first.");
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: GOOGLE_SCOPES,
    state,
    access_type: "offline",
    prompt: "consent",
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

/** Consumes the state (delete-on-read), so a stolen code cannot replay. */
export async function consumeOAuthState(state: string, adminUserId: string): Promise<boolean> {
  const db = createAdminClient();
  const { data } = await db.from("google_oauth_states").select("state, admin_user_id, expires_at").eq("state", state).maybeSingle();
  if (!data) return false;
  await db.from("google_oauth_states").delete().eq("state", state);
  if (!safeEqual(String(data.admin_user_id), adminUserId)) return false;
  return new Date(String(data.expires_at)).getTime() > Date.now();
}

type TokenSet = { access_token: string; refresh_token?: string; expires_in?: number; id_token?: string };

/** Exchanges the callback code for tokens. Throws without logging secrets. */
export async function exchangeCodeForTokens(code: string): Promise<TokenSet> {
  const [clientId, clientSecret] = await Promise.all([getSecret("google_client_id"), getSecret("google_client_secret")]);
  if (!clientId || !clientSecret) throw new Error("Save your Google client ID and secret under Settings first.");
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri(),
      grant_type: "authorization_code",
    }).toString(),
  });
  if (!res.ok) {
    console.error("google token exchange failed", res.status);
    throw new Error("Google would not issue tokens. Please try connecting again.");
  }
  return (await res.json()) as TokenSet;
}

export async function refreshAccessToken(refreshToken: string): Promise<{ accessToken: string; expiresIn: number }> {
  const [clientId, clientSecret] = await Promise.all([getSecret("google_client_id"), getSecret("google_client_secret")]);
  if (!clientId || !clientSecret) throw new Error("Save your Google client ID and secret under Settings first.");
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
    }).toString(),
  });
  if (!res.ok) {
    console.error("google token refresh failed", res.status);
    throw new Error("Google refused the refresh token. Please reconnect Google in Settings.");
  }
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) throw new Error("Google refused the refresh token. Please reconnect Google in Settings.");
  return { accessToken: json.access_token, expiresIn: json.expires_in ?? 3600 };
}

export async function googleAccountEmail(accessToken: string): Promise<string | null> {
  const res = await fetch(GOOGLE_USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) {
    console.error("google userinfo failed", res.status);
    return null;
  }
  const json = (await res.json()) as { email?: string };
  return typeof json.email === "string" ? json.email : null;
}
