# AI settings in the dashboard: design

## Intent

Editorial AI (the writing suggestions in the article editor) is configured entirely
through server environment variables today. Move that configuration into
Dashboard → Settings → Publishing so the administrator can pick a provider, pick a
model from the provider's live catalogue, and save provider credentials that are
encrypted in the database.

## Current state

- `src/lib/editorial/ai.ts` holds the provider map (label, API-key env name, chat and
  responses URLs, default model) and reads `EDITORIAL_AI_PROVIDER`,
  `EDITORIAL_AI_PROTOCOL`, `EDITORIAL_AI_MODEL` plus the provider key from the
  environment. `editorialAiStatus()` feeds the settings page and
  `suggestEditorialText()` feeds `POST /api/editorial/suggestions`.
- Settings → Publishing (`src/components/dashboard/settings-tabs.tsx`) only displays
  the provider label and whether it is configured. There is no model input anywhere.
- API keys can already be stored from the dashboard: `integration_secrets` holds
  encrypted values (`src/lib/secrets.ts`, `SETTINGS_ENCRYPTION_KEY`), and
  `saveSecrets` / `removeSecret` / `secretStatus` work from any admin form.
- Single-row settings tables follow a `smallint primary key default 1` + `check (id = 1)`
  pattern (`privateSettings`). Migrations are generated with drizzle-kit and applied by
  `scripts/initialize.ts`.

## Model catalogues (researched)

| Provider | List endpoint | Notes |
| --- | --- | --- |
| `opencode-zen` | `https://opencode.ai/inference/v1/models` | OpenAI list shape. Each chat model carries `api`, keyed by the protocol it speaks: `chat-completions`, `responses`, `messages`, `generate-content`. |
| `opencode-go` | `https://opencode.ai/inference/go/v1/models` | Same shape. |
| `openrouter` | `https://openrouter.ai/api/v1/models` | Public list; models are OpenAI chat-completions compatible. |

A key is optional on both OpenCode lists (public catalogue without one, workspace
catalogue with one). The app only speaks OpenAI Chat Completions and OpenAI Responses,
so the UI offers only models whose protocol is one of those two.

## Goals

- Provider, model and provider API key are all managed from Settings → Publishing.
- The model is chosen from the provider's live list, never typed by hand.
- Credentials are encrypted at rest and never sent back to the browser.
- The existing suggestion flow keeps working from the database configuration, and
  degrades to a clear 503 when unconfigured.
- The `EDITORIAL_AI_*` and `OPENCODE_*_API_KEY` / `OPENROUTER_API_KEY` environment
  variables are removed from the app, `.env.example` and the README.

## Non-goals

- Keyword research configuration (`KEYWORD_SIDECAR_URL`, `KEYWORD_SIDECAR_TOKEN`)
  stays in the environment; it is a keyword data source, not an LLM provider.
- No Anthropic Messages or Gemini protocol support. Models speaking those protocols
  are filtered out of the picker.
- No streaming, token accounting or per-field model overrides.
- No multi-user AI settings; this is a single-administrator site.

## Approaches

- **A. Extend `privateSettings` JSON + the secrets table.** Fewest moving parts and it
  reuses the settings load/save already in place, but AI configuration would be buried
  inside the booking-settings blob.
- **B. Dedicated `ai_settings` table + the secrets table.** A typed, explicit place for
  provider/protocol/model, at the cost of one more single-row table and its load/save
  wiring.

