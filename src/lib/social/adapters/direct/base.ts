import "server-only";
import { eq } from "drizzle-orm";
import { decrypt, encrypt } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { socialAccounts } from "@/lib/db/schema";
import { DIRECT_PROVIDERS } from "../../oauth/config";
import { refreshAccessToken, type TokenSet } from "../../oauth/tokens";
import { StudioError } from "../../posts";
import type { Platform } from "../../types";

/** The stored token material an adapter needs from one direct account. */
export interface DirectAccount {
  id: string;
  platform: Platform;
  externalId: string | null;
  accessTokenCiphertext: string | null;
  refreshTokenCiphertext: string | null;
  tokenExpiresAt: string | null;
  metadata: Record<string, unknown>;
}

/** The token set written back after a refresh; values stay encrypted at rest. */
export interface RefreshedToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
}

export interface EnsureFreshTokenDeps {
  /** Refreshes with a plaintext refresh token. Defaults to the platform's OAuth app. */
  refresh?: (refreshToken: string) => Promise<TokenSet>;
  /** Persists the refreshed token set. Defaults to the social account row. */
  save?: (accountId: string, token: RefreshedToken) => Promise<void>;
  now?: () => Date;
}

/** Refresh this long before the provider expiry so a call never starts with a dead token. */
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;
const RECONNECT = "Reconnect this account to keep publishing.";

/** Encrypts and stores a refreshed token set; the plaintext never leaves the caller. */
async function saveRefreshedToken(accountId: string, token: RefreshedToken): Promise<void> {
  await getDb().update(socialAccounts).set({
    access_token_ciphertext: encrypt(token.accessToken),
    ...(token.refreshToken ? { refresh_token_ciphertext: encrypt(token.refreshToken) } : {}),
    token_expires_at: token.expiresAt ?? null,
    updated_at: new Date().toISOString(),
  }).where(eq(socialAccounts.id, accountId));
}

function expiryTime(tokenExpiresAt: string | null): number | null {
  if (!tokenExpiresAt) return null;
  const time = Date.parse(tokenExpiresAt);
  return Number.isFinite(time) ? time : null;
}

/**
 * Returns a usable plaintext access token for one direct account, refreshing
 * first when it expires within five minutes, or when its expiry is unknown but
 * a refresh token exists. Only the adapter making the provider call sees it.
 */
export async function ensureFreshToken(
  account: DirectAccount,
  deps: EnsureFreshTokenDeps = {},
): Promise<string> {
  const now = deps.now?.() ?? new Date();
  const accessToken = account.accessTokenCiphertext ? decrypt(account.accessTokenCiphertext) : null;
  const expiresAt = expiryTime(account.tokenExpiresAt);
  const expiring = expiresAt === null
    ? account.refreshTokenCiphertext !== null
    : expiresAt - now.getTime() <= EXPIRY_MARGIN_MS;

  if (!expiring) {
    if (!accessToken) throw new StudioError(409, RECONNECT);
    return accessToken;
  }
  if (!account.refreshTokenCiphertext) throw new StudioError(409, RECONNECT);

  const refreshToken = decrypt(account.refreshTokenCiphertext);
  const refresh = deps.refresh
    ?? ((token: string) => refreshAccessToken(DIRECT_PROVIDERS[account.platform], token));
  const refreshed = await refresh(refreshToken);
  const expiresAtIso = refreshed.expires_in
    ? new Date(now.getTime() + refreshed.expires_in * 1000).toISOString()
    : undefined;
  const save = deps.save ?? saveRefreshedToken;
  await save(account.id, {
    accessToken: refreshed.access_token,
    ...(refreshed.refresh_token ? { refreshToken: refreshed.refresh_token } : {}),
    expiresAt: expiresAtIso,
  });
  return refreshed.access_token;
}
