import "server-only";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { appConfig } from "@/lib/db/schema";

export const MAX_BRAND_VOICE = 4000;
const BRAND_VOICE_KEY = "assistant_brand_voice";

/** The owner's brand voice, or "" when none has been saved. */
export async function getBrandVoice(): Promise<string> {
  const [row] = await getDb()
    .select({ value: appConfig.value })
    .from(appConfig)
    .where(eq(appConfig.key, BRAND_VOICE_KEY));
  return row?.value ?? "";
}

/** Saves the brand voice (trimmed and capped); an empty value removes it. */
export async function setBrandVoice(value: string): Promise<void> {
  const trimmed = value.trim().slice(0, MAX_BRAND_VOICE);
  const db = getDb();
  if (!trimmed) {
    await db.delete(appConfig).where(eq(appConfig.key, BRAND_VOICE_KEY));
    return;
  }
  await db.insert(appConfig)
    .values({ key: BRAND_VOICE_KEY, value: trimmed })
    .onConflictDoUpdate({ target: appConfig.key, set: { value: trimmed } });
}

export function brandVoiceInstructions(voice: string): string {
  const trimmed = voice.trim();
  return trimmed ? `Write in the owner's brand voice: ${trimmed}` : "";
}

export function assistantInstructions(voice: string, today: string): string {
  const base = `You are the content assistant for a medical practice owned by one doctor. Today is ${today}. You can use the studio MCP tools to read and change the content calendar and articles. Ask before deleting or publishing anything. Never invent medical claims.`;
  const brandVoice = brandVoiceInstructions(voice);
  return brandVoice ? `${base} ${brandVoice}` : base;
}
