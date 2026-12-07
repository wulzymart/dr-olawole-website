# AI Settings in the Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move editorial AI configuration from environment variables into Settings → Publishing, with provider/model picked from live provider catalogues and API keys encrypted in the database.

**Architecture:** A new single-row `ai_settings` table holds the selected provider, derived protocol and model; provider API keys live in the existing encrypted `integration_secrets` table. Provider metadata is a client-safe constant module, catalogue fetching and config resolution are server-only modules, and the settings form loads models through an admin-only server action.

**Tech Stack:** Next.js 16 App Router (server actions), React 19, TypeScript, Drizzle ORM + PostgreSQL, Zod 4, Vitest 5, Tailwind CSS 4.

**Spec:** `docs/superpowers/specs/2026-12-06-ai-settings-design.md`

## Global Constraints

- Next.js 16.4.6 is not the Next.js from training data: read the relevant guide under `node_modules/next/dist/docs/` before writing code (required by `AGENTS.md`).
- No new dependencies. The searchable model list is built from the existing Input/Button primitives.
- Every server action and the settings page stay admin-only (`requireAdmin()`), and no API key may ever reach the client or the logs.
- Provider URLs are fixed constants; actions accept only `opencode-zen | opencode-go | openrouter`.
- Package manager is bun (`bun.lock`); use `bun run <script>` (npm works as a fallback).
- Follow existing style: double quotes, 2-space indent, Tailwind class strings, `ActionResult`-shaped returns (`{ ok: true, message? } | { ok: false, error }`).
- Do not touch `KEYWORD_SIDECAR_URL` / `KEYWORD_SIDECAR_TOKEN`; keyword research stays in the environment.

## Review Focus

Each line is pinned by a test in the task named.

1. A saved provider key is wrong or revoked → the picker says so and the saved model configuration is untouched (Tasks 2, 5).
2. The catalogue request times out or returns malformed JSON → safe error, no partial save (Tasks 2, 5).
3. OpenRouter model ids contain `/` and can be long → stored and sent back unchanged (Tasks 3, 5).
4. The API key is removed while an `ai_settings` row exists → suggestions return a clear 503 instead of crashing (Tasks 3, 4).
5. An upstream error echoes the API key or article text → it never reaches the client body or the logs (Tasks 2, 4).

## File Structure

| File | Responsibility |
| --- | --- |
| `src/lib/db/schema.ts` (modify) | `ai_settings` table definition |
| `src/lib/secrets-meta.ts` (modify) | Three provider key labels |
| `drizzle/0006_ai_settings.sql` (generated) | Migration |
| `src/lib/editorial/providers.ts` (create, client-safe) | Provider ids, labels, list URLs, secret keys, runtime endpoints |
| `src/lib/editorial/models.ts` (create, server-only) | Fetch + normalise provider catalogues |
| `src/lib/editorial/models.test.ts` (create) | Catalogue unit tests |
| `src/lib/editorial/config.ts` (create, server-only) | DB row + secret → runtime config; status |
| `src/lib/editorial/config.test.ts` (create) | Config resolution tests |
| `src/lib/editorial/ai.ts` (modify) | Suggestion runtime reads resolved config |
| `src/lib/editorial/ai.test.ts` (modify) | Runtime tests with a mocked config module |
| `src/app/api/editorial/suggestions/route.test.ts` (modify) | Route tests with a mocked config module |
| `src/app/dashboard/ai-actions.ts` (create) | `loadAiModels`, `saveAiSettings`, `clearAiSettings` |
| `src/app/dashboard/ai-actions.test.ts` (create) | Action validation/save tests |
| `src/components/dashboard/ai-settings-form.tsx` (create) | Provider/key/model form |
| `src/components/dashboard/settings-forms.tsx` (modify) | Export `useSave` and `SecretField` |
| `src/components/dashboard/settings-tabs.tsx` (modify) | Render the form in the Publishing tab |
| `src/app/dashboard/settings/page.tsx` (modify) | Load AI settings + status |
| `.env.example`, `README.md` (modify) | Remove AI env configuration |

---

### Task 1: Schema, secret keys and migration

**Files:**
- Modify: `src/lib/db/schema.ts` (near `privateSettings`, line ~151)
- Modify: `src/lib/secrets-meta.ts`
- Create: `drizzle/0006_ai_settings.sql` (generated), `drizzle/meta/0006_snapshot.json`, `drizzle/meta/_journal.json` (generated)

