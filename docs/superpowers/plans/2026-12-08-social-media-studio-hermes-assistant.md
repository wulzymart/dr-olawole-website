# Hermes Assistant Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An in-dashboard AI assistant whose agent runtime is the owner's Hermes Agent gateway: persisted conversations, streamed replies with tool progress, approvals and stop, brand voice, quick actions, and setup/health on the Developer page.

**Architecture:** The Next.js server is a thin client of Hermes' OpenAI-compatible API server (`hermes gateway`, default `http://127.0.0.1:8642`, bearer key). Browser chat requests hit admin-only proxy routes; the server creates/reuses a Hermes session, starts a run, and pipes normalized SSE events back. Hermes acts on the studio through the MCP server built in Plan 2. Conversations and messages are persisted in Postgres; the gateway key never reaches the browser.

**Tech Stack:** Next.js 16.4.6, React 19.3, TypeScript 5, Zod 4, Drizzle ORM 0.45.4 on PostgreSQL, Vitest 5, Hermes Agent API server (Runs/Sessions API, SSE), existing studio MCP.

**Spec:** `docs/superpowers/specs/2026-12-07-social-media-content-studio-design.md`

## Global Constraints

- Single administrator, no multi-tenancy. Every assistant page, server action and proxy route requires the admin session (`getSessionUser` + `isBootstrapAdmin`, like `src/app/api/editorial/suggestions/route.ts`).
- Next.js 16.4.6 has breaking changes. Read the relevant guide in `node_modules/next/dist/docs/` before writing streaming route handlers.
- The Hermes API key lives in `integration_secrets` as `hermes_api_key`; `HERMES_GATEWAY_URL` (default `http://127.0.0.1:8642`) and `HERMES_MODEL` (default `hermes-agent`) come from the environment. The key never reaches the browser or a log.
- The gateway API server has terminal-level tools. Bind it to loopback/private networking; the app only reaches it server-to-server.
- AI text is appended to persisted messages only from the final `run.completed` output; partial deltas are UI-only.
- Destructive assistant actions require an approval card backed by Hermes' approval endpoint.
- Store timestamps UTC; display in `site_settings.timezone`.
- Tests: `bunx vitest run <path>`. Typecheck: `bun run typecheck`. Lint: `bun run lint`. Build: `bun run build`.
- Server-only modules start with `import "server-only";` and tests mock it with `vi.mock("server-only", () => ({}))`.

## Review Focus

1. **Gateway key leakage.** The key exists only in server modules; no client component, response body or log carries it. Pinned by the client tests in Task 3 and the route tests in Task 6.
2. **SSE parsing robustness.** Keepalive comment lines, multi-line `data:`, split chunks across reads, and unknown events must not crash or stall the stream. Pinned by the parser tests in Task 4.
3. **Replayed messages.** A network retry of one user message must not start two runs. Pinned by the idempotency test in Task 6.
4. **Approval bypass.** A run waiting for approval must not proceed without an explicit decision from the UI. Pinned by the approval route test in Task 6.
5. **Gateway unreachable.** The assistant page shows a clear setup state and never leaves the user with a spinner. Pinned by the health mapping test in Task 3 and the route test in Task 6.

---

## Task 1: Assistant conversation tables

**Files:**
- Modify: `src/lib/db/schema.ts`
- Generate: `drizzle/0010_*.sql`

**Interfaces:**
- Produces: Drizzle tables `assistantConversations`, `assistantMessages`.

- [ ] **Step 1: Add the tables**

Following the file's existing style:
- `assistant_conversations`: `id uuid pk defaultRandom`, `title text not null default 'New conversation'`, `hermes_session_id text`, `hermes_session_key text not null unique`, `model text`, `archived boolean not null default false`, `created_at`, `updated_at`.
- `assistant_messages`: `id uuid pk defaultRandom`, `conversation_id uuid not null references assistant_conversations(id) on delete cascade`, `role text not null` (check: user, assistant, system, tool), `content text not null default ''`, `parts jsonb not null default '[]'`, `hermes_run_id text`, `idempotency_key text unique`, `created_at`. Index `(conversation_id, created_at)`.

- [ ] **Step 2: Generate the migration**

Run: `bun run db:generate`
Expected: a new SQL file under `drizzle/`. Review and commit it.

- [ ] **Step 3: Commit**

```bash
git add src/lib/db/schema.ts drizzle/
git commit -m "feat(assistant): add conversation and message tables"
```

