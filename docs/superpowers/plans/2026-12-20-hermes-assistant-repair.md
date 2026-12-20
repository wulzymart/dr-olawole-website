# Hermes Assistant Repair Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore authenticated, persistent, streamed dashboard conversations with Hermes.

**Architecture:** Keep the existing session and Runs API integration, adapting the gateway client to the real HTTP contract. Repair missing session associations in the conversation store and normalize SSE events at the server boundary before forwarding them to the existing chat.

**Tech stack:** Next.js 16.4.6 route handlers, TypeScript, Drizzle/PostgreSQL, Fetch/Web Streams, Vitest, Hermes Compose gateway.

**Spec:** `docs/superpowers/specs/2026-12-20-hermes-assistant-repair-design.md`

## Global constraints

- Read the installed Next.js route-handler and streaming guides before editing route code.
- Preserve existing conversation data, valid session mappings, Hermes data volumes and existing authentication, origin, stop, approval and idempotency controls.
- Keep credentials and raw upstream errors on the server. Use actionable, sanitized errors in the UI.
- Use the existing dependencies and dashboard layout.

## Review focus

- Stale saved key alongside an explicit Compose key. Use the environment key for both health and chat.
- A successful HTTP response with missing session/run ID or an HTML/non-JSON response. Report a safe gateway error before inserting an invalid mapping.
- Two requests repairing one missing session association. Both must converge on the same session.
- Anonymous SSE frames with `event` and `delta` JSON fields, plus comment frames and fragmented chunks. Normalize valid events and ignore comments.
- Stream closure before a terminal event. Report interruption and avoid storing a partial response as complete.

## Task 1 — Correct the gateway HTTP contract

**Files:** `src/lib/assistant/hermes.ts`, `src/lib/assistant/hermes.test.ts`, `src/lib/assistant/status.ts`, `src/lib/assistant/status.test.ts`, `src/components/dashboard/assistant/hermes-status.tsx`, `src/components/dashboard/assistant/assistant-shell.tsx`, `README.md`, `.env.example`.

**Interfaces:** Preserve `hermesConfig()`, `hermesHealth()`, `startRun(input)`, `runEvents(runId, signal?)`, `HermesError`, and extend `createHermesSession(title: string, requestedId?: string): Promise<{ id: string }>`.

- [x] Add regression tests asserting `createHermesSession("New conversation")` returns `{ id: "hs1" }` for `{ object: "hermes.session", session: { id: "hs1" } }`, supports the flat `{ id: "hs1" }` format, and rejects missing/invalid IDs with HTTP status 502. Assert positive `run_id` validation, authenticated `/v1/models` health with a valid data list, 401/403 mapping to unauthorized and malformed successful responses mapping to unreachable. Replace the saved-key precedence expectation with environment-key precedence and retain saved-key fallback.
- [x] Run `npm test -- src/lib/assistant/hermes.test.ts src/lib/assistant/status.test.ts` and confirm the new cases fail against the old implementation.
- [x] Implement response validation, environment-first key resolution, authenticated health validation and safe `HermesError` messages. Verify the run event response is `text/event-stream`. For requested session IDs, use `id` in the create body, and on 409 retrieve `/api/sessions/{id}` to confirm the exact session exists before returning it. Document configuration precedence and update setup/status copy.
- [x] Re-run the targeted tests and confirm they pass.
- [ ] Commit the gateway changes.

## Task 2 — Recover conversation mappings and expose actionable failures

**Files:** `src/lib/assistant/conversations.ts`, `src/lib/assistant/conversations.test.ts`, `src/app/api/assistant/conversations/route.ts`, `src/app/api/assistant/conversations/[id]/messages/route.ts`, `src/app/api/assistant/conversations/[id]/messages/route.test.ts`.

**Interfaces:** `ensureConversationSession(conversation: { id: string; title: string; hermes_session_id: string | null }): Promise<string>` returns an existing valid mapping or repairs a missing one. New and repaired sessions can use the deterministic requested ID `studio-${conversation.id}`. Preserve the existing `createConversation()` return shape.

