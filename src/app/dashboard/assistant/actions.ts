"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { archiveConversation } from "@/lib/assistant/conversations";
import { MAX_BRAND_VOICE, setBrandVoice } from "@/lib/assistant/brand-voice";
import { setSecret } from "@/lib/secrets";

const ASSISTANT_PATH = "/dashboard/assistant";
const DEVELOPER_PATH = "/dashboard/social/developer";
const MAX_HERMES_KEY = 500;

/** Archives a conversation so it leaves the assistant list. */
export async function archiveConversationAction(id: string): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin();
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return { ok: false, error: "That conversation could not be found." };
  try {
    await archiveConversation(parsed.data);
  } catch {
    return { ok: false, error: "Could not archive the conversation. Try again." };
  }
  revalidatePath(ASSISTANT_PATH);
  return { ok: true };
}

/** Saves the owner's brand voice, which every assistant prompt then uses. */
export async function saveBrandVoice(value: string): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin();
  const parsed = z.string().max(MAX_BRAND_VOICE).safeParse(value);
  if (!parsed.success) {
    return { ok: false, error: `Keep the brand voice under ${MAX_BRAND_VOICE} characters.` };
  }
  try {
    await setBrandVoice(parsed.data);
  } catch {
    return { ok: false, error: "Could not save the brand voice. Try again." };
  }
  revalidatePath(ASSISTANT_PATH);
  return { ok: true };
}

/**
 * Saves the Hermes gateway API key the assistant authenticates with. The key
 * is encrypted at rest and never sent back to the browser.
 */
export async function saveHermesKey(value: string): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin();
  const parsed = z.string().max(MAX_HERMES_KEY).safeParse(value);
  if (!parsed.success) {
    return { ok: false, error: `Keep the API key under ${MAX_HERMES_KEY} characters.` };
  }
  try {
    await setSecret("hermes_api_key", parsed.data);
  } catch {
    return { ok: false, error: "Could not save the API key. Try again." };
  }
  revalidatePath(DEVELOPER_PATH);
  return { ok: true };
}
