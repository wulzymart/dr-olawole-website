# Social Media Studio Content Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the studio into a content pipeline: shared AI plumbing, prompt contracts with validated outputs, ideas/templates/hashtag libraries, an AI panel in the composer, SEO assistance, article↔social repurposing, and keyword research in context.

**Architecture:** One generic completion client over the existing `ai_settings` provider config. Social-specific prompt builders and Zod output contracts stay pure and testable. A single admin-only `POST /api/social/ai` route dispatches typed actions. Ideas, templates and hashtag sets get tables plus services (ideas also get REST and MCP tools). Repurposing bridges the existing article service and the social post service.

**Tech Stack:** Next.js 16.4.6, React 19.3, TypeScript 5, Zod 4, Drizzle ORM 0.45.4 on PostgreSQL, Luxon, Vitest 5, OpenCode Zen/Go and OpenRouter via the existing AI settings.

**Spec:** `docs/superpowers/specs/2026-12-07-social-media-content-studio-design.md`

## Global Constraints

- Single administrator, no multi-tenancy. Every dashboard page and server action calls `await requireAdmin()`. `POST /api/social/ai` requires an admin session plus an origin check, like `src/app/api/editorial/suggestions/route.ts`.
- Next.js 16.4.6 has breaking changes. Read the relevant guide in `node_modules/next/dist/docs/` before writing route or page code.
- AI calls happen server-side only. Provider keys never reach the browser; never log prompts containing secrets or return raw provider errors.
- AI output is a proposal. It never publishes, overwrites or deletes content without the owner applying it.
- AI failure never blocks manual editing, saving or publishing.
- Platform text limits come from `src/lib/social/platforms.ts`; never hardcode them.
- Store timestamps UTC; display in `site_settings.timezone`.
- Tests: `bunx vitest run <path>`. Typecheck: `bun run typecheck`. Lint: `bun run lint`. Build: `bun run build`.
- Imports use the `@/` alias. Server-only modules start with `import "server-only";` and tests mock it with `vi.mock("server-only", () => ({}))`.

## Review Focus

1. **Over-limit AI text reaches the composer.** Every generated caption/hook is clamped or rejected against the platform limit before it is applied. Pinned by the `clampToLimit` tests in Task 2.
2. **Repurposing an unpublished article.** Only published articles may become social drafts. Pinned by the refusal test in Task 10.
3. **Provider failure blocks manual work.** A failed AI call returns a clean error and leaves the composer usable. Pinned by the route error-mapping test in Task 7.
4. **Fenced or malformed AI JSON.** Models wrap JSON in code fences or return prose; the parser must accept fences and reject garbage with a friendly message. Pinned by the parsing tests in Task 2.
5. **Idea text injected into the composer.** Idea content is plain text, admin-only, and never rendered as HTML. Pinned by the `ideaToComposerText` test in Task 4.

---

## Task 1: Shared AI completion client

**Files:**
- Create: `src/lib/ai/complete.ts`
- Modify: `src/lib/editorial/ai.ts`
- Test: `src/lib/ai/complete.test.ts`

**Interfaces:**
- Consumes: `resolveAiConfig()` from `@/lib/editorial/config`.
- Produces: `CompleteMessage { role: "system" | "user"; content: string }`; `CompleteRequest { messages: CompleteMessage[]; maxTokens?: number; sessionId?: string; userAgent?: string }`; `Complete = (request: CompleteRequest) => Promise<string>`; `completeText(request: CompleteRequest): Promise<string>`; `AiCompletionError` with `status`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/ai/complete.test.ts
import { afterEach, expect, it, vi } from "vitest";
import { AiCompletionError, completeText } from "./complete";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/editorial/config", () => ({
  resolveAiConfig: async () => ({
    provider: "OpenCode Zen (Console)",
    config: { name: "opencode-zen", url: "https://ai.example/v1/chat/completions", apiKey: "fixture", protocol: "chat", model: "m1" },
  }),
}));

afterEach(() => vi.unstubAllGlobals());

it("sends an OpenAI-style chat request and returns the text", async () => {
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    expect(JSON.parse(String(init.body))).toMatchObject({ model: "m1", messages: [{ role: "user", content: "Hi" }] });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: " Hello " } }] });
  }));
  await expect(completeText({ messages: [{ role: "user", content: "Hi" }] })).resolves.toBe("Hello");
});

