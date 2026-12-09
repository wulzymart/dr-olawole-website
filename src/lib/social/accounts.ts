import "server-only";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { encrypt } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { socialAccounts } from "@/lib/db/schema";
import { composioRequest } from "./adapters/composio/client";
import { ensureFreshToken, type DirectAccount } from "./adapters/direct/base";
import { StudioError } from "./posts";
import { PLATFORMS, type AccountStatus, type Platform } from "./types";

/** The form sent by the "Add account" control on the accounts page. */
export const connectToolkitSchema = z.object({ platform: z.enum(PLATFORMS) });

const STATUS_LABELS: Record<AccountStatus, string> = {
  connected: "Connected",
  expired: "Needs reconnecting",
  error: "Error",
  disabled: "Disabled",
};

/** The human label shown next to one connected account. */
export function accountStatusLabel(status: AccountStatus): string {
  return STATUS_LABELS[status];
}

/** Where Composio sends the browser back after the network's OAuth page. */
export function callbackUrl(baseUrl: string, platform: Platform): string {
  return `${baseUrl.replace(/\/+$/, "")}/dashboard/social/accounts?connected=${platform}`;
}

export interface AccountsSearchParams {
  connected?: string | string[];
  connectedAccount?: string | string[];
  connectError?: string | string[];
  /** `direct` marks a callback from the direct OAuth routes, whose account is already stored. */
  via?: string | string[];
}

/**
 * The OAuth callback is consumed exactly once. Only the raw `connected`
 * parameter triggers a Composio import; the display-only notice parameters
 * left in the clean URL never do, so a refresh after Disconnect cannot
 * re-import. A direct callback has already upserted its account in the route,
 * so it is never a reason to call Composio.
 */
export function shouldSyncAccounts(
  searchParams: AccountsSearchParams,
): searchParams is AccountsSearchParams & { connected: Platform } {
  if (searchParams.via === "direct") return false;
  const connected = searchParams.connected;
  return typeof connected === "string" && (PLATFORMS as readonly string[]).includes(connected);
}

/** Every connected account, grouped by platform in the page. */
export function listAccounts() {
  return getDb().select().from(socialAccounts)
    .orderBy(asc(socialAccounts.platform), asc(socialAccounts.created_at));
}

/** The longest platform account id the accounts page accepts. */
export const EXTERNAL_ID_MAX_LENGTH = 300;

export interface ComposioAccountInput {
  platform: Platform;
  connectedAccountId: string;
  externalId: string | null;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
}

/** Stores or refreshes one Composio connection. The unique key is (provider, connected_account_id). */
export async function upsertComposioAccount(account: ComposioAccountInput): Promise<void> {
  await getDb().insert(socialAccounts).values({
    platform: account.platform,
    provider: "composio",
    connected_account_id: account.connectedAccountId,
    external_id: account.externalId,
    display_name: account.displayName,
    username: account.username,
    avatar_url: account.avatarUrl,
    status: "connected",
  }).onConflictDoUpdate({
    target: [socialAccounts.provider, socialAccounts.connected_account_id],
    set: {
      platform: account.platform,
      external_id: account.externalId,
      display_name: account.displayName,
      username: account.username,
      avatar_url: account.avatarUrl,
      status: "connected",
      updated_at: new Date().toISOString(),
    },
  });
}

export interface DirectAccountInput {
  platform: Platform;
  externalId: string;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
}

/**
 * Stores or refreshes one direct (own OAuth app) connection. `externalId` is
 * both the platform account id and the connected-account key. Tokens are
 * encrypted before they reach the row; a refresh token is only overwritten
 * when the provider issued a new one.
 */
