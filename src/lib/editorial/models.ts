import "server-only";
import { z } from "zod";
import { PROVIDERS, type AiModel, type ProviderId, type Protocol } from "./providers";

export type { AiModel };

export class AiModelsError extends Error {}

const unavailable = "Could not load models from the provider. Try again.";

const opencodeList = z.object({ data: z.array(z.unknown()) });
const opencodeModel = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  type: z.string().optional(),
  api: z.record(z.string(), z.unknown()).optional(),
});

const openrouterList = z.object({ data: z.array(z.unknown()) });
const openrouterModel = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  architecture: z.object({ output_modalities: z.array(z.string()).optional() }).optional(),
});

export async function fetchProviderModels(provider: ProviderId, apiKey: string | null): Promise<AiModel[]> {
  const meta = PROVIDERS[provider];
  const headers = new Headers({ Accept: "application/json" });
  if (apiKey) headers.set("Authorization", `Bearer ${apiKey}`);
  let response: Response;
  try {
    response = await fetch(meta.modelsUrl, { headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new AiModelsError(unavailable);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new AiModelsError(response.status === 401 || response.status === 403
      ? "The provider rejected the saved API key."
      : unavailable);
  }
  const value: unknown = await response.json().catch(() => null);
  const models = provider === "openrouter" ? openrouterModels(value) : opencodeModels(value);
  const unique = new Map<string, AiModel>();
  for (const model of models) if (!unique.has(model.id)) unique.set(model.id, model);
  return [...unique.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function opencodeModels(value: unknown): AiModel[] {
  const list = opencodeList.safeParse(value);
  if (!list.success) throw new AiModelsError(unavailable);
  const out: AiModel[] = [];
  for (const raw of list.data.data) {
    const item = opencodeModel.safeParse(raw);
    if (!item.success || item.data.type !== "chat" || !item.data.api) continue;
    const apiKeys = Object.keys(item.data.api);
    const protocol: Protocol | undefined = apiKeys.includes("chat-completions") ? "chat" : apiKeys.includes("responses") ? "responses" : undefined;
    if (!protocol) continue;
    out.push({ id: item.data.id, name: item.data.name ?? item.data.id, protocol });
  }
  return out;
}

function openrouterModels(value: unknown): AiModel[] {
  const list = openrouterList.safeParse(value);
  if (!list.success) throw new AiModelsError(unavailable);
  const out: AiModel[] = [];
  for (const raw of list.data.data) {
    const item = openrouterModel.safeParse(raw);
    if (!item.success) continue;
    const outputs = item.data.architecture?.output_modalities;
    if (outputs && !outputs.includes("text")) continue;
    out.push({ id: item.data.id, name: item.data.name ?? item.data.id, protocol: "chat" });
  }
  return out;
}