**Interfaces:**
- Consumes: nothing.
- Produces: `aiSettings` table (`id`, `provider`, `protocol`, `model`, `updated_at`); `SecretKey` now includes `opencode_zen_api_key`, `opencode_go_api_key`, `openrouter_api_key`, so `saveSecrets`, `removeSecret` and `secretStatus` accept them unchanged.

- [ ] **Step 1: Add the table to `src/lib/db/schema.ts`**

Place it directly after `privateSettings`:

```ts
export const aiSettings = pgTable("ai_settings", {
  id: smallint().primaryKey().default(1),
  provider: text().notNull(),
  protocol: text().notNull(),
  model: text().notNull(),
  updated_at: updatedAt(),
}, (t) => [
  check("ai_settings_id_check", sql`${t.id} = 1`),
  check("ai_settings_provider_check", sql`${t.provider} in ('opencode-zen', 'opencode-go', 'openrouter')`),
  check("ai_settings_protocol_check", sql`${t.protocol} in ('chat', 'responses')`),
]);
```

- [ ] **Step 2: Add the three provider keys to `SECRET_KEYS` in `src/lib/secrets-meta.ts`**

```ts
  opencode_zen_api_key: { label: "OpenCode Zen API key", group: "ai", placeholder: "Your OpenCode Zen API key" },
  opencode_go_api_key: { label: "OpenCode Go API key", group: "ai", placeholder: "Your OpenCode Go API key" },
  openrouter_api_key: { label: "OpenRouter API key", group: "ai", placeholder: "sk-or-..." },
```

- [ ] **Step 3: Generate the migration**

Run: `bun run db:generate`
Expected: creates `drizzle/0006_ai_settings.sql`, updates `drizzle/meta/_journal.json`. Read the SQL and confirm it creates `ai_settings` with the three checks and the `id = 1`-friendly default.

- [ ] **Step 4: Verify the schema compiles**

Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/db/schema.ts src/lib/secrets-meta.ts drizzle
git commit -m "feat: add ai settings table and provider secret keys"
```

---

### Task 2: Provider metadata and model catalogue

**Files:**
- Create: `src/lib/editorial/providers.ts`
- Create: `src/lib/editorial/models.ts`
- Test: `src/lib/editorial/models.test.ts`

**Interfaces:**
- Consumes: `SecretKey` from `@/lib/secrets-meta`.
- Produces:
  - `PROVIDER_IDS: readonly ["opencode-zen", "opencode-go", "openrouter"]`, `type ProviderId`
  - `PROTOCOLS: readonly ["chat", "responses"]`, `type Protocol`
  - `type AiSelection = { provider: ProviderId; protocol: Protocol; model: string }`
  - `PROVIDERS: Record<ProviderId, { label: string; modelsUrl: string; secretKey: SecretKey; endpoints: Record<Protocol, string | null> }>`
  - `type AiModel = { id: string; name: string; protocol: Protocol }`
  - `class AiModelsError extends Error`
  - `fetchProviderModels(provider: ProviderId, apiKey: string | null): Promise<AiModel[]>`

- [ ] **Step 1: Create `src/lib/editorial/providers.ts`**

```ts
import type { SecretKey } from "@/lib/secrets-meta";