export async function upsertDirectAccount(account: DirectAccountInput): Promise<void> {
  const accessTokenCiphertext = encrypt(account.accessToken);
  const refreshTokenCiphertext = account.refreshToken ? encrypt(account.refreshToken) : null;
  await getDb().insert(socialAccounts).values({
    platform: account.platform,
    provider: "direct",
    connected_account_id: account.externalId,
    external_id: account.externalId,
    display_name: account.displayName,
    username: account.username,
    avatar_url: account.avatarUrl,
    status: "connected",
    access_token_ciphertext: accessTokenCiphertext,
    refresh_token_ciphertext: refreshTokenCiphertext,
    token_expires_at: account.expiresAt ?? null,
  }).onConflictDoUpdate({
    target: [socialAccounts.provider, socialAccounts.connected_account_id],
    set: {
      platform: account.platform,
      external_id: account.externalId,
      display_name: account.displayName,
      username: account.username,
      avatar_url: account.avatarUrl,
      status: "connected",
      access_token_ciphertext: accessTokenCiphertext,
      token_expires_at: account.expiresAt ?? null,
      ...(refreshTokenCiphertext ? { refresh_token_ciphertext: refreshTokenCiphertext } : {}),
      updated_at: new Date().toISOString(),
    },
  });
}

/**
 * Loads one direct account and returns a fresh plaintext access token for a
 * provider call; a token near expiry is refreshed and re-encrypted first.
 */
export async function accountAccessToken(accountId: string): Promise<string> {
  const [row] = await getDb().select().from(socialAccounts)
    .where(eq(socialAccounts.id, accountId))
    .limit(1);
  if (!row) throw new StudioError(404, "Account not found.");
  const account: DirectAccount = {
    id: row.id,
    platform: row.platform,
    externalId: row.external_id,
    accessTokenCiphertext: row.access_token_ciphertext,
    refreshTokenCiphertext: row.refresh_token_ciphertext,
    tokenExpiresAt: row.token_expires_at,
    metadata: row.metadata,
  };
  return ensureFreshToken(account);
}

/** Sets the platform-side id a Composio mapping needs (page id, IG user id, author URN). */
export async function setAccountExternalId(id: string, externalId: string | null): Promise<void> {
  const value = externalId?.trim() || null;
  await getDb().update(socialAccounts)
    .set({ external_id: value, updated_at: new Date().toISOString() })
    .where(eq(socialAccounts.id, id));
}

export async function setAccountStatus(id: string, status: AccountStatus): Promise<void> {
  await getDb().update(socialAccounts)
    .set({ status, updated_at: new Date().toISOString() })
    .where(eq(socialAccounts.id, id));
}

/** Removes the account row. Targets and queue slots keep their history via `account_id` set null. */
export async function disconnectAccount(id: string): Promise<void> {
  await getDb().delete(socialAccounts).where(eq(socialAccounts.id, id));
}

interface ConnectedAccountItem {
  id: string;
  status: string;
  alias?: string | null;
  word_id?: string | null;
  toolkit?: { slug?: string };
  state?: { val?: Record<string, unknown> };
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export interface ComposioAccountDetails {
  displayName: string;
  username: string | null;
  externalId: string | null;
  avatarUrl: string | null;
}

/**
 * Reads the profile fields out of one Composio connected-account payload.
 * `state.account_id` is the platform-side id (page, IG user, author URN) the
 * publish mappings need; the handle stays in `username`.
 */
export function composioAccountDetails(item: ConnectedAccountItem, platform: Platform): ComposioAccountDetails {
  const state = item.state?.val ?? {};
  return {
    displayName: item.alias ?? text(state.displayName) ?? item.word_id ?? platform,
    username: text(state.username),
    externalId: text(state.account_id),
    avatarUrl: text(state.avatar_url),
  };
}

/**
 * Imports the active Composio connections for one toolkit after the OAuth
 * callback. Idempotent: running it again only refreshes the same rows.
 */
export async function syncComposioAccounts(platform: Platform): Promise<number> {
  const data = await composioRequest<{ items?: ConnectedAccountItem[] }>("/connected_accounts?limit=100");
  const active = (data.items ?? []).filter((item) => item.toolkit?.slug === platform && item.status === "ACTIVE");
  for (const item of active) {
    await upsertComposioAccount({
      platform,
      connectedAccountId: item.id,
      ...composioAccountDetails(item, platform),
    });
  }
  return active.length;
}
