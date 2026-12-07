import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { aiSettings } from "@/lib/db/schema";
import { getSecret, type SecretKey } from "@/lib/secrets";
import { PROTOCOLS, PROVIDER_IDS, PROVIDERS, type AiSelection, type Protocol, type ProviderId } from "./providers";

export type EditorialAiConfig = { name: ProviderId; url: string; apiKey: string; protocol: Protocol; model: string };

const rowSchema = z.object({
  provider: z.enum(PROVIDER_IDS),
  protocol: z.enum(PROTOCOLS),
  model: z.string().trim().min(1).max(200),
});

type Loaders = {
  settings: () => Promise<{ provider: string; protocol: string; model: string } | null>;
  secret: (key: SecretKey) => Promise<string | null>;
};

async function loadRow() {
  const [row] = await getDb().select().from(aiSettings).where(eq(aiSettings.id, 1));
  return row ? { provider: row.provider, protocol: row.protocol, model: row.model } : null;
}

const defaultLoaders: Loaders = { settings: loadRow, secret: getSecret };

export async function getAiSettings(): Promise<AiSelection | null> {
  const row = rowSchema.safeParse(await loadRow());
  return row.success ? row.data : null;
}

export async function resolveAiConfig(load: Loaders = defaultLoaders): Promise<{ provider: string | null; config: EditorialAiConfig | null }> {
  const row = rowSchema.safeParse(await load.settings());
  if (!row.success) return { provider: null, config: null };
  const { provider, protocol, model } = row.data;
  const label = PROVIDERS[provider].label;
  const url = PROVIDERS[provider].endpoints[protocol];
  const apiKey = await load.secret(PROVIDERS[provider].secretKey);
  if (!apiKey || !url) return { provider: label, config: null };
  return { provider: label, config: { name: provider, url, apiKey, protocol, model } };
}

export async function editorialAiStatus(load: Loaders = defaultLoaders) {
  const { provider, config } = await resolveAiConfig(load);
  return { provider, configured: config !== null };
}
