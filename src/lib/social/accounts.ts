import "server-only";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { socialAccounts } from "@/lib/db/schema";
import { composioRequest } from "./adapters/composio/client";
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
}

/**
 * The OAuth callback is consumed exactly once. Only the raw `connected`
 * parameter triggers an import; the display-only notice parameters left in
 * the clean URL never do, so a refresh after Disconnect cannot re-import.
 */
export function shouldSyncAccounts(
  searchParams: AccountsSearchParams,
): searchParams is AccountsSearchParams & { connected: Platform } {
  const connected = searchParams.connected;
  return typeof connected === "string" && (PLATFORMS as readonly string[]).includes(connected);
}

/** Every connected account, grouped by platform in the page. */
export function listAccounts() {
  return getDb().select().from(socialAccounts)
    .orderBy(asc(socialAccounts.platform), asc(socialAccounts.created_at));
}

export interface ComposioAccountInput {
  platform: Platform;
  connectedAccountId: string;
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
    display_name: account.displayName,
    username: account.username,
    avatar_url: account.avatarUrl,
    status: "connected",
  }).onConflictDoUpdate({
    target: [socialAccounts.provider, socialAccounts.connected_account_id],
    set: {
      platform: account.platform,
      display_name: account.displayName,
      username: account.username,
      avatar_url: account.avatarUrl,
      status: "connected",
      updated_at: new Date().toISOString(),
    },
  });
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

/**
 * Imports the active Composio connections for one toolkit after the OAuth
 * callback. Idempotent: running it again only refreshes the same rows.
 */
export async function syncComposioAccounts(platform: Platform): Promise<number> {
  const data = await composioRequest<{ items?: ConnectedAccountItem[] }>("/connected_accounts?limit=100");
  const active = (data.items ?? []).filter((item) => item.toolkit?.slug === platform && item.status === "ACTIVE");
  for (const item of active) {
    const state = item.state?.val ?? {};
    await upsertComposioAccount({
      platform,
      connectedAccountId: item.id,
      displayName: item.alias ?? text(state.displayName) ?? item.word_id ?? platform,
      username: text(state.username) ?? text(state.account_id),
      avatarUrl: text(state.avatar_url),
    });
  }
  return active.length;
}