**Chosen: B** (the administrator's call). Keeps AI configuration separate from booking
settings and makes its shape explicit in the schema.

## Data model

New table in `src/lib/db/schema.ts`:

```ts
aiSettings = pgTable("ai_settings", {
  id: smallint().primaryKey().default(1),
  provider: text().notNull(),   // opencode-zen | opencode-go | openrouter
  protocol: text().notNull(),   // chat | responses
  model: text().notNull(),
  updated_at: updatedAt(),
}, /* checks: id = 1; provider in (...); protocol in (...) */)
```

- Row absent = editorial AI unconfigured. The page never inserts a partial row.
- `protocol` is derived from the provider's model metadata when the selection is
  saved, not chosen by hand.

Credentials reuse `integration_secrets`. Add three keys to `SECRET_KEYS`
(`src/lib/secrets-meta.ts`), group `ai`:

- `opencode_zen_api_key` — OpenCode Zen API key
- `opencode_go_api_key` — OpenCode Go API key
- `openrouter_api_key` — OpenRouter API key

No changes to `secrets.ts`, `saveSecrets` or `removeSecret`: they already accept any
key present in `SECRET_KEYS`.

## Modules

Keep provider metadata client-safe so the settings form can render labels.

- **`src/lib/editorial/providers.ts`** (no `server-only`): the provider enum and, per
  provider, `label`, `modelsUrl`, `secretKey`, and the runtime endpoint per protocol
  (`chat`, `responses`). Single source of truth shared by the catalogue fetcher, the
  runtime and the dashboard.
- **`src/lib/editorial/models.ts`** (`server-only`): fetch and normalise a provider's
  catalogue into `{ id, name, protocol }[]`.
- **`src/lib/editorial/config.ts`** (`server-only`): load the `ai_settings` row and the
  provider secret, resolve them into a runtime config (or a null config with the
  provider label), and expose `editorialAiStatus()`.
- **`src/lib/editorial/ai.ts`**: keeps the request schema, the suggestion prompt and the
  chat/responses response parsing. It calls `resolveAiConfig()` instead of reading env.

## Catalogue fetching

`fetchProviderModels(provider, apiKey | null)`:

- Fixed URL from `providers.ts` (no user-supplied URLs), `Authorization: Bearer <key>`
  only when a key exists, `cache: "no-store"`, `redirect: "error"`,
  `AbortSignal.timeout(15_000)`.
- Parse defensively with zod and map:
  - OpenCode: keep entries with `type === "chat"`, skip entries with no `api` object
    (metadata temporarily unavailable), map the single `api` key `chat-completions` →
    `chat`, `responses` → `responses`, drop `messages` / `generate-content`.
  - OpenRouter: keep entries whose `architecture.output_modalities` is missing or
    contains `text`; protocol is always `chat`.
- A model may advertise several protocols (verified live: Go's `minimax-m4` lists
  `chat-completions` + `messages`; Gemini models list `generate-content` +
  `interactions`). Precedence is explicit: `chat-completions`, then `responses`, then
  the model is dropped. Dedupe by id keeps one entry per model.
- `name` falls back to `id`; dedupe by id; sort by name then id.
- Errors are a typed `AiModelsError` with a safe message: 401/403 → "The provider
  rejected the saved API key."; anything else → "Could not load models from the
  provider. Try again." Never include the key, the upstream body or the upstream URL
  in the message or logs.
- Keys are stored as entered; there is no separate paid validation round trip.
  OpenCode's list endpoint authenticates the key, so a bad OpenCode key is reported
  as soon as models load. OpenRouter's list is public, so a bad OpenRouter key is only
  surfaced by the first suggestion request (the existing safe provider error).

## Server actions

New `src/app/dashboard/ai-actions.ts` (`"use server"`), each starting with
`requireAdmin()` and validating input with zod:

- `loadAiModels(rawProvider)` → `{ ok: true, models } | { ok: false, error }`. Reads the
  saved key for that provider (if any) and returns the normalised catalogue.
- `saveAiSettings(raw)` with `{ provider, model }`. Requires a saved key, re-fetches
  the catalogue, verifies the model is still offered, derives `protocol`, then upserts
  the `ai_settings` row (`onConflictDoUpdate` on id 1). A provider that cannot be
  reached means nothing is saved and the previous configuration stays.
- `clearAiSettings()` → deletes the row, disabling suggestions.

API key fields reuse `saveSecrets({ [providerSecretKey]: value })` and
`removeSecret(key)` from the existing actions module.

## Runtime

`resolveAiConfig()` loads the `ai_settings` row + the selected provider's secret:

- no row → `{ provider: null, config: null }`
- row but no secret → `{ provider: label, config: null }`
- both → `{ provider: label, config: { name, url, apiKey, protocol, model } }`

`editorialAiStatus()` becomes async and returns `{ provider, configured }`.
`suggestEditorialText()` throws the existing `EditorialAiError` with a 503 and a message
pointing to Settings → Publishing when the config is missing. The API route is
unchanged apart from awaiting the new signature.

For testability, `resolveAiConfig` takes an optional dependency object
(`{ settings, secret }` loaders) defaulting to the real DB and secrets; config tests
inject fakes. `suggestEditorialText` keeps a single signature and its tests mock the
config module instead.

## Dashboard UI

`SettingsTabs` receives `aiSettings` (provider/protocol/model or null) and the provider
options, and the Publishing tab renders a new `AiSettingsForm`
(`src/components/dashboard/ai-settings-form.tsx`, client component).

Form behaviour:

- **Provider Select** (existing `ui/select`): the three providers.
- **Credential row** for the selected provider: masked input (placeholder from
  `SECRET_KEYS`), saved hint + Remove when present, Save key button. Saving refreshes
  the page so the hint updates.
- **Model picker**: loading the provider automatically when it changes (and on mount
  when a provider is already saved). Spinner while loading, inline error on failure, a
  search Input filtering by name/id, and a scrollable list of model buttons showing the
  display name, id and a `chat` / `responses` badge. Selecting one sets the pending
  model; changing provider clears it. A Reload button re-fetches.
- **Save** calls `saveAiSettings`; **Disable** calls `clearAiSettings`. Toast feedback
  like the other settings forms, and `router.refresh()` after a successful save.
- A summary line shows the current configuration or "Not configured".

No new UI dependency: the searchable list is an Input plus a scrollable button list
(OpenRouter alone returns hundreds of models, which is why a plain Select is not used).

## Configuration cleanup

- Remove the AI block from `.env.example` and update `README.md` (the environment
  table row and the editorial AI section) to describe the dashboard flow instead.
- Update the Settings copy: unconfigured means "Set up a provider, API key and model in
  Settings → Publishing", not "Set EDITORIAL_AI_PROVIDER".
- Deployment note in the README: after upgrading, re-enter the provider key and pick a
  model in Settings; existing env values are ignored.

## Migration

Generate `drizzle/0006_ai_settings.sql` (plus snapshot/journal) with `db:generate`.
The table is created empty; no seed and no data migration from env.

## Security

- Keys are encrypted with the existing crypto and never leave the server; the client
  only sees labels, hints and the model catalogue.
- Provider URLs are fixed constants; the actions accept only the provider enum, so no
  SSRF surface.
- Admin-only actions and page; upstream errors are sanitised; `redirect: "error"` and a
  timeout bound the request.

## Failure behaviour

- Unconfigured or key removed → suggestions return 503 with the settings pointer.
- Provider unreachable while saving → nothing changes; the form shows a safe error.
  A bad OpenRouter key cannot be detected from its public list and surfaces on the
  first suggestion instead.
- Saved model later disappears upstream → the runtime request fails and surfaces the
  existing safe provider error.
- Model list empty → the picker says so and Save stays disabled.

## Testing

- `models.test.ts`: fixture lists per provider; protocol mapping; filtering of
  `messages` / `generate-content` / non-text / non-chat entries; dedupe and sort;
  mapping of 401, network and malformed responses to safe errors.
- `ai.test.ts`: adapt the existing endpoint/payload/response/error cases around an
  injected config (no env); keep the request-schema cases.
- `config.test.ts`: row + secret combinations resolve to the documented configs,
  including missing row and missing secret.
- `route.test.ts`: mock the config module (or the DB/secret loaders) instead of env;
  keep the auth, origin, content-type, no-cache and no-secret-leak assertions.
- Actions: validation and guard cases where dependencies can be mocked; otherwise
  covered by the manual check below.
- Final verification: `vitest run`, `tsc --noEmit`, `eslint`, `next build`, and a manual
  pass through Settings → Publishing (save key, load models, save model, editor
  suggestion, disable).

## Left to the builder

- Exact copy, layout and badge styling.
- Whether model lists are kept in component state only (proposed) or cached.
- Whether the credential row shows only the selected provider's key (proposed) or all
  three at once.
- How much of the action layer gets mocked tests versus manual verification.