export const PROVIDER_IDS = ["opencode-zen", "opencode-go", "openrouter"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
export const PROTOCOLS = ["chat", "responses"] as const;
export type Protocol = (typeof PROTOCOLS)[number];
export type AiSelection = { provider: ProviderId; protocol: Protocol; model: string };

export const PROVIDERS: Record<ProviderId, {
  label: string;
  modelsUrl: string;
  secretKey: SecretKey;
  endpoints: Record<Protocol, string | null>;
}> = {
  "opencode-zen": {
    label: "OpenCode Zen (Console)",
    modelsUrl: "https://opencode.ai/inference/v1/models",
    secretKey: "opencode_zen_api_key",
    endpoints: {
      chat: "https://opencode.ai/inference/openai/v1/chat/completions",
      responses: "https://opencode.ai/inference/openai/v1/responses",
    },
  },
  "opencode-go": {
    label: "OpenCode Go",
    modelsUrl: "https://opencode.ai/inference/go/v1/models",
    secretKey: "opencode_go_api_key",
    endpoints: {
      chat: "https://opencode.ai/inference/go/openai/v1/chat/completions",
      responses: "https://opencode.ai/inference/go/openai/v1/responses",
    },
  },
  openrouter: {
    label: "OpenRouter",
    modelsUrl: "https://openrouter.ai/api/v1/models",
    secretKey: "openrouter_api_key",
    endpoints: {
      chat: "https://openrouter.ai/api/v1/chat/completions",
      responses: null,
    },
  },
};
```

- [ ] **Step 2: Write the failing tests in `src/lib/editorial/models.test.ts`**

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiModelsError, fetchProviderModels } from "./models";

vi.mock("server-only", () => ({}));
afterEach(() => vi.unstubAllGlobals());

const zen = { object: "list", data: [
  { id: "glm-5.3-flash", object: "model", name: "GLM 5.3 Flash", type: "chat", api: { "chat-completions": { base_url: "x" } } },
  { id: "gpt-5.4-mini", object: "model", name: "GPT 5.4 Mini", type: "chat", api: { responses: { base_url: "x" } } },
  { id: "claude-x", object: "model", name: "Claude X", type: "chat", api: { messages: { base_url: "x" } } },
  { id: "gemini-x", object: "model", name: "Gemini X", type: "chat", api: { "generate-content": { base_url: "x" } } },
  { id: "image-x", object: "model", name: "Image X", type: "image", api: { images: { base_url: "x" } } },
  { id: "no-api", object: "model", name: "No API", type: "chat" },
  { id: "minimax-m4", object: "model", name: "MiniMax M4", type: "chat", api: { "chat-completions": {}, messages: {} } },
  { id: "dual-model", object: "model", name: "Dual Model", type: "chat", api: { responses: {}, messages: {} } },
  { id: "glm-5.3-flash", object: "model", name: "GLM Duplicate", type: "chat", api: { "chat-completions": {} } },
] };

const openrouter = { data: [
  { id: "openai/gpt-4o", name: "GPT-4o", architecture: { output_modalities: ["text"] } },
  { id: "x/image-only", name: "Image Only", architecture: { output_modalities: ["image"] } },
  { id: "x/no-modality", name: "No Modality" },
] };

describe("fetchProviderModels", () => {
  it("keeps supported chat/responses models, dedupes and sorts them", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json(zen));
    vi.stubGlobal("fetch", transport);
    expect(await fetchProviderModels("opencode-zen", "zen-key")).toEqual([
      { id: "dual-model", name: "Dual Model", protocol: "responses" },
      { id: "glm-5.3-flash", name: "GLM 5.3 Flash", protocol: "chat" },
      { id: "gpt-5.4-mini", name: "GPT 5.4 Mini", protocol: "responses" },
      { id: "minimax-m4", name: "MiniMax M4", protocol: "chat" },
    ]);
    expect(transport.mock.calls[0]?.[0]).toBe("https://opencode.ai/inference/v1/models");
    const headers = new Headers(transport.mock.calls[0]?.[1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer zen-key");
    expect(transport.mock.calls[0]?.[1]?.redirect).toBe("error");
  });

  it("lists Go models from the Go endpoint and sends no key when none is saved", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [
      { id: "gpt-6-luna", name: "GPT 6 Luna", type: "chat", api: { responses: {} } },
    ] }));
    vi.stubGlobal("fetch", transport);
    expect(await fetchProviderModels("opencode-go", null)).toEqual([
      { id: "gpt-6-luna", name: "GPT 6 Luna", protocol: "responses" },
    ]);
    expect(transport.mock.calls[0]?.[0]).toBe("https://opencode.ai/inference/go/v1/models");
    expect(new Headers(transport.mock.calls[0]?.[1]?.headers).get("authorization")).toBeNull();
  });

  it("keeps OpenRouter models that can return text", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(Response.json(openrouter)));
    expect(await fetchProviderModels("openrouter", "or-key")).toEqual([
      { id: "openai/gpt-4o", name: "GPT-4o", protocol: "chat" },
      { id: "x/no-modality", name: "No Modality", protocol: "chat" },
    ]);
  });

  it.each([
    ["rejected key", () => Promise.resolve(Response.json({ error: "secret details" }, { status: 401 })), "The provider rejected the saved API key."],
    ["network", () => Promise.reject(new Error("secret details")), "Could not load models from the provider. Try again."],
    ["malformed", () => Promise.resolve(Response.json({ nope: true })), "Could not load models from the provider. Try again."],
  ] as const)("reports a safe error for %s", async (_label, fixture, message) => {
    vi.stubGlobal("fetch", fixture);
    await expect(fetchProviderModels("openrouter", "key")).rejects.toMatchObject({ message, constructor: AiModelsError });
    await expect(fetchProviderModels("openrouter", "key")).rejects.not.toThrow(/secret details/);
  });
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `bunx vitest run src/lib/editorial/models.test.ts`
Expected: FAIL because `./models` does not exist.

- [ ] **Step 4: Implement `src/lib/editorial/models.ts`**

```ts
import "server-only";
import { z } from "zod";
import { PROVIDERS, type ProviderId, type Protocol } from "./providers";

export type AiModel = { id: string; name: string; protocol: Protocol };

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
  const unique = new Map(models.map((model) => [model.id, model]));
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
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `bunx vitest run src/lib/editorial/models.test.ts`
Expected: PASS (all cases).

- [ ] **Step 6: Commit**

```bash
git add src/lib/editorial/providers.ts src/lib/editorial/models.ts src/lib/editorial/models.test.ts
git commit -m "feat: add provider metadata and model catalogue fetching"
```

---

### Task 3: Config resolution from the database

**Files:**
- Create: `src/lib/editorial/config.ts`
- Test: `src/lib/editorial/config.test.ts`

**Interfaces:**
- Consumes: `PROVIDERS`, `ProviderId`, `Protocol`, `AiSelection` (Task 2); `getSecret: (key: SecretKey) => Promise<string | null>`; `aiSettings` table (Task 1).
- Produces:
  - `type EditorialAiConfig = { name: ProviderId; url: string; apiKey: string; protocol: Protocol; model: string }`
  - `getAiSettings(): Promise<AiSelection | null>`
  - `resolveAiConfig(load?: { settings: () => Promise<{ provider: string; protocol: string; model: string } | null>; secret: (key: SecretKey) => Promise<string | null> }): Promise<{ provider: string | null; config: EditorialAiConfig | null }>`
  - `editorialAiStatus(load?): Promise<{ provider: string | null; configured: boolean }>`

- [ ] **Step 1: Write the failing tests in `src/lib/editorial/config.test.ts`**

```ts
import { describe, expect, it, vi } from "vitest";
import { editorialAiStatus, resolveAiConfig } from "./config";

vi.mock("server-only", () => ({}));

const row = { provider: "opencode-go", protocol: "responses", model: "gpt-6-luna" };
const loaders = (settings: typeof row | null, secret: string | null) => ({
  settings: async () => settings,
  secret: async () => secret,
});

describe("resolveAiConfig", () => {
  it("resolves a saved provider, protocol, model and secret", async () => {
    expect(await resolveAiConfig(loaders(row, "go-key"))).toEqual({
      provider: "OpenCode Go",
      config: {
        name: "opencode-go", url: "https://opencode.ai/inference/go/openai/v1/responses",
        apiKey: "go-key", protocol: "responses", model: "gpt-6-luna",
      },
    });
  });

  it("keeps model ids containing slashes exactly as saved", async () => {
    const { config } = await resolveAiConfig(loaders({ provider: "openrouter", protocol: "chat", model: "meta-llama/llama-4:free" }, "or-key"));
    expect(config?.model).toBe("meta-llama/llama-4:free");
  });

  it("reports the provider without a config when the secret is missing", async () => {
    expect(await resolveAiConfig(loaders(row, null))).toEqual({ provider: "OpenCode Go", config: null });
    expect(await editorialAiStatus(loaders(row, null))).toEqual({ provider: "OpenCode Go", configured: false });
  });

  it("has no provider or config without a saved row, or with an invalid one", async () => {
    expect(await resolveAiConfig(loaders(null, "key"))).toEqual({ provider: null, config: null });
    expect(await resolveAiConfig(loaders({ provider: "nope", protocol: "chat", model: "x" }, "key"))).toEqual({ provider: null, config: null });
  });

  it("refuses a protocol the provider has no endpoint for", async () => {
    expect(await editorialAiStatus(loaders({ provider: "openrouter", protocol: "responses", model: "openai/gpt-4o" }, "or-key")))
      .toEqual({ provider: "OpenRouter", configured: false });
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bunx vitest run src/lib/editorial/config.test.ts`
Expected: FAIL because `./config` does not exist.

- [ ] **Step 3: Implement `src/lib/editorial/config.ts`**

```ts
import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { aiSettings } from "@/lib/db/schema";
import { getSecret, type SecretKey } from "@/lib/secrets";
import { PROTOCOLS, PROVIDER_IDS, PROVIDERS, type AiSelection, type Protocol } from "./providers";

export type EditorialAiConfig = { name: (typeof PROVIDER_IDS)[number]; url: string; apiKey: string; protocol: Protocol; model: string };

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
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bunx vitest run src/lib/editorial/config.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/editorial/config.ts src/lib/editorial/config.test.ts
git commit -m "feat: resolve editorial ai config from the database"
```

---

### Task 4: Suggestion runtime uses the resolved config

**Files:**
- Modify: `src/lib/editorial/ai.ts`
- Modify: `src/lib/editorial/ai.test.ts`
- Modify: `src/app/api/editorial/suggestions/route.test.ts`

**Interfaces:**
- Consumes: `resolveAiConfig`, `EditorialAiConfig` (Task 3).
- Produces: `suggestEditorialText(input: EditorialAiInput): Promise<string>` (same name; the second `env` parameter is gone); `editorialAiRequestSchema` unchanged.

- [ ] **Step 1: Rewrite `src/lib/editorial/ai.test.ts` around a mocked config module**

Keep the existing `draft`, `chatResponse`, `responsesResponse` fixtures and the request-schema test. Replace the env plumbing with:

```ts
const ai = vi.hoisted(() => ({ resolveAiConfig: vi.fn() }));
vi.mock("./config", () => ai);
vi.mock("server-only", () => ({}));

function configured(name: "opencode-zen" | "opencode-go" | "openrouter", protocol: "chat" | "responses", model: string) {
  const url = {
    "opencode-zen": `https://opencode.ai/inference/openai/v1/${protocol === "chat" ? "chat/completions" : "responses"}`,
    "opencode-go": `https://opencode.ai/inference/go/openai/v1/${protocol === "chat" ? "chat/completions" : "responses"}`,
    openrouter: "https://openrouter.ai/api/v1/chat/completions",
  }[name];
  ai.resolveAiConfig.mockResolvedValue({ provider: name, config: { name, url, apiKey: `${name}-key`, protocol, model } });
}

