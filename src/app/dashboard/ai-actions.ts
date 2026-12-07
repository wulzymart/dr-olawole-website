"use server";

import { eq } from "drizzle-orm";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { aiSettings } from "@/lib/db/schema";
import { getSecret } from "@/lib/secrets";
import { PROVIDER_IDS, PROVIDERS } from "@/lib/editorial/providers";
import { AiModelsError, fetchProviderModels, type AiModel } from "@/lib/editorial/models";

export type AiModelsResult = { ok: true; models: AiModel[] } | { ok: false; error: string };
export type AiActionResult = { ok: true; message: string } | { ok: false; error: string };

const providerSchema = z.enum(PROVIDER_IDS);
const saveSchema = z.strictObject({
  provider: providerSchema,
  model: z.string().trim().min(1, "Choose a model").max(200),
});

export async function loadAiModels(rawProvider: unknown): Promise<AiModelsResult> {
  await requireAdmin();
  const provider = providerSchema.safeParse(rawProvider);
  if (!provider.success) return { ok: false, error: "Choose a provider." };
  const apiKey = await getSecret(PROVIDERS[provider.data].secretKey);
  try {
    return { ok: true, models: await fetchProviderModels(provider.data, apiKey) };
  } catch (error) {
    return { ok: false, error: error instanceof AiModelsError ? error.message : "Could not load models from the provider. Try again." };
  }
}

export async function saveAiSettings(raw: unknown): Promise<AiActionResult> {
  await requireAdmin();
  const input = saveSchema.safeParse(raw);
  if (!input.success) return { ok: false, error: input.error.issues[0]?.message ?? "Choose a provider and model." };
  const { provider, model } = input.data;
  const apiKey = await getSecret(PROVIDERS[provider].secretKey);
  if (!apiKey) return { ok: false, error: "Save the API key for this provider first." };
  let models: AiModel[];
  try {
    models = await fetchProviderModels(provider, apiKey);
  } catch (error) {
    return { ok: false, error: error instanceof AiModelsError ? error.message : "Could not verify the model with the provider. Try again." };
  }
  const chosen = models.find((entry) => entry.id === model);
  if (!chosen) return { ok: false, error: "That model is not in the provider's current list. Reload and pick again." };
  try {
    await getDb().insert(aiSettings)
      .values({ id: 1, provider, protocol: chosen.protocol, model })
      .onConflictDoUpdate({
        target: aiSettings.id,
        set: { provider, protocol: chosen.protocol, model, updated_at: new Date().toISOString() },
      });
  } catch {
    return { ok: false, error: "Could not save the AI settings." };
  }
  return { ok: true, message: "AI settings saved" };
}

export async function clearAiSettings(): Promise<AiActionResult> {
  await requireAdmin();
  try {
    await getDb().delete(aiSettings).where(eq(aiSettings.id, 1));
  } catch {
    return { ok: false, error: "Could not disable editorial AI." };
  }
  return { ok: true, message: "Editorial AI disabled" };
}
