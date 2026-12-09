import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { decrypt, encrypt } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { socialAccounts, socialPostTargets } from "@/lib/db/schema";
import { DIRECT_PROVIDERS } from "../../oauth/config";
import { refreshAccessToken, type TokenSet } from "../../oauth/tokens";
import { StudioError } from "../../posts";
import type { Platform } from "../../types";
import type { PublishInput } from "../types";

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

function toDirectAccount(row: typeof socialAccounts.$inferSelect): DirectAccount {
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

/**
 * Loads the direct account a publish target points at, ready for
 * `ensureFreshToken`. `connectedAccountId` is the platform-side key
 * `upsertDirectAccount` stored, not the row id.
 */
export async function directAccountFor(
  account: PublishInput["account"],
  platform: Platform,
): Promise<DirectAccount> {
  const [row] = await getDb().select().from(socialAccounts)
    .where(and(
      eq(socialAccounts.provider, "direct"),
      eq(socialAccounts.platform, platform),
      eq(socialAccounts.connected_account_id, account.connectedAccountId),
    ))
    .limit(1);
  if (!row) throw new StudioError(409, RECONNECT);
  return toDirectAccount(row);
}

/** A published target resolved to the direct account that owns it. */
export interface DirectTarget {
  targetId: string;
  platform: Platform;
  providerPostId: string;
  publishedAt: string | null;
  /** The account fields `directAccountFor` needs. */
  account: PublishInput["account"];
}

/**
 * Loads one published target by its provider post id and platform, newest
 * first, joined to its direct account so the owner can be resolved.
 */
export async function directTargetFor(providerPostId: string, platform: Platform): Promise<DirectTarget> {
  const [row] = await getDb().select({
    id: socialPostTargets.id,
    platform: socialPostTargets.platform,
    providerPostId: socialPostTargets.provider_post_id,
    publishedAt: socialPostTargets.published_at,
    connectedAccountId: socialAccounts.connected_account_id,
    externalId: socialAccounts.external_id,
  })
    .from(socialPostTargets)
    .innerJoin(socialAccounts, eq(socialAccounts.id, socialPostTargets.account_id))
    .where(and(
      eq(socialPostTargets.provider_post_id, providerPostId),
      eq(socialPostTargets.platform, platform),
      eq(socialAccounts.provider, "direct"),
    ))
    .orderBy(desc(socialPostTargets.published_at))
    .limit(1);
  if (!row) {
    throw new StudioError(404, "That published post is not linked to a connected account.");
  }
  return {
    targetId: row.id,
    platform: row.platform,
    providerPostId: row.providerPostId ?? providerPostId,
    publishedAt: row.publishedAt,
    account: {
      provider: "direct",
      connectedAccountId: row.connectedAccountId,
      externalId: row.externalId,
    },
  };
}