---

## Task 2: Brand voice and assistant instructions

**Files:**
- Create: `src/lib/assistant/brand-voice.ts`
- Modify: `src/lib/secrets-meta.ts` (add `hermes_api_key`)
- Test: `src/lib/assistant/brand-voice.test.ts`

**Interfaces:**
- Consumes: `appConfig` (key/value table), `getDb`.
- Produces: `MAX_BRAND_VOICE = 4000`; `getBrandVoice(): Promise<string>`; `setBrandVoice(value: string): Promise<void>` storing under `app_config` key `assistant_brand_voice`; `brandVoiceInstructions(voice: string): string`; `assistantInstructions(voice: string, today: string): string`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/assistant/brand-voice.test.ts
import { expect, it } from "vitest";
import { assistantInstructions, brandVoiceInstructions } from "./brand-voice";

vi.mock("server-only", () => ({}));

it("adds the brand voice when present", () => {
  expect(brandVoiceInstructions("Warm, direct, first person."))
    .toBe("Write in the owner's brand voice: Warm, direct, first person.");
  expect(brandVoiceInstructions("   ")).toBe("");
});

it("builds the assistant instructions", () => {
  const text = assistantInstructions("Warm and direct.", "2026-12-08");
  expect(text).toContain("content assistant for a medical practice");
  expect(text).toContain("Warm and direct.");
  expect(text).toContain("2026-12-08");
  expect(text).toContain("studio MCP tools");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/assistant/brand-voice.test.ts`
Expected: FAIL, cannot resolve `./brand-voice`.

- [ ] **Step 3: Implement**

`brand-voice.ts` (server-only): `getBrandVoice` selects the `app_config` row and returns `value` or `""`; `setBrandVoice` trims, caps at 4000, and upserts (delete when empty). `brandVoiceInstructions` returns the exact sentence in the test for non-empty trimmed input, else `""`. `assistantInstructions` returns: "You are the content assistant for a medical practice owned by one doctor. Today is <today>. You can use the studio MCP tools to read and change the content calendar and articles. Ask before deleting or publishing anything. Never invent medical claims." plus the brand voice sentence when present.

Add `hermes_api_key: { label: "Hermes API key", group: "assistant", placeholder: "API_SERVER_KEY from ~/.hermes/.env" }` to `SECRET_KEYS`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/assistant/brand-voice.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/assistant src/lib/secrets-meta.ts
git commit -m "feat(assistant): add brand voice and assistant instructions"
```

---

## Task 3: Hermes gateway client

**Files:**
- Create: `src/lib/assistant/hermes.ts`
- Test: `src/lib/assistant/hermes.test.ts`

**Interfaces:**
- Consumes: `getSecret` (`hermes_api_key`), `HERMES_GATEWAY_URL`, `HERMES_MODEL`.
- Produces: `HermesError` with `status`; `hermesConfig(): Promise<{ url: string; key: string; model: string }>`; `hermesRequest<T>(path: string, init?: RequestInit): Promise<T>`; `hermesHealth(): Promise<"ok" | "unreachable" | "unauthorized">`; `createHermesSession(title: string): Promise<{ id: string }>`; `startRun(input: { input: string; sessionId: string; instructions: string; idempotencyKey?: string }): Promise<{ runId: string }>`; `runEvents(runId: string, signal?: AbortSignal): Promise<Response>`; `stopRun(runId: string): Promise<void>`; `approveRun(runId: string, decision: { requestId: string; executionGeneration: number; choice: "once" | "deny" }): Promise<void>`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/assistant/hermes.test.ts
import { afterEach, expect, it, vi } from "vitest";
import { startRun } from "./hermes";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/secrets", () => ({ getSecret: async () => "fixture" }));

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("creates a run with the session, instructions and an idempotency key", async () => {
  vi.stubEnv("HERMES_GATEWAY_URL", "http://hermes.example");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("http://hermes.example/v1/runs");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer fixture");
    expect(JSON.parse(String(init.body))).toMatchObject({ input: "Hello", session_id: "s1", instructions: "brand" });
    expect(new Headers(init.headers).get("idempotency-key")).toBe("msg-1");
    return Response.json({ run_id: "r1", status: "started" });
  }));
  await expect(startRun({ input: "Hello", sessionId: "s1", instructions: "brand", idempotencyKey: "msg-1" }))
    .resolves.toEqual({ runId: "r1" });
});