// it.each over these five tuples, asserting url, model, auth header and payload:
// ["opencode-zen", "chat", "glm-5.3-flash"], ["opencode-go", "chat", "glm-5.3-flash"],
// ["openrouter", "chat", "openai/gpt-4o-mini"], ["opencode-zen", "responses", "gpt-5.4-mini"],
// ["opencode-go", "responses", "gpt-6-luna"]
// keep the Go-only x-opencode-session / User-Agent assertions.

it("returns 503 without calling a provider when nothing is configured", async () => {
  const transport = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", transport);
  ai.resolveAiConfig.mockResolvedValue({ provider: "OpenRouter", config: null });
  await expect(suggestEditorialText(draft)).rejects.toMatchObject({ status: 503 });
  expect(transport).not.toHaveBeenCalled();
});
```

Keep the existing error table (quota, auth rejected, network, malformed, truncated, overlong) and the Go session-reuse test, replacing the env argument with `configured("opencode-go", "chat", "glm-5.3-flash")`. In the error table, assert the message never contains `"secret details"`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bunx vitest run src/lib/editorial/ai.test.ts`
Expected: FAIL: `suggestEditorialText` still expects an env argument and `./config` is not imported.

- [ ] **Step 3: Refactor `src/lib/editorial/ai.ts`**