it("maps provider failures", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 429 })));
  await expect(completeText({ messages: [{ role: "user", content: "Hi" }] }))
    .rejects.toMatchObject({ status: 429 });
  await expect(completeText({ messages: [{ role: "user", content: "Hi" }] }))
    .rejects.toBeInstanceOf(AiCompletionError);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/ai/complete.test.ts`
Expected: FAIL, cannot resolve `./complete`.

- [ ] **Step 3: Implement**

Move the provider request and response parsing out of `src/lib/editorial/ai.ts` into `complete.ts` without changing behavior: same `resolveAiConfig`, same chat vs responses payload, same `chatResult`/`responsesResult` parsing, same 30-second timeout, same 429/502 mapping. `completeText` throws `AiCompletionError("Editorial AI is not configured. Set it up in Settings → Publishing.", 503)` when no config exists (keep the message, it names the existing settings page), and returns the trimmed, whitespace-collapsed text. Then rewrite `editorial/ai.ts` to call `completeText` and keep its field-specific prompt and validation.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/lib/ai/complete.test.ts src/lib/editorial`
Expected: PASS, including the existing editorial tests unchanged.

- [ ] **Step 5: Commit**

```bash
git add src/lib/ai src/lib/editorial/ai.ts
git commit -m "refactor(ai): extract the shared completion client"
```

---

## Task 2: Social AI contracts and response parsing

**Files:**
- Create: `src/lib/social/ai/contracts.ts`
- Test: `src/lib/social/ai/contracts.test.ts`

**Interfaces:**
- Consumes: `PLATFORMS`, `Platform` (Task 1 of Plan 1), `textLimit`.
- Produces: `aiActionSchema` (discriminated union), `AiAction`, `aiOutputSchemas` keyed by action, `AiOutput<A>`, `parseAiJson<T>(raw: string, schema: z.ZodType<T>): T`, `clampToLimit(text: string, limit: number): string`, `AiReplyError` with `status`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/ai/contracts.test.ts
import { expect, it } from "vitest";
import { aiOutputSchemas, clampToLimit, parseAiJson } from "./contracts";

it("parses fenced JSON and validates it", () => {
  expect(parseAiJson("```json\n{\"hooks\":[\"a\",\"b\"]}\n```", aiOutputSchemas.hooks)).toEqual({ hooks: ["a", "b"] });
  expect(parseAiJson("{\"hooks\":[\"a\"]}", aiOutputSchemas.hooks)).toEqual({ hooks: ["a"] });
});

it("rejects malformed or off-contract replies", () => {
  expect(() => parseAiJson("not json", aiOutputSchemas.hooks)).toThrow("The AI reply was not valid JSON.");
  expect(() => parseAiJson("{\"hooks\":[]}", aiOutputSchemas.hooks)).toThrow("The AI reply did not match the expected shape.");
});