it("maps health states", async () => {
  vi.stubEnv("HERMES_GATEWAY_URL", "http://hermes.example");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
  await expect((await import("./hermes")).hermesHealth()).resolves.toBe("unauthorized");
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
  await expect((await import("./hermes")).hermesHealth()).resolves.toBe("unreachable");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: "ok" })));
  await expect((await import("./hermes")).hermesHealth()).resolves.toBe("ok");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/assistant/hermes.test.ts`
Expected: FAIL, cannot resolve `./hermes`.

- [ ] **Step 3: Implement**

`hermes.ts` (server-only): `hermesConfig` reads the env with defaults and `getSecret("hermes_api_key")`; when the key is missing throw `HermesError("The Hermes gateway key is not configured. Add it on the Developer page.", 503)`. All requests go through `hermesRequest` with `Authorization: Bearer`, JSON content type, `AbortSignal.timeout(15_000)` for non-stream calls and no-store caching; `5xx`/network map to 502, `401/403` to 401, `404` to 404. `hermesHealth` probes `GET /health` with a short timeout and returns the three states without throwing. `runEvents` calls `GET /v1/runs/{id}/events` with `Accept: text/event-stream` and returns the raw Response (the route pipes its body). Never include the key in an error message.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/assistant/hermes.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/assistant/hermes.ts src/lib/assistant/hermes.test.ts
git commit -m "feat(assistant): add the Hermes gateway client"
```

---

## Task 4: SSE frame parser and event normalizer

**Files:**
- Create: `src/lib/assistant/sse.ts`
- Create: `src/lib/assistant/events.ts`
- Test: `src/lib/assistant/sse.test.ts`
- Test: `src/lib/assistant/events.test.ts`

**Interfaces:**
- Produces: `parseSseFrame(frame: string): { event: string; data: unknown } | null`; `sseFrames(chunks: string[]): string[]` (buffers partial frames); `UiEvent` union; `normalizeHermesEvent(event: { event: string; data: unknown }): UiEvent | null`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/assistant/sse.test.ts
import { expect, it } from "vitest";
import { parseSseFrame, sseFrames } from "./sse";

it("ignores keepalive comments and parses named events", () => {
  expect(parseSseFrame(": keepalive")).toBeNull();
  expect(parseSseFrame("event: message.delta\ndata: {\"text\":\"Hi\"}"))
    .toEqual({ event: "message.delta", data: { text: "Hi" } });
  expect(parseSseFrame("data: not json")).toEqual({ event: "message", data: "not json" });
});

it("reassembles frames split across chunks", () => {
  expect(sseFrames(["event: a\nda", "ta: {\"n\":1}\n\n", "event: b\ndata: {}\n\n"]))
    .toEqual(["event: a\ndata: {\"n\":1}", "event: b\ndata: {}"]);
});
```

```ts
// src/lib/assistant/events.test.ts
import { expect, it } from "vitest";
import { normalizeHermesEvent } from "./events";

it("normalizes the events the UI renders", () => {
  expect(normalizeHermesEvent({ event: "message.delta", data: { text: "Hi" } })).toEqual({ type: "text", text: "Hi" });
  expect(normalizeHermesEvent({ event: "message.interim", data: { text: "checking" } })).toEqual({ type: "interim", text: "checking" });
  expect(normalizeHermesEvent({ event: "tool.started", data: { tool: "terminal", preview: "ls" } }))
    .toEqual({ type: "tool", phase: "started", tool: "terminal", preview: "ls" });
  expect(normalizeHermesEvent({ event: "tool.completed", data: { tool: "terminal", error: true } }))
    .toEqual({ type: "tool", phase: "completed", tool: "terminal", error: true });
  expect(normalizeHermesEvent({ event: "run.completed", data: { output: "Done." } })).toEqual({ type: "done", status: "completed", output: "Done." });
  expect(normalizeHermesEvent({ event: "run.failed", data: {} })).toEqual({ type: "done", status: "failed" });
  expect(normalizeHermesEvent({ event: "approval.request", data: { request_id: "req1", execution_generation: 3, prompt: "Run terminal?" } }))
    .toEqual({ type: "approval", requestId: "req1", executionGeneration: 3, prompt: "Run terminal?" });
});