- Delete the `providers` map, `providerName`, `protocolName`, `Environment`, `readConfig` and `editorialAiStatus`.
- Import: `import { resolveAiConfig, type EditorialAiConfig } from "./config";`
- `suggestEditorialText(input: EditorialAiInput)` starts with:

```ts
const { config } = await resolveAiConfig();
if (!config) throw new EditorialAiError("Editorial AI is not configured. Set it up in Settings → Publishing.", 503);
```

- Everything after that is unchanged (`config.name === "opencode-go"` headers, payload, fetch, response parsing). Delete the `config` parameter injection and the old 503 branch.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bunx vitest run src/lib/editorial/ai.test.ts`
Expected: PASS.

- [ ] **Step 5: Update `src/app/api/editorial/suggestions/route.test.ts`**

Replace the env stubs with a mocked config module; keep every auth/origin/content-type/no-cache/no-secret-leak assertion:

```ts
const aiConfig = vi.hoisted(() => ({ resolveAiConfig: vi.fn() }));
vi.mock("@/lib/editorial/config", () => aiConfig);
// beforeEach:
aiConfig.resolveAiConfig.mockResolvedValue({
  provider: "OpenRouter",
  config: { name: "openrouter", url: "https://openrouter.ai/api/v1/chat/completions", apiKey: "local-fixture", protocol: "chat", model: "openai/gpt-4o-mini" },
});
```

In the secret-leak test, set the mocked `apiKey` to the sensitive value and have the transport reject with an error containing it.

- [ ] **Step 6: Run the full editorial test set**

Run: `bunx vitest run src/lib/editorial src/app/api/editorial`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/lib/editorial/ai.ts src/lib/editorial/ai.test.ts src/app/api/editorial/suggestions/route.test.ts
git commit -m "refactor: read editorial ai configuration from the database"
```