- [x] Extend tests for a missing mapping, existing mapping, and concurrent deterministic recovery. A missing local conversation still returns 404; a conversation with no mapping gets repaired and the message uses the recovered session ID. Failed gateway recovery must not start a run or discard history. Assert sanitized `HermesError` messages and status reach the client, while unrecognized exceptions return the generic unavailable message.
- [x] Run `npm test -- src/lib/assistant/conversations.test.ts 'src/app/api/assistant/conversations/[id]/messages/route.test.ts'` and confirm regression failures.
- [x] Implement `ensureConversationSession`, conditionally updating a null mapping and reading the resulting mapping to converge on any concurrently stored ID. Existing nonempty mappings are returned immediately. Use it in the send route after authorization and idempotency checks, before starting a run. Ensure newly-created sessions have validated IDs. Return only the safe message from actual `HermesError` instances; keep generic errors for other failures.
- [x] Re-run targeted tests and confirm they pass.
- [ ] Commit conversation recovery and error handling.

## Task 3 — Normalize the Hermes stream and persist completed replies

**Files:** `src/lib/assistant/events.ts`, `src/lib/assistant/events.test.ts`, `src/app/api/assistant/conversations/[id]/messages/route.ts`, `src/app/api/assistant/conversations/[id]/messages/route.test.ts`.

**Interfaces:** Preserve `normalizeHermesEvent(event: { event: string; data: unknown }): UiEvent | null` and the existing `UiEvent` browser contract.

- [x] Add tests for unnamed frames with `data: {"event":"message.delta","delta":"Hello"}`, `message.interim`, `tool.started`, `tool.completed`, `approval.request`, and `run.completed`. Assert the route forwards normalized text/tool/approval events from the real wire format, persists exactly one canonical final answer before completion, and supports the existing named-frame format. Include fragmented frames, comment keepalives, and a close without a terminal event, which must emit an error without persisting partial text.
- [x] Run `npm test -- src/lib/assistant/events.test.ts 'src/app/api/assistant/conversations/[id]/messages/route.test.ts'` and confirm the new tests fail.
- [x] Use the JSON payload's event name when the SSE frame uses the default `message` name, prefer `delta` for message deltas with legacy `text` fallback, and preserve the other UI event mappings. Emit a sanitized error if a stream ends without completion or another terminal event. Preserve the existing completion-only persistence and abort behavior.
- [x] Re-run targeted tests and confirm they pass.
- [ ] Commit SSE repair.

## Task 4 — Verify the whole assistant flow

- [x] Run `npm test -- src/lib/assistant src/components/dashboard/assistant src/app/api/assistant` and `npm run typecheck`. Investigate failures and record any pre-existing typecheck issue.
- [x] Where a gateway is accessible, check `/v1/models` with correct and incorrect credentials without exposing keys. Exercise session creation, a streamed run, its terminal event, and a follow-up in that same session with safe test prompts. Verify a second session works independently.
- [ ] Where an authenticated website deployment is accessible, create a conversation, send two messages, refresh the page, create another conversation, inspect errors and verify stop/approval controls using safe actions. Record the observed results and any boundary that prevents live verification. Keep the existing data volumes intact.

## Verification results

- Assistant tests passed (52 tests in 11 files).
- Full test suite passed (1,078 tests in 144 files, with 30 skipped). `npm run typecheck` exited successfully.
- The actual locally cached `nousresearch/hermes-agent:stable` image passed an isolated Compose smoke test using the website TypeScript gateway client and a synthetic model provider. Valid and invalid key results matched expectations. Two independent sessions were created and repeated creation of the same session ID succeeded. All three runs completed with streamed text. The follow-up used the first turn’s history and the independent run had no conversation history from the first session. The disposable service and volume were removed after the test.
- The independent review found and prompted fixes for the generation-fenced approval ID, the gateway title-length limit and database save failures. An interrupted run now displays an actionable error.
- The deployed website and configured production model provider were unavailable from the local environment. Authenticated browser verification remains deployment-side.

The work was performed in the shared checkout. Commits were consolidated because writing Git metadata requires separate permission in this environment.
