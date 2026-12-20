# Website assistant connection repair

## Intent

Hermes works in its own interface, but the website assistant reports “The assistant is temporarily unavailable.” Restore working conversations in `/dashboard/assistant` against the same configured Hermes gateway, including streamed answers and conversation continuity.

## Findings

The installed Hermes source exposes the session and Runs APIs the website already uses. Three contract mismatches can explain the reported failure.

- `POST /api/sessions` returns a session under `session`, while the website expects the ID at the top level. A successful upstream request can therefore leave a website conversation without a usable Hermes session ID.
- `GET /v1/runs/{id}/events` sends JSON SSE payloads with the event name in `event` and text deltas in `delta`. The website expects named SSE frames and a `text` field, so it can discard the actual reply and terminal events.
- `/health` is unauthenticated. The current health probe can show a connected gateway even when the API key used for chat would be rejected.

The implementation must also account for a stored dashboard key overriding the shared Compose credential and for existing conversation records created during the failure. The running VPS gateway version and authenticated website flow still need verification.

## Approaches

- Repair the current session and Runs API integration (selected). Adapt the gateway client and SSE normalization to the actual contract and reuse the existing chat, persistence, tool events, approvals and stop controls. This is the smallest change that addresses the identified failures.
- Adopt the native session chat streaming API. This would use Hermes's session-specific streaming endpoint, with wider changes to the run lifecycle, cancellation, approvals and event handling. The existing Runs API supports the required functionality.

## Design

- Probe an authenticated API endpoint such as `/v1/models` to distinguish an accepted key from missing credentials, rejected credentials or unreachable service. Treat invalid upstream responses as failures.
- Prefer the explicitly configured `HERMES_API_KEY` when provided, since Compose supplies the same key to both services. Use the saved Developer page key on installations without an environment key. Update the status copy and documentation to reflect this precedence.
- Read and validate the nested Hermes session ID before saving a new website conversation. Recognize the earlier flat response shape if needed for compatibility. Repair conversations with a missing session mapping on their next message by creating and attaching a valid session. Retain valid session mappings and saved history.
- Normalize actual JSON SSE events, including `message.delta`, interim responses, tools, approval requests and terminal run events. Keep existing named SSE compatibility. Persist a completed reply before signaling completion and report a stream that ends unexpectedly as an error.
- Surface safe, actionable gateway failures in the conversation and message routes, keeping credentials, raw upstream error payloads and sensitive details server-side. Retain authentication, origin checks, idempotency and existing authorization for stopping and approving runs.

## Verification

- Add regression coverage using the actual Hermes HTTP response and SSE formats, including nested session creation, missing mappings, authenticated health checks, key handling, errors, tool progress and terminal reply persistence.
- Run assistant tests and the TypeScript check.
- Exercise a running Hermes gateway if accessible and verify authenticated health, two turns in a single conversation, incremental replies, persisted history after refresh and an additional independent conversation. Check that errors are actionable when credentials fail. Verify through the website interface where a usable deployment and administrator session are available. Record any deployment-only checks that cannot be exercised locally.

## Scope

This is a focused integration repair within the existing Next.js dashboard and Hermes Compose architecture. Existing website conversation data and Hermes data volumes are preserved. Website redesign, model-provider setup and changes to Hermes' native webapp are outside this repair.