---

### Task 5: Dashboard server actions

**Files:**
- Create: `src/app/dashboard/ai-actions.ts`
- Test: `src/app/dashboard/ai-actions.test.ts`

**Interfaces:**
- Consumes: `requireAdmin`; `getSecret`; `getDb`; `aiSettings`; `PROVIDERS`, `PROVIDER_IDS`, `ProviderId`; `fetchProviderModels`, `AiModelsError`, `AiModel`.
- Produces: `loadAiModels(rawProvider: unknown): Promise<{ ok: true; models: AiModel[] } | { ok: false; error: string }>`, `saveAiSettings(raw: unknown): Promise<{ ok: true; message: string } | { ok: false; error: string }>`, `clearAiSettings(): Promise<{ ok: true; message: string } | { ok: false; error: string }>`.

- [ ] **Step 1: Write the failing tests in `src/app/dashboard/ai-actions.test.ts`**

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearAiSettings, loadAiModels, saveAiSettings } from "./ai-actions";

vi.mock("server-only", () => ({}));
const auth = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/auth", () => auth);
const secrets = vi.hoisted(() => ({ getSecret: vi.fn() }));
vi.mock("@/lib/secrets", () => secrets);
const catalogue = vi.hoisted(() => {
  class AiModelsError extends Error {}
  return { fetchProviderModels: vi.fn(), AiModelsError };
});
vi.mock("@/lib/editorial/models", () => catalogue);
const db = vi.hoisted(() => ({ insert: vi.fn(), delete: vi.fn() }));
vi.mock("@/lib/db", () => ({ getDb: () => db }));

beforeEach(() => {
  vi.resetAllMocks();
  auth.requireAdmin.mockResolvedValue(undefined);
  secrets.getSecret.mockResolvedValue("go-key");
  catalogue.fetchProviderModels.mockResolvedValue([
    { id: "gpt-6-luna", name: "GPT 6 Luna", protocol: "responses" },
  ]);
});

describe("loadAiModels", () => {
  it("rejects an unknown provider without touching secrets or the network", async () => {
    expect(await loadAiModels("nope")).toEqual({ ok: false, error: "Choose a provider." });
    expect(secrets.getSecret).not.toHaveBeenCalled();
    expect(catalogue.fetchProviderModels).not.toHaveBeenCalled();
  });

  it("uses the selected provider's saved key", async () => {
    expect(await loadAiModels("opencode-go")).toEqual({ ok: true, models: [{ id: "gpt-6-luna", name: "GPT 6 Luna", protocol: "responses" }] });
    expect(secrets.getSecret).toHaveBeenCalledWith("opencode_go_api_key");
    expect(catalogue.fetchProviderModels).toHaveBeenCalledWith("opencode-go", "go-key");
  });

  it("returns the catalogue error message unchanged", async () => {
    catalogue.fetchProviderModels.mockRejectedValue(new catalogue.AiModelsError("The provider rejected the saved API key."));
    expect(await loadAiModels("opencode-go")).toEqual({ ok: false, error: "The provider rejected the saved API key." });
  });
});