it("clamps to a limit without cutting a word", () => {
  expect(clampToLimit("hello wonderful world", 13)).toBe("hello");
  expect(clampToLimit("short", 13)).toBe("short");
  expect(clampToLimit("exactlythirteen", 13)).toBe("exactlythirteen");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/ai/contracts.test.ts`
Expected: FAIL, cannot resolve `./contracts`.

- [ ] **Step 3: Implement**

`aiActionSchema` is `z.discriminatedUnion("action", [...])` with these members and limits:
- `hooks`: `{ action: "hooks"; text: string 1..4000; platform: Platform }` → `hookOutput = z.object({ hooks: z.array(z.string().min(1).max(400)).min(3).max(10) })`
- `caption`: `{ action: "caption"; text: 1..4000; platform }` → `{ caption: string 1..5000 }`
- `variants`: `{ action: "variants"; text: 1..4000; platforms: Platform[] 1..7 }` → `{ variants: z.record(z.enum(PLATFORMS), z.string().min(1)) }`
- `thread`: `{ action: "thread"; text: 1..8000 }` → `{ parts: z.array(z.string().min(1)).min(1).max(25) }`
- `carousel`: `{ action: "carousel"; text: 1..8000; platform }` → `{ slides: z.array(z.object({ title: z.string().max(120), body: z.string().max(600) })).min(2).max(10) }`
- `hashtags`: `{ action: "hashtags"; text: 1..4000; platform }` → `{ hashtags: z.array(z.string().regex(/^#[\p{L}\p{N}_]+$/u)).min(3).max(15) }`
- `seo`: `{ action: "seo"; title: 1..300; body: 1..20000 }` → `{ seoTitle: string.max(120); seoDescription: string.max(300); slug: string.max(90) }`
- `repurpose`: `{ action: "repurpose"; articleId: z.uuid() }` → `{ drafts: z.array(z.object({ platform: z.enum(PLATFORMS), kind: z.enum(TARGET_KINDS), content: z.string().min(1) })).min(1).max(14) }`
- `expand`: `{ action: "expand"; postId: z.uuid() }` → `{ title: string.max(160); excerpt: string.max(300); contentHtml: string.max(50_000) }`

`parseAiJson` strips a leading/trailing code fence (```` ```json ```` or ```` ``` ````), trims, `JSON.parse` (throw `AiReplyError("The AI reply was not valid JSON.", 502)` on failure), then `schema.safeParse` (throw `AiReplyError("The AI reply did not match the expected shape.", 502)`). `clampToLimit` returns the text unchanged when within the limit; otherwise it cuts at the last whitespace before the limit and trims, falling back to a hard slice when there is no whitespace.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/ai/contracts.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/ai
git commit -m "feat(social): add AI action contracts and reply parsing"
```

---

## Task 3: Ideas, templates and hashtag set tables

**Files:**
- Modify: `src/lib/db/schema.ts`
- Generate: `drizzle/0009_*.sql`

**Interfaces:**
- Produces: Drizzle tables `socialIdeas`, `socialTemplates`, `socialHashtagSets`.

- [ ] **Step 1: Add the tables**

Following the file's existing style and `isoTimestamp`/`createdAt()` helpers:
- `social_ideas`: `id uuid pk defaultRandom`, `title text not null`, `notes text not null default ''`, `platforms text[] not null default '{}'`, `status text not null default 'inbox'` (check: inbox, used, archived), `tags text[] not null default '{}'`, `used_at isoTimestamp`, `created_at`, `updated_at`.
- `social_templates`: `id`, `name text not null`, `kind text not null default 'post'`, `body text not null default ''`, `platforms text[] not null default '{}'`, `created_at`, `updated_at`.
- `social_hashtag_sets`: `id`, `name text not null`, `tags text[] not null default '{}'`, `created_at`, `updated_at`.

- [ ] **Step 2: Generate the migration**

Run: `bun run db:generate`
Expected: a new SQL file under `drizzle/`. Review and commit it.

- [ ] **Step 3: Commit**

```bash
git add src/lib/db/schema.ts drizzle/
git commit -m "feat(social): add ideas, templates and hashtag set tables"
```

---

## Task 4: Ideas service, REST endpoint and MCP tools

**Files:**
- Create: `src/lib/social/ideas.ts`
- Create: `src/app/api/v1/ideas/route.ts`
- Modify: `src/lib/mcp/tools.ts`
- Modify: `src/lib/api/endpoints.ts`
- Modify: `src/app/dashboard/social/actions.ts` (append)
- Test: `src/lib/social/ideas.test.ts`

**Interfaces:**
- Consumes: `socialIdeas` (Task 3), `withApiKey`, `audit`, `ApiContext`.
- Produces: `ideaInput`; `createIdea(input): Promise<{ id: string }>`; `listIdeas(status?): Promise<Idea[]>`; `archiveIdea(id): Promise<void>`; `ideaToComposerText(idea: { title: string; notes: string }): string`; REST `GET|POST /api/v1/ideas`; MCP tools `ideas_list`, `ideas_create`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/ideas.test.ts
import { expect, it } from "vitest";
import { ideaInput, ideaToComposerText } from "./ideas";

vi.mock("server-only", () => ({}));

it("validates ideas", () => {
  expect(ideaInput.safeParse({ title: "" }).success).toBe(false);
  expect(ideaInput.safeParse({ title: "Sleep series", platforms: ["instagram"] }).success).toBe(true);
  expect(ideaInput.safeParse({ title: "x", platforms: ["myspace"] }).success).toBe(false);
});

it("turns an idea into plain composer text", () => {
  expect(ideaToComposerText({ title: "Sleep series", notes: "3 posts on sleep hygiene" }))
    .toBe("Sleep series\n\n3 posts on sleep hygiene");
  expect(ideaToComposerText({ title: "<b>Bold</b>", notes: "" })).toBe("<b>Bold</b>");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/ideas.test.ts`
Expected: FAIL, cannot resolve `./ideas`.

- [ ] **Step 3: Implement**

`ideas.ts` (server-only): `ideaInput = z.object({ title: z.string().trim().min(1).max(200), notes: z.string().max(2000).default(""), platforms: z.array(z.enum(PLATFORMS)).max(7).default([]), tags: z.array(z.string().trim().max(40)).max(10).default([]) })`; CRUD functions; `ideaToComposerText` joins the trimmed title and notes with a blank line (no HTML processing - the composer treats it as plain text).

REST route: `GET` (ideas:read, optional `status` filter) and `POST` (ideas:write, `readJson(ideaInput)`, audit `idea.create`, 201 `{ id }`). MCP tools `ideas_list` and `ideas_create` with the same scopes, audit actor `mcp:${ctx.prefix}`. Add both endpoints to `src/lib/api/endpoints.ts` (the OpenAPI test then covers them). Append a `useIdea` server action (admin) that marks the idea used and returns the composer text.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/lib/social/ideas.test.ts src/lib/api/openapi.test.ts src/lib/mcp`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/ideas.ts src/lib/social/ideas.test.ts src/app/api/v1/ideas src/lib/mcp/tools.ts src/lib/api/endpoints.ts src/app/dashboard/social/actions.ts
git commit -m "feat(social): add the ideas backlog to the API and MCP"
```

---

## Task 5: Templates and hashtag sets service

**Files:**
- Create: `src/lib/social/library.ts`
- Test: `src/lib/social/library.test.ts`

**Interfaces:**
- Consumes: `socialTemplates`, `socialHashtagSets` (Task 3).
- Produces: `templateInput`, `hashtagSetInput`, `normalizeHashtags(tags: string[]): string[]`, `listTemplates()`, `createTemplate(input)`, `deleteTemplate(id)`, `listHashtagSets()`, `createHashtagSet(input)`, `deleteHashtagSet(id)`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/library.test.ts
import { expect, it } from "vitest";
import { hashtagSetInput, normalizeHashtags } from "./library";

vi.mock("server-only", () => ({}));

it("normalizes hashtags", () => {
  expect(normalizeHashtags(["#sleep", "sleep", " #BP ", "", "x".repeat(80)]))
    .toEqual(["#sleep", "#BP"]);
  expect(normalizeHashtags(Array.from({ length: 40 }, (_, i) => `tag${i}`))).toHaveLength(30);
});

it("validates a hashtag set", () => {
  expect(hashtagSetInput.safeParse({ name: "", tags: [] }).success).toBe(false);
  expect(hashtagSetInput.safeParse({ name: "Health", tags: ["sleep"] }).success).toBe(true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/library.test.ts`
Expected: FAIL, cannot resolve `./library`.

- [ ] **Step 3: Implement**

`normalizeHashtags` trims, strips leading `#`s, drops empties, drops tokens longer than 60, de-duplicates case-insensitively keeping the first spelling, re-prefixes `#`, and caps at 30. `templateInput` is `{ name: 1..120, kind: enum(TARGET_KINDS) default "post", body: max 5000 default "", platforms: Platform[] max 7 default [] }`. `hashtagSetInput` is `{ name: 1..120, tags: string[] min 1 max 60 transformed by normalizeHashtags }`. CRUD functions are thin Drizzle wrappers ordered by `updated_at desc`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/library.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/library.ts src/lib/social/library.test.ts
git commit -m "feat(social): add templates and hashtag set services"
```

---

## Task 6: AI generation module

**Files:**
- Create: `src/lib/social/ai/prompts.ts`
- Create: `src/lib/social/ai/generate.ts`
- Test: `src/lib/social/ai/generate.test.ts`

**Interfaces:**
- Consumes: `Complete`/`CompleteRequest` (Task 1), `aiOutputSchemas`, `parseAiJson`, `AiAction` (Task 2), `PLATFORM_LABELS`, `textLimit`.
- Produces: `promptFor(action: AiAction): CompleteRequest`; `generateSocialAi(action: AiAction, complete?: Complete): Promise<AiOutput<AiAction["action"]>>`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/ai/generate.test.ts
import { expect, it, vi } from "vitest";
import { generateSocialAi, promptFor } from "./generate";

vi.mock("server-only", () => ({}));

it("puts the platform limit in the prompt and parses the reply", async () => {
  const complete = vi.fn(async () => "```json\n{\"hooks\":[\"one\",\"two\",\"three\"]}\n```");
  await expect(generateSocialAi({ action: "hooks", text: "sleep tips", platform: "x" }, complete))
    .resolves.toEqual({ hooks: ["one", "two", "three"] });
  const request = complete.mock.calls[0][0];
  expect(request.messages.at(-1).content).toContain("280");
  expect(request.messages.at(-1).content).toContain("sleep tips");
});

it("describes the output contract in every prompt", () => {
  const request = promptFor({ action: "thread", text: "A long idea" });
  expect(request.messages.at(-1)!.content).toContain("parts");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/ai/generate.test.ts`
Expected: FAIL, cannot resolve `./generate`.

- [ ] **Step 3: Implement**

`prompts.ts` builds one system message (role: medical content assistant for a doctor's practice; preserve facts; no invented medical claims; return only JSON matching the contract) and one user message per action with the input text and the platform limit (from `textLimit`) where relevant. The contract is stated as compact JSON shape text per action.

`generate.ts` calls `complete(promptFor(action))`, then `parseAiJson(reply, aiOutputSchemas[action.action])`. No retries beyond one attempt; provider errors propagate as `AiCompletionError`, parse errors as `AiReplyError`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/ai/generate.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/ai/prompts.ts src/lib/social/ai/generate.ts src/lib/social/ai/generate.test.ts
git commit -m "feat(social): generate and validate AI content actions"
```

---

## Task 7: AI route

**Files:**
- Create: `src/app/api/social/ai/route.ts`
- Test: `src/app/api/social/ai/route.test.ts`

**Interfaces:**
- Consumes: `getSessionUser`, `isBootstrapAdmin`, `aiActionSchema`, `generateSocialAi`, `rateLimit`.
- Produces: `POST /api/social/ai` returning `{ result: AiOutput }`.

- [ ] **Step 1: Write the failing test**

```ts
// src/app/api/social/ai/route.test.ts
import { expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getSessionUser: async () => ({ id: "u1", emailVerified: true }),
  isBootstrapAdmin: async () => true,
}));
vi.mock("@/lib/social/ai/generate", () => ({
  generateSocialAi: async () => ({ hooks: ["a", "b", "c"] }),
}));

it("requires an admin session and same-origin JSON", async () => {
  const { POST } = await import("./route");
  const body = JSON.stringify({ action: "hooks", text: "sleep", platform: "x" });
  expect((await POST(new Request("http://x/api/social/ai", { method: "POST", body }))).status).toBe(403);
  expect((await POST(new Request("http://x/api/social/ai", {
    method: "POST", headers: { origin: "http://x", "content-type": "application/json" }, body,
  }))).status).toBe(200);
});

it("returns a clean error when the provider fails", async () => {
  vi.doMock("@/lib/social/ai/generate", () => ({
    generateSocialAi: async () => { throw Object.assign(new Error("Provider is down."), { status: 502 }); },
  }));
  vi.resetModules();
  const { POST } = await import("./route");
  const response = await POST(new Request("http://x/api/social/ai", {
    method: "POST", headers: { origin: "http://x", "content-type": "application/json" },
    body: JSON.stringify({ action: "hooks", text: "sleep", platform: "x" }),
  }));
  expect(response.status).toBe(502);
  expect(await response.json()).toMatchObject({ error: "AI is temporarily unavailable." });
});
```

(Set `BETTER_AUTH_URL=http://x` with `vi.stubEnv` in a `beforeEach` so the origin check is deterministic.)

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/app/api/social/ai/route.test.ts`
Expected: FAIL, cannot resolve `./route`.

- [ ] **Step 3: Implement**

Copy the shape of `src/app/api/editorial/suggestions/route.ts`: admin session (401/403), origin check (403 `"Start AI requests from the studio."`), JSON content type (415), `aiActionSchema` (400 `"Describe the content you want help with."`), `rateLimit(\`social-ai:${user.id}\`, 20)` (429 with `Retry-After`), then `json({ result: await generateSocialAi(input.data) })`. Map `AiCompletionError`/`AiReplyError` by status, everything else to a logged 503 `"AI is temporarily unavailable."`. Never include the provider's raw message.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/app/api/social/ai/route.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/social/ai
git commit -m "feat(social): add the admin AI action route"
```

---

## Task 8: Composer AI panel

**Files:**
- Create: `src/components/dashboard/social/ai-panel.tsx`
- Modify: `src/components/dashboard/social/composer.tsx`

**Interfaces:**
- Consumes: `POST /api/social/ai`, `clampToLimit`, `textLimit`.
- Produces: `<AiPanel platform={Platform} text={string} onApply={(patch: AiPatch) => void} />` with `AiPatch = { caption?: string; hooks?: string[]; thread?: string[]; slides?: { title: string; body: string }[]; hashtags?: string[] }`.

- [ ] **Step 1: Implement the panel**

Client component with action buttons (Hooks, Caption, Thread, Carousel, Hashtags, Variants), a busy state, disabled state when `text` is blank, an error line, and a result list where each suggestion has Apply and Dismiss. `onApply` sends only the chosen value; the panel clamps captions and hooks with `clampToLimit(value, textLimit(platform))` before applying and shows `"Shortened to fit <Platform>."` when it did.

- [ ] **Step 2: Wire it into the composer**

Render the panel above the per-channel editor for the active channel. Applying a caption writes the channel override; hooks append as selectable suggestions under the master text; thread parts replace the active channel content joined with `\n---\n`; carousel slides are stored in local state and shown as a read-only outline with a copy button (the studio publishes carousel media, not slide text, so the outline is a planning aid); hashtags append to the channel override.

- [ ] **Step 3: Verify**

Run: `bun run typecheck`
Expected: no new errors.
Manual: with an AI provider configured, open `/dashboard/social/new`, type a master caption, pick X, generate hooks and a caption, apply one, and confirm the override appears and is clamped to 280.

- [ ] **Step 4: Commit**

```bash
git add src/components/dashboard/social/ai-panel.tsx src/components/dashboard/social/composer.tsx
git commit -m "feat(social): add the composer AI panel"
```

---

## Task 9: Article SEO assistant

**Files:**
- Create: `src/components/dashboard/seo-assistant.tsx`
- Modify: `src/components/dashboard/post-editor.tsx`

**Interfaces:**
- Consumes: `POST /api/social/ai` with `{ action: "seo", title, body }`.
- Produces: `<SeoAssistant title={string} body={string} onApply={(fields: { seoTitle?: string; seoDescription?: string; slug?: string }) => void} />`.

- [ ] **Step 1: Implement the component**

Client component: a "Suggest SEO" button, busy state, error line, and the three suggested values with individual Apply buttons and length badges (title ≤ 60, description ≤ 155 shown as guidance). It sends plain text derived from the current title and the editor body (strip HTML before sending, max 20,000 characters), and never overwrites a field the user did not apply.

- [ ] **Step 2: Wire it into the editor**

Find the SEO title, description and slug fields in `post-editor.tsx` and render the assistant beside them, applying through the same state setters the form already uses. Keep every field editable.

- [ ] **Step 3: Verify**

Run: `bun run typecheck`
Expected: no new errors.
Manual: open an article in the dashboard editor, click Suggest SEO, apply the description only, and confirm the title and slug are unchanged.

- [ ] **Step 4: Commit**

```bash
git add src/components/dashboard/seo-assistant.tsx src/components/dashboard/post-editor.tsx
git commit -m "feat(articles): suggest SEO fields in the editor"
```

---

## Task 10: Repurpose a published article into social drafts

**Files:**
- Create: `src/lib/social/repurpose.ts`
- Modify: `src/lib/social/posts.ts` (`createPost` options gain `articleId`)
- Modify: `src/app/dashboard/social/actions.ts` (append `repurposeArticle`)
- Create: `src/components/dashboard/repurpose-button.tsx`
- Modify: `src/app/dashboard/articles/[id]/page.tsx`
- Test: `src/lib/social/repurpose.test.ts`

**Interfaces:**
- Produces: `articleToSocialDrafts(articleId: string, deps?: RepurposeDeps): Promise<{ postIds: string[] }>`; server action `repurposeArticle(id: string)`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/repurpose.test.ts
import { expect, it } from "vitest";
import { articleToSocialDrafts } from "./repurpose";

vi.mock("server-only", () => ({}));

const deps = {
  loadArticle: async () => ({ id: "art-1", title: "Sleep", content_html: "<p>Body</p>", status: "published" as const }),
  generate: async () => [{ platform: "x" as const, kind: "post" as const, content: "Hello" }],
  createPost: async () => ({ id: "p1" }),
};

it("creates one linked post per generated draft", async () => {
  const created: unknown[] = [];
  await articleToSocialDrafts("art-1", {
    ...deps,
    createPost: async (input, source, options) => { created.push([input, source, options]); return { id: "p1" }; },
  });
  expect(created).toEqual([[expect.objectContaining({ targets: [expect.objectContaining({ platform: "x" })] }), "article", { articleId: "art-1" }]]);
});

it("refuses an unpublished article", async () => {
  await expect(articleToSocialDrafts("art-1", { ...deps, loadArticle: async () => ({ ...(await deps.loadArticle()), status: "draft" as const }) }))
    .rejects.toThrow("Only a published article can become social posts.");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/repurpose.test.ts`
Expected: FAIL, cannot resolve `./repurpose`.

- [ ] **Step 3: Implement**

Extend `createPost`'s options to `{ idempotencyKey?: string; articleId?: string }` and write `article_id` when present. `articleToSocialDrafts` loads the article (via the article service), refuses non-published, strips the body to plain text (max 20,000), calls the AI `repurpose` action, groups drafts into one post per generated draft (or one post with multiple targets - choose one post per draft for independent scheduling) with `source: "article"` and the article id, and returns the ids. The action calls it after `requireAdmin()` and revalidates the calendar; the button on the article page shows a busy state and a link to the calendar.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/repurpose.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/repurpose.ts src/lib/social/repurpose.test.ts src/lib/social/posts.ts src/app/dashboard/social/actions.ts src/components/dashboard/repurpose-button.tsx src/app/dashboard/articles/[id]/page.tsx
git commit -m "feat(social): repurpose published articles into social drafts"
```

---

## Task 11: Expand a social post into an article draft

**Files:**
- Create: `src/lib/social/expand.ts`
- Modify: `src/app/dashboard/social/actions.ts` (append `expandSocialPost`)
- Modify: `src/components/dashboard/social/composer.tsx` (edit mode button)
- Test: `src/lib/social/expand.test.ts`

**Interfaces:**
- Produces: `socialPostToArticleDraft(postId: string, deps?: ExpandDeps): Promise<{ articleId: string }>`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/expand.test.ts
import { expect, it } from "vitest";
import { socialPostToArticleDraft } from "./expand";

vi.mock("server-only", () => ({}));

it("saves the AI expansion as a draft article", async () => {
  const saved: unknown[] = [];
  await socialPostToArticleDraft("p1", {
    loadPost: async () => ({ id: "p1", body: "Sleep and BP", targets: [] }),
    generate: async () => ({ title: "Sleep and blood pressure", excerpt: "What we know", contentHtml: "<p>Long</p>" }),
    saveArticle: async (input) => { saved.push(input); return { id: "a1", slug: "sleep-and-blood-pressure" }; },
  });
  expect(saved).toEqual([expect.objectContaining({ title: "Sleep and blood pressure", status: "draft", content_html: "<p>Long</p>" })]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/expand.test.ts`
Expected: FAIL, cannot resolve `./expand`.

- [ ] **Step 3: Implement**

`socialPostToArticleDraft` loads the post with its master body and target texts, calls the AI `expand` action, sanitizes the returned HTML with `sanitizeRich`, and saves through the article service as a draft. The action requires admin and redirects to `/dashboard/articles/{id}`. The composer shows "Expand into article" in edit mode and on success navigates to the new article.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/expand.test.ts`
Expected: PASS, 1 test.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/expand.ts src/lib/social/expand.test.ts src/app/dashboard/social/actions.ts src/components/dashboard/social/composer.tsx
git commit -m "feat(social): expand a social post into an article draft"
```

---

## Task 12: Ideas and library page

**Files:**
- Create: `src/app/dashboard/social/ideas/page.tsx`
- Create: `src/components/dashboard/social/ideas-manager.tsx`
- Modify: `src/app/dashboard/social/new/page.tsx` (read `?idea=` and prefill)
- Modify: `src/components/dashboard/social/composer.tsx` (`initialBody` prop)
- Test: covered by Task 4's `ideaToComposerText`; this task is UI.

**Interfaces:**
- Consumes: Task 4 ideas service/action, Task 5 library service.

- [ ] **Step 1: Implement the page**

Server component (`requireAdmin`) loading ideas, templates and hashtag sets; renders `<IdeasManager>` with three tabs. Ideas: create form (title, notes, platforms, tags), list with status and a "Use idea" button that calls the `useIdea` action and links to `/dashboard/social/new?idea=<id>`. Templates: create (name, kind, body, platforms), list with copy and delete. Hashtag sets: create (name, tags), list with copy and delete.

- [ ] **Step 2: Prefill the composer**

`new/page.tsx` reads `searchParams.idea` (a Promise in Next 16), loads the idea, and passes `initialBody={ideaToComposerText(idea)}` plus `initialPlatforms={idea.platforms}` to `<Composer>`. Extend `Composer` with optional `initialBody`/`initialPlatforms` props used only on mount.

- [ ] **Step 3: Verify**

Run: `bun run typecheck`
Expected: no new errors.
Manual: create an idea, click Use idea, and confirm the composer opens with the text and platforms selected.

- [ ] **Step 4: Commit**

```bash
git add src/app/dashboard/social/ideas src/components/dashboard/social/ideas-manager.tsx src/app/dashboard/social/new/page.tsx src/components/dashboard/social/composer.tsx
git commit -m "feat(social): manage ideas, templates and hashtag sets"
```

---

## Task 13: Keyword research in the composer

**Files:**
- Modify: `src/components/dashboard/social/ai-panel.tsx`
- Modify: `src/components/dashboard/social/composer.tsx`

**Interfaces:**
- Consumes: `<KeywordResearch selected={TargetKeyword | null} onSelect={(keyword) => void} />` from `src/components/dashboard/keyword-research.tsx` and its existing `/api/seo/keywords` backend.

- [ ] **Step 1: Implement**

Add a "Keywords" dialog button to the AI panel that renders the existing `KeywordResearch` component. The selected keyword is shown as a chip, appended to AI prompt context ("Target keyword: …"), and offered as a hashtag suggestion (normalized through `normalizeHashtags`). Do not modify the keyword API or its cache.

- [ ] **Step 2: Verify**

Run: `bun run typecheck`
Expected: no new errors.
Manual: open the dialog, pick Nigeria/English, research "sleep hygiene", select a keyword, generate hooks, and confirm the prompt chip shows it.

- [ ] **Step 3: Commit**

```bash
git add src/components/dashboard/social/ai-panel.tsx src/components/dashboard/social/composer.tsx
git commit -m "feat(social): research keywords inside the composer"
```

---

## Task 14: End-to-end smoke test and notes

**Files:**
- Create: `docs/superpowers/notes/2026-12-08-content-pipeline-smoke.md`

- [ ] **Step 1: Start a throwaway database and dev server**

Run: `POSTGRES_PASSWORD=smoke POSTGRES_PORT=55432 docker compose up -d postgres`, then `DATABASE_URL=postgres://olawole:smoke@127.0.0.1:55432/olawole bun run db:initialize` and `DATABASE_URL=... bun run dev`.
Expected: migration 0009 applies; the studio pages load for the admin.

- [ ] **Step 2: Exercise the pipeline**

Without a live AI provider, verify the non-AI half: create an idea, use it from the composer, save a template and a hashtag set, and check the ideas REST endpoint and MCP tools (`ideas_list`, `ideas_create`) with an API key created by `scripts/api-key.ts`. If an AI key is configured, also generate hooks, apply a caption, suggest SEO, repurpose a published article, and expand a post into an article. Record each result.

- [ ] **Step 3: Record and commit**

Write the table (check, command, result, pending owner). Pending owner includes anything requiring a live AI provider key. Commit only the notes file.

```bash
git add docs/superpowers/notes/2026-12-08-content-pipeline-smoke.md
git commit -m "docs(social): record the content pipeline smoke test"
```