it("drops unknown events", () => {
  expect(normalizeHermesEvent({ event: "heartbeat", data: {} })).toBeNull();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bunx vitest run src/lib/assistant/sse.test.ts src/lib/assistant/events.test.ts`
Expected: FAIL, cannot resolve the modules.

- [ ] **Step 3: Implement**

`sse.ts`: split input on blank lines (`\n\n`), keep the trailing partial in `sseFrames`; within a frame, ignore lines starting with `:`, take `event:` (default `"message"`) and join multiple `data:` lines with `\n`; JSON-parse the data and fall back to the raw string. `events.ts` defines `UiEvent` (`text`, `interim`, `tool`, `approval`, `done`, `error`) and the normalization table above, with `approval.request` mapping to `{ type: "approval", requestId, executionGeneration, prompt }` (reading `request_id`, `execution_generation`, `prompt` from the event data) and `run.interrupted`/`run.cancelled` mapping to `done` with their status. Unknown events return null. Never include the gateway key.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/lib/assistant/sse.test.ts src/lib/assistant/events.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/assistant/sse.ts src/lib/assistant/events.ts src/lib/assistant/sse.test.ts src/lib/assistant/events.test.ts
git commit -m "feat(assistant): parse and normalize Hermes stream events"
```

---

## Task 5: Conversation service

**Files:**
- Create: `src/lib/assistant/conversations.ts`
- Test: `src/lib/assistant/conversations.test.ts`

**Interfaces:**
- Consumes: `assistantConversations`, `assistantMessages`, `createHermesSession`.
- Produces: `memoryKey(conversationId: string): string` (`studio:assistant:<id>`); `titleFrom(text: string): string` (first 60 chars, single line, fallback "New conversation"); `createConversation(deps?): Promise<{ id: string; hermesSessionId: string }>`; `appendMessage(input: { conversationId; role; content; parts?; runId? }): Promise<{ id: string }>`; `listConversations()`; `getConversation(id)`; `conversationMessages(id)`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/assistant/conversations.test.ts
import { expect, it } from "vitest";
import { createConversation, memoryKey, titleFrom } from "./conversations";

vi.mock("server-only", () => ({}));

it("builds a stable memory key and a title", () => {
  expect(memoryKey("abc")).toBe("studio:assistant:abc");
  expect(titleFrom("  Plan my week\nwith sleep posts  ")).toBe("Plan my week with sleep posts");
  expect(titleFrom("")).toBe("New conversation");
});

it("creates a Hermes session and stores the mapping", async () => {
  let inserted: Record<string, unknown> | undefined;
  const result = await createConversation({
    newId: () => "c1",
    createSession: async (title) => { expect(title).toBe("New conversation"); return { id: "hs1" }; },
    insert: async (row) => { inserted = row; return { id: "c1" }; },
  });
  expect(result).toEqual({ id: "c1", hermesSessionId: "hs1" });
  expect(inserted).toMatchObject({ hermes_session_id: "hs1", hermes_session_key: "studio:assistant:c1" });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/assistant/conversations.test.ts`
Expected: FAIL, cannot resolve `./conversations`.

- [ ] **Step 3: Implement**

`conversations.ts` (server-only): the pure helpers above plus thin Drizzle wrappers, with an injectable `newId` defaulting to `crypto.randomUUID`. `createConversation` generates the UUID first (so the memory key is known), calls `createHermesSession("New conversation")`, inserts the row with `hermes_session_id` and `hermes_session_key: memoryKey(id)`, and returns both. Defaults use the real DB and gateway; the test injects `newId`/`createSession`/`insert`. `appendMessage` inserts and touches the conversation's `updated_at`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/assistant/conversations.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/assistant/conversations.ts src/lib/assistant/conversations.test.ts
git commit -m "feat(assistant): persist conversations and messages"
```

---

## Task 6: Assistant proxy routes

**Files:**
- Create: `src/app/api/assistant/health/route.ts`
- Create: `src/app/api/assistant/conversations/route.ts`
- Create: `src/app/api/assistant/conversations/[id]/messages/route.ts`
- Create: `src/app/api/assistant/runs/[runId]/stop/route.ts`
- Create: `src/app/api/assistant/runs/[runId]/approval/route.ts`
- Test: `src/app/api/assistant/conversations/[id]/messages/route.test.ts`
- Test: `src/app/api/assistant/runs/[runId]/approval/route.test.ts`

**Interfaces:**
- Consumes: `getSessionUser`, `isBootstrapAdmin`, Tasks 2-5.
- Produces: `GET /api/assistant/health` → `{ status: "ok" | "unreachable" | "unauthorized", url: string, model: string }`; `POST /api/assistant/conversations` → `{ id, hermesSessionId }`; `POST /api/assistant/conversations/{id}/messages` (SSE stream); `POST /api/assistant/runs/{runId}/stop`; `POST /api/assistant/runs/{runId}/approval`.

- [ ] **Step 1: Write the failing tests**

```ts
// src/app/api/assistant/runs/[runId]/approval/route.test.ts
import { expect, it, vi } from "vitest";

const { approveRun } = vi.hoisted(() => ({ approveRun: vi.fn(async () => {}) }));
vi.mock("@/lib/auth", () => ({
  getSessionUser: async () => ({ id: "u1", emailVerified: true }),
  isBootstrapAdmin: async () => true,
}));
vi.mock("@/lib/assistant/hermes", () => ({ approveRun }));

it("forwards an explicit approval decision", async () => {
  const { POST } = await import("./route");
  const response = await POST(new Request("http://x/api/assistant/runs/r1/approval", {
    method: "POST",
    headers: { origin: "http://x", "content-type": "application/json" },
    body: JSON.stringify({ requestId: "req1", executionGeneration: 3, choice: "once" }),
  }), { params: Promise.resolve({ runId: "r1" }) });
  expect(response.status).toBe(204);
  expect(approveRun).toHaveBeenCalledWith("r1", { requestId: "req1", executionGeneration: 3, choice: "once" });
});

it("rejects a malformed decision", async () => {
  approveRun.mockClear();
  const { POST } = await import("./route");
  const response = await POST(new Request("http://x/api/assistant/runs/r1/approval", {
    method: "POST", headers: { origin: "http://x", "content-type": "application/json" },
    body: JSON.stringify({ requestId: "", executionGeneration: 0, choice: "maybe" }),
  }), { params: Promise.resolve({ runId: "r1" }) });
  expect(response.status).toBe(400);
  expect(approveRun).not.toHaveBeenCalled();
});
```

For the messages route test, mock `startRun`/`runEvents` and the conversation service, assert 401 without a session, 404 for an unknown conversation, and that the response is `text/event-stream` piping a fake `ReadableStream` of normalized frames.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bunx vitest run src/app/api/assistant`
Expected: FAIL, cannot resolve the routes.

- [ ] **Step 3: Implement**

Mirror `src/app/api/editorial/suggestions/route.ts` for the admin check (401/403). All routes require same-origin POST for mutations and JSON content type where a body exists.

The messages route: validate `{ text: string 1..8000, idempotencyKey?: uuid }`; load the conversation and its Hermes session (404 when missing); persist the user message first; call `startRun` with `instructions: assistantInstructions(await getBrandVoice(), today)`, `sessionId`, `idempotencyKey`; store the run id on the message; call `runEvents`; return `new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "Connection": "keep-alive", "X-Accel-Buffering": "no" } })` where the stream is a `TransformStream` that parses upstream frames with `sseFrames`/`parseSseFrame`, emits `data: <JSON UiEvent>\n\n` for normalized events, accumulates the final `run.completed` output, persists the assistant message when the stream closes, and cancels the upstream on client abort. A repeated `idempotencyKey` (looked up in `assistant_messages.idempotency_key`) returns 409 with the existing run id instead of starting a second run.

The approval route validates `{ requestId: 1..200, executionGeneration: int >= 1, choice: "once" | "deny" }`, calls `approveRun`, and returns 204. The stop route calls `stopRun` and returns 204. Never surface raw gateway errors (map `HermesError` status and a generic message).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/app/api/assistant`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/assistant
git commit -m "feat(assistant): proxy chat, health, stop and approvals"
```

---

## Task 7: Assistant page shell and conversation list

**Files:**
- Create: `src/app/dashboard/assistant/page.tsx`
- Create: `src/components/dashboard/assistant/assistant-shell.tsx`
- Create: `src/components/dashboard/assistant/conversation-list.tsx`

**Interfaces:**
- Consumes: Task 5 `listConversations`, `getConversation`, `conversationMessages`; Task 6 health route.
- Produces: `<AssistantShell conversations={...} initial={...} health={...} />`.

- [ ] **Step 1: Implement the page**

Server component (`requireAdmin`) that checks `hermesHealth()`, loads the conversation list, and loads the selected conversation (`?conversation=<uuid>`, awaited `searchParams`) with its messages. When health is not `ok`, render a setup card explaining the three steps (run `hermes gateway`, save the API key on the Developer page, register `/api/mcp` with Hermes) instead of the chat, with a link to the Developer page.

- [ ] **Step 2: Implement the shell and list**

`assistant-shell.tsx` is a client component with the conversation list on the left (new conversation button, titles, active state, archive action) and the chat area on the right. `conversation-list.tsx` renders the list. No streaming yet (Task 8).

- [ ] **Step 3: Verify**

Run: `bun run typecheck`
Expected: no new errors.
Manual: `/dashboard/assistant` with no gateway shows the setup card; with a stub gateway health it shows the empty chat.

- [ ] **Step 4: Commit**

```bash
git add src/app/dashboard/assistant src/components/dashboard/assistant
git commit -m "feat(assistant): add the assistant page shell"
```

---

## Task 8: Streaming chat with tool progress and stop

**Files:**
- Create: `src/components/dashboard/assistant/chat.tsx`
- Create: `src/components/dashboard/assistant/tool-progress.tsx`
- Modify: `src/components/dashboard/assistant/assistant-shell.tsx`

**Interfaces:**
- Consumes: Task 6 messages route, Task 4 `UiEvent`.
- Produces: `<Chat conversationId={string} messages={Message[]} />`.

- [ ] **Step 1: Implement the chat**

Client component: transcript of persisted messages, textarea with Enter to send / Shift+Enter for a newline, a streaming assistant bubble fed by the SSE `UiEvent`s (`text` appends, `interim` renders dimmed, `tool` renders a `<ToolProgress>` row, `done` finalizes and reloads the conversation), an inline error row, and a Stop button that calls the stop route and aborts the fetch. Disable send while streaming. Auto-scroll only when the user is near the bottom.

- [ ] **Step 2: Verify**

Run: `bun run typecheck`
Expected: no new errors.
Manual: point at a stub gateway (or the real one if available), send a message, watch text stream, run a tool, stop mid-run, and confirm the conversation reloads with the final answer persisted.

- [ ] **Step 3: Commit**

```bash
git add src/components/dashboard/assistant
git commit -m "feat(assistant): stream replies with tool progress and stop"
```

---

## Task 9: Approval cards

**Files:**
- Create: `src/components/dashboard/assistant/approval-card.tsx`
- Modify: `src/components/dashboard/assistant/chat.tsx`

**Interfaces:**
- Consumes: Task 6 approval route, `UiEvent` `{ type: "approval" }`.
- Produces: `<ApprovalCard runId requestId prompt onDecide />`.

- [ ] **Step 1: Implement**

The chat keeps the latest `approval` event per run and renders an `ApprovalCard` with Allow once / Deny buttons, a busy state and the prompt text. Deciding calls the approval route with `{ requestId, executionGeneration, choice }` (the event carries the generation) and disables the card. A failed request shows the error and re-enables it. Never auto-approve.

- [ ] **Step 2: Verify**

Run: `bun run typecheck`
Expected: no new errors.
Manual: with a gateway whose MCP trust gate asks for approval, trigger a write tool from chat, click Allow once, and confirm the tool runs; repeat and click Deny.

- [ ] **Step 3: Commit**

```bash
git add src/components/dashboard/assistant
git commit -m "feat(assistant): approve or deny gated tool calls"
```

---

## Task 10: Brand voice editor, quick actions and send-to-composer

**Files:**
- Create: `src/components/dashboard/assistant/brand-voice-dialog.tsx`
- Create: `src/components/dashboard/assistant/quick-actions.tsx`
- Create: `src/lib/assistant/quick-actions.ts`
- Create: `src/app/dashboard/assistant/actions.ts`
- Modify: `src/app/dashboard/assistant/page.tsx`
- Modify: `src/app/dashboard/social/new/page.tsx` (accept `?body=`)
- Test: `src/lib/assistant/quick-actions.test.ts`

**Interfaces:**
- Produces: `QUICK_ACTIONS` and `quickActionPrompt(id): string`; a `saveBrandVoice` server action in `src/app/dashboard/assistant/actions.ts`; the composer's `?body=` prefill.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/assistant/quick-actions.test.ts
import { expect, it } from "vitest";
import { QUICK_ACTIONS, quickActionPrompt } from "./quick-actions";

it("maps every quick action to a prompt", () => {
  expect(QUICK_ACTIONS.map((action) => action.id)).toEqual(["plan-week", "article-to-posts", "what-worked", "draft-post"]);
  expect(quickActionPrompt("plan-week")).toContain("content calendar");
  expect(() => quickActionPrompt("nope" as never)).toThrow();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/assistant/quick-actions.test.ts`
Expected: FAIL, cannot resolve `./quick-actions`.

- [ ] **Step 3: Implement**

`quick-actions.ts` (client-safe) exports the four actions with labels and prompts: plan my week from the calendar, turn an article into posts, what performed well (it will say analytics are unavailable until that plan lands), and draft a post about a topic. The quick-action buttons send the prompt as the next chat message. The brand voice dialog is a textarea (max 4000) saving through `saveBrandVoice`, shown in the assistant header. The composer's `new/page.tsx` accepts `?body=` alongside `?idea=` and passes it as `initialBody`. An assistant "Send to composer" action on an assistant message navigates to `/dashboard/social/new?body=<encoded first 4000 chars>`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/assistant/quick-actions.test.ts`
Expected: PASS, 1 test.
Run: `bun run typecheck`
Expected: no new errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/assistant/quick-actions.ts src/lib/assistant/quick-actions.test.ts src/components/dashboard/assistant src/app/dashboard/assistant src/app/dashboard/social/new/page.tsx
git commit -m "feat(assistant): add brand voice, quick actions and send-to-composer"
```

---

## Task 11: Developer page assistant setup

**Files:**
- Modify: `src/app/dashboard/social/developer/page.tsx`
- Create: `src/components/dashboard/assistant/hermes-status.tsx`
- Test: `src/lib/assistant/status.ts`
- Test: `src/lib/assistant/status.test.ts`

**Interfaces:**
- Produces: `hermesStatusCopy(status: "ok" | "unreachable" | "unauthorized"): { label: string; hint: string }`; a Developer page card showing the gateway URL, model, status, the MCP endpoint, and a short setup checklist.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/assistant/status.test.ts
import { expect, it } from "vitest";
import { hermesStatusCopy } from "./status";

it("explains each gateway state", () => {
  expect(hermesStatusCopy("ok").label).toBe("Gateway connected");
  expect(hermesStatusCopy("unreachable").hint).toContain("hermes gateway");
  expect(hermesStatusCopy("unauthorized").hint).toContain("API key");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/assistant/status.test.ts`
Expected: FAIL, cannot resolve `./status`.

- [ ] **Step 3: Implement**

`status.ts` (client-safe) maps the three health states to a label and an actionable hint. The Developer page card (server-rendered, calling `hermesHealth()` with a short timeout) shows the URL from `HERMES_GATEWAY_URL`, the model, the status copy, a link to `/dashboard/assistant`, the MCP endpoint with a note to register it in Hermes' MCP settings, and a line pointing at Hermes' API-server docs. Never render the API key.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/assistant/status.test.ts`
Expected: PASS, 1 test.

- [ ] **Step 5: Commit**

```bash
git add src/lib/assistant/status.ts src/lib/assistant/status.test.ts src/components/dashboard/assistant/hermes-status.tsx src/app/dashboard/social/developer/page.tsx
git commit -m "feat(assistant): show Hermes setup and health on the developer page"
```

---

## Task 12: Smoke test and notes

**Files:**
- Create: `docs/superpowers/notes/2026-12-09-hermes-assistant-smoke.md`

- [ ] **Step 1: Run the unit suite**

Run: `bun run test` and `bun run typecheck`.
Expected: the suite passes; typecheck shows only the known pre-existing errors.

- [ ] **Step 2: Exercise what is possible**

Start the dev server with a throwaway database (see the Plan 3 smoke notes for the Postgres 55432 recipe) and check `/dashboard/assistant` renders the setup card when no gateway is reachable, and that `/api/assistant/health` returns `{ status: "unreachable" }`. Do NOT register with a live Hermes gateway or send real messages.

- [ ] **Step 3: Record and commit**

Write the table (check, command, result, pending owner). Pending owner includes: running `hermes gateway`, registering `/api/mcp`, a live streamed conversation, tool progress, approval and stop, and the brand-voice round trip. Commit only the notes file.

```bash
git add docs/superpowers/notes/2026-12-09-hermes-assistant-smoke.md
git commit -m "docs(assistant): record the Hermes assistant smoke test"
```