describe("saveAiSettings", () => {
  it("refuses to save without a provider key", async () => {
    secrets.getSecret.mockResolvedValue(null);
    expect(await saveAiSettings({ provider: "opencode-go", model: "gpt-6-luna" })).toEqual({ ok: false, error: "Save the API key for this provider first." });
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("refuses a model the provider does not currently list", async () => {
    expect(await saveAiSettings({ provider: "opencode-go", model: "removed-model" })).toEqual({
      ok: false, error: "That model is not in the provider's current list. Reload and pick again.",
    });
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("keeps the saved configuration when the provider cannot be reached", async () => {
    catalogue.fetchProviderModels.mockRejectedValue(new catalogue.AiModelsError("Could not load models from the provider. Try again."));
    expect(await saveAiSettings({ provider: "opencode-go", model: "gpt-6-luna" })).toEqual({
      ok: false, error: "Could not load models from the provider. Try again.",
    });
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("stores the verified model with its derived protocol", async () => {
    const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const values = vi.fn(() => ({ onConflictDoUpdate }));
    db.insert.mockReturnValue({ values });
    expect(await saveAiSettings({ provider: "opencode-go", model: "gpt-6-luna" })).toEqual({ ok: true, message: "AI settings saved" });
    expect(values).toHaveBeenCalledWith({ id: 1, provider: "opencode-go", protocol: "responses", model: "gpt-6-luna" });
    expect(onConflictDoUpdate).toHaveBeenCalledWith(expect.objectContaining({
      set: expect.objectContaining({ provider: "opencode-go", protocol: "responses", model: "gpt-6-luna" }),
    }));
  });
});

describe("clearAiSettings", () => {
  it("deletes the single settings row", async () => {
    const where = vi.fn().mockResolvedValue(undefined);
    db.delete.mockReturnValue({ where });
    expect(await clearAiSettings()).toEqual({ ok: true, message: "Editorial AI disabled" });
    expect(where).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bunx vitest run src/app/dashboard/ai-actions.test.ts`
Expected: FAIL because `./ai-actions` does not exist.

- [ ] **Step 3: Implement `src/app/dashboard/ai-actions.ts`**

```ts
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
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bunx vitest run src/app/dashboard/ai-actions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/dashboard/ai-actions.ts src/app/dashboard/ai-actions.test.ts
git commit -m "feat: add ai settings server actions"
```

---

### Task 6: Settings UI

**Files:**
- Modify: `src/components/dashboard/settings-forms.tsx` (export `useSave` at line ~29 and `SecretField` at line ~329)
- Create: `src/components/dashboard/ai-settings-form.tsx`
- Modify: `src/components/dashboard/settings-tabs.tsx`
- Modify: `src/app/dashboard/settings/page.tsx`

**Interfaces:**
- Consumes: `PROVIDERS`, `PROVIDER_IDS`, `ProviderId`, `Protocol`, `AiSelection`; `loadAiModels`, `saveAiSettings`, `clearAiSettings`; `saveSecrets`, `removeSecret`; `SecretField`, `useSave`; `Select` primitives.
- Produces: `AiSettingsForm({ current, configured, secrets, refresh }: { current: AiSelection | null; configured: boolean; secrets: Record<SecretKey, { saved: boolean; hint: string | null }>; refresh: () => void })`.

- [ ] **Step 1: Export the shared helpers from `src/components/dashboard/settings-forms.tsx`**

Change `function useSave()` to `export function useSave()` and `function SecretField(...)` to `export function SecretField(...)`. No behavior change.

- [ ] **Step 2: Create `src/components/dashboard/ai-settings-form.tsx`**

Client component (`"use client"`). State: `provider: ProviderId | ""`, `models: AiModel[]`, `model: string`, `protocol: Protocol | null`, `search: string`, `loading: boolean`, `error: string | null`. Behaviour:

```tsx
const [provider, setProvider] = useState<ProviderId | undefined>(current?.provider);
const [model, setModel] = useState(current?.model ?? "");
const [models, setModels] = useState<AiModel[]>([]);
const [search, setSearch] = useState("");
const [loading, setLoading] = useState(false);
const [error, setError] = useState<string | null>(null);
const { pending, run } = useSave();
const refreshModels = useCallback(async (id: ProviderId) => {
  setLoading(true); setError(null);
  const result = await loadAiModels(id);
  setLoading(false);
  if (result.ok) setModels(result.models);
  else { setModels([]); setError(result.error); }
}, []);
useEffect(() => { if (provider) void refreshModels(provider); }, [provider, refreshModels]);
```

Render, in one card:

- Heading "Editorial AI suggestions" + summary line: `current ? `${PROVIDERS[current.provider].label} · ${current.model} · ${current.protocol}` : "Not configured"`, plus "Key missing" when `current && !configured`.
- `Field label="Provider" htmlFor="ai-provider"` wrapping `Select` with one `SelectItem` per `PROVIDER_IDS` (`PROVIDERS[id].label`). On change: reset `model`, `models`, `search`, then set the provider.
- When `provider` is set: `<SecretField k={PROVIDERS[provider].secretKey} status={secrets[PROVIDERS[provider].secretKey]} onChanged={refresh} />`.
- Model picker: `Field label="Model" htmlFor="ai-model-search"` with an `Input id="ai-model-search"` placeholder "Search models…" and a `<div role="listbox" aria-label="Available models" className="max-h-72 overflow-auto rounded-xl border p-1">`. While `loading`, render a `Loader2` spinner row; when `error`, a `<p role="alert" className="text-sm text-destructive">{error}</p>`; when empty and not loading, "No models available."; otherwise filtered buttons:

```tsx
const visible = models.filter((entry) => `${entry.name} ${entry.id}`.toLowerCase().includes(search.trim().toLowerCase()));
<button type="button" role="option" aria-selected={model === entry.id}
  onClick={() => setModel(entry.id)}
  className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-mint-100 aria-selected:bg-mint-100">
  <span className="grid"><span>{entry.name}</span><span className="text-xs text-muted-foreground">{entry.id}</span></span>
  <Badge variant="outline">{entry.protocol}</Badge>
</button>
```

- Buttons: "Save model" (`disabled={pending || !provider || !model}`) calling `run(() => saveAiSettings({ provider, model }))` and `refresh()` on success; "Reload models" calling `refreshModels(provider)`; "Disable" (shown when `configured`) calling `run(clearAiSettings)` then `refresh()` and resetting local state.

- [ ] **Step 3: Wire the Publishing tab**

In `src/components/dashboard/settings-tabs.tsx`, change the `publishing` prop type to:

```ts
publishing: {
  keywordResearchConfigured: boolean;
  ai: { settings: AiSelection | null; configured: boolean };
};
```

Replace the static "Editorial AI suggestions" section with:

```tsx
<AiSettingsForm current={p.publishing.ai.settings} configured={p.publishing.ai.configured} secrets={p.secrets} refresh={refresh} />
```

In `src/app/dashboard/settings/page.tsx`, load both values and pass them:

```ts
const ai = { settings: await getAiSettings(), configured: (await editorialAiStatus()).configured };
// publishing={{ ...publishing, ai }}
```

- [ ] **Step 4: Verify types and lint**

Run: `bun run typecheck && bun run lint`
Expected: no errors.

- [ ] **Step 5: Manual check (only when a database is available)**

Run `bun run dev`, open `/dashboard/settings?tab=publishing` as an admin, and check: provider change loads models; invalid key shows a safe error; saving a key then a model updates the summary; editor suggestion works; Disable removes the summary and the editor returns the 503 message. If no database is available in this environment, say so and rely on typecheck/build.

- [ ] **Step 6: Commit**

```bash
git add src/components/dashboard/ai-settings-form.tsx src/components/dashboard/settings-forms.tsx src/components/dashboard/settings-tabs.tsx src/app/dashboard/settings/page.tsx
git commit -m "feat: edit ai settings from the dashboard"
```

---

### Task 7: Remove AI env configuration and verify

**Files:**
- Modify: `.env.example` (lines ~57-66)
- Modify: `README.md` (environment table ~line 47 and the editorial AI section ~lines 93-101)

**Interfaces:**
- Consumes: everything above.
- Produces: no AI environment variables anywhere in the app or docs.

- [ ] **Step 1: Remove the AI block from `.env.example`**

Delete `EDITORIAL_AI_PROVIDER`, `EDITORIAL_AI_PROTOCOL`, `EDITORIAL_AI_MODEL`, `OPENCODE_ZEN_API_KEY`, `OPENCODE_GO_API_KEY`, `OPENROUTER_API_KEY` and their comments. Leave `KEYWORD_SIDECAR_URL` / `KEYWORD_SIDECAR_TOKEN`.

- [ ] **Step 2: Update `README.md`**

Remove the AI row from the environment table. Rewrite the editorial AI section to say: configure the provider, API key and model in Dashboard → Settings → Publishing; the model is picked from the provider's live catalogue; keys are stored encrypted; requests may incur usage charges; after upgrading from the env-based setup, re-enter the key and model (env values are ignored).

- [ ] **Step 3: Confirm nothing still reads the old env vars**

Run: `grep -rnE "EDITORIAL_AI|OPENCODE_ZEN_API_KEY|OPENCODE_GO_API_KEY|OPENROUTER_API_KEY" src .env.example README.md`
Expected: no matches.

- [ ] **Step 4: Run the full verification**

Run: `bun run test && bun run typecheck && bun run lint && bun run build`
Expected: all pass. Per `AGENTS.md`, if the Next build surfaces a warning about API usage, read the relevant guide under `node_modules/next/dist/docs/` and fix it before committing.

- [ ] **Step 5: Commit**

```bash
git add .env.example README.md
git commit -m "docs: move ai configuration to dashboard settings"
```
