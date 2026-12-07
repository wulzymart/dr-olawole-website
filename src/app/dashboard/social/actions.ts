"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { socialScheduleSlots } from "@/lib/db/schema";
import { setSecret } from "@/lib/secrets";
import { slotsInput } from "@/lib/social/queue";
import { callbackUrl, connectToolkitSchema, disconnectAccount as removeAccount } from "@/lib/social/accounts";
import { composioRequest, ComposioError } from "@/lib/social/adapters/composio/client";

export type SocialActionResult =
  | { ok: true; message?: string; url?: string }
  | { ok: false; error: string };

const ok = (message?: string, extra: { url?: string } = {}): SocialActionResult => ({ ok: true, message, ...extra });
const fail = (error: string): SocialActionResult => ({ ok: false, error });
const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? "Check the form and try again.";

const ACCOUNTS_PATH = "/dashboard/social/accounts";
const AUTH_CONFIGS_PATH = "/auth_configs";
const CONNECT_LINK_PATH = "/connected_accounts/link";

/** The site origin for the Composio callback, from the request that posted the action. */
async function siteOrigin(): Promise<string> {
  const h = await headers();
  const origin = h.get("origin");
  if (origin) return origin;
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  return `${h.get("x-forwarded-proto") ?? "http"}://${host}`;
}

/** Starts the Composio OAuth flow and returns the URL the browser must visit. */
export async function connectAccount(formData: FormData): Promise<SocialActionResult> {
  const { user } = await requireAdmin();
  const parsed = connectToolkitSchema.safeParse({ platform: formData.get("platform") });
  if (!parsed.success) return fail("Choose a network to connect.");
  const { platform } = parsed.data;

  try {
    const configs = await composioRequest<{ items?: { id: string; is_disabled?: boolean }[] }>(
      `${AUTH_CONFIGS_PATH}?toolkit_slug=${encodeURIComponent(platform)}`,
    );
    const config = (configs.items ?? []).find((item) => !item.is_disabled) ?? configs.items?.[0];
    if (!config) {
      return fail(`Composio has no auth config for ${platform}. Create one in the Composio dashboard, then try again.`);
    }
    const link = await composioRequest<{ redirect_url?: string }>(CONNECT_LINK_PATH, {
      method: "POST",
      body: JSON.stringify({
        auth_config_id: config.id,
        user_id: user.id,
        callback_url: callbackUrl(await siteOrigin(), platform),
      }),
    });
    if (!link.redirect_url) return fail("Composio did not return a connection link. Try again.");
    return ok(undefined, { url: link.redirect_url });
  } catch (error) {
    return fail(error instanceof ComposioError ? error.message : "Could not start the connection. Try again.");
  }
}

/** Destructive: removes the account. Post targets and slots keep their history with no account. */
export async function disconnectAccount(id: string): Promise<SocialActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return fail("That account could not be found.");
  try {
    await removeAccount(id);
  } catch {
    return fail("Could not disconnect the account. Try again.");
  }
  revalidatePath(ACCOUNTS_PATH);
  return ok("Account disconnected. Published history is kept.");
}

export async function saveComposioKey(raw: string): Promise<SocialActionResult> {
  await requireAdmin();
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return fail("Enter your Composio API key.");
  if (value.length > 500) return fail("That key is too long. Check you pasted the right value.");
  try {
    await setSecret("composio_api_key", value);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "";
    if (/SETTINGS_ENCRYPTION_KEY/.test(msg)) {
      return fail("The encryption key is missing on the server. Add SETTINGS_ENCRYPTION_KEY to the environment, then try again.");
    }
    return fail("Could not save the Composio key. Try again.");
  }
  revalidatePath(ACCOUNTS_PATH);
  return ok("Composio key saved securely");
}

/** Replaces the whole queue with the rows from the editor. */
export async function saveQueueSlots(raw: unknown): Promise<SocialActionResult> {
  await requireAdmin();
  const parsed = slotsInput.safeParse(raw);
  if (!parsed.success) return fail(firstIssue(parsed.error));
  try {
    await getDb().transaction(async (tx) => {
      await tx.delete(socialScheduleSlots);
      if (parsed.data.length) {
        await tx.insert(socialScheduleSlots).values(parsed.data.map((slot) => ({
          weekday: slot.weekday,
          time: slot.time,
          platform: slot.platform,
          account_id: slot.accountId,
          capacity: slot.capacity,
          active: slot.active,
        })));
      }
    });
  } catch {
    return fail("Could not save the queue. Try again.");
  }
  revalidatePath(ACCOUNTS_PATH);
  return ok("Queue saved");
}
