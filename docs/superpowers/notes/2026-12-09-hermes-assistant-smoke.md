# Hermes assistant smoke test

Date: 2026-12-08 (task run)
Worktree: isolated `be3761/social-studio-assistant` worktree
Environment: Docker 29.9.3 / Compose v5.7.1, Postgres 18.7 container on `127.0.0.1:55432`, Bun 1.4.4, Next.js 16.4.6 dev server on port 3100.

No live Hermes gateway, real messages, real social accounts or publishes were used: those are pending the owner. No `.env` file was created; every value was passed inline as a placeholder (auth secret, S3 credentials, cron secret, admin email/password). `integration_secrets` has no `hermes_api_key`, so no gateway is configured in this run.

## Checks

| Check | Command | Result |
| --- | --- | --- |
| Throwaway database (as briefed) | `POSTGRES_PASSWORD=smoke POSTGRES_PORT=55432 docker compose up -d postgres` | **Failed**: Compose interpolates every service, so it exits 1 with `required variable KEYWORD_SIDECAR_TOKEN is missing a value: Set KEYWORD_SIDECAR_TOKEN` (and the same for `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`). |
| Throwaway database | `POSTGRES_PASSWORD=smoke POSTGRES_PORT=55432 S3_ACCESS_KEY_ID=smoke S3_SECRET_ACCESS_KEY=smoke KEYWORD_SIDECAR_TOKEN=smoke docker compose up -d postgres` | **Passed**: `social-studio-assistant-postgres-1` healthy, `127.0.0.1:55432->5432/tcp`. The S3/keyword placeholders only satisfy Compose interpolation; rustfs and keyword-sidecar were not started, and port 5432 was not touched. |
| Migrations, seed and admin bootstrap | `DATABASE_URL=postgres://olawole:smoke@127.0.0.1:55432/olawole BETTER_AUTH_SECRET=... BETTER_AUTH_URL=http://127.0.0.1:3100 S3_ENDPOINT=http://127.0.0.1:9000 S3_BUCKET=media S3_ACCESS_KEY_ID=smoke S3_SECRET_ACCESS_KEY=smoke USEREMAIL=admin@example.com PASSWORD=smoke-admin-password bun run db:initialize` | **Passed (database part)**: all 11 migrations `0000`-`0010` are recorded in `drizzle.__drizzle_migrations`; migration `0010` created `assistant_conversations` and `assistant_messages`; seed version 1 applied and the administrator was bootstrapped. `USEREMAIL`/`PASSWORD` were needed for the admin bootstrap. |
| Media bucket (RustFS) | Final step of `bun run db:initialize` | **Failed in this environment**: `Deployment initialization failed while ensuring the media bucket (Error).` Nothing is serving S3 at `127.0.0.1:9000` because RustFS was intentionally not started; this is a missing local stack dependency, not a migration failure. |
| Dev server start | `DATABASE_URL=... BETTER_AUTH_SECRET=... BETTER_AUTH_URL=http://127.0.0.1:3100 CRON_SECRET=smoke-secret S3_* PORT=3100 bun run dev` | **Passed**: `▲ Next.js 16.4.6 (Turbopack)`, `✓ Ready in 273ms`, no errors in the log. No `HERMES_GATEWAY_URL` was set and no `hermes_api_key` exists, so the server starts cleanly with no gateway configured. Port 3100 was used so the main checkout's server on port 3000 was left untouched. |
| Health route unauthenticated | `curl -i http://127.0.0.1:3100/api/assistant/health` | **Passed**: HTTP 401 `{"error":"Sign in to check the assistant."}` with `Cache-Control: no-store`. |
| Assistant page unauthenticated | `curl -i http://127.0.0.1:3100/dashboard/assistant` | **Passed**: HTTP 307 with `location: /login?next=%2Fdashboard%2Fassistant`. |
| Health route and setup card with an admin session | Sign in as the administrator and load `/dashboard/assistant` | **Pending owner** (browser-only): the page requires an admin session, so the authenticated `{ status }` response and the setup-card rendering were not driven over HTTP in this run. |
| Unit suite | `bun run test` | **Passed**: 96 test files passed, 1 skipped (97); 579 tests passed, 30 skipped (609); 9.70s. |
| Typecheck | `bun run typecheck` | **Only the known pre-existing errors**: 8 `TS2307` errors in `keyword-sidecar/test/trends*.test.ts` because `../dist/trends.js` and `../dist/cache.js` are not built. Nothing from the assistant code. |
| Run `hermes gateway` | Start the Hermes gateway locally | **Pending owner** |
| Register `/api/mcp` | Register the studio's MCP endpoint with the Hermes gateway | **Pending owner** |
| Live streamed conversation | Send a message and watch the reply stream with tool progress | **Pending owner** (needs a running gateway and key) |
| Approval and stop | Approve or deny a gated tool call, and stop a running reply | **Pending owner** (needs a running gateway and key) |
| Brand-voice round trip | Save the brand voice and confirm it reaches the gateway instructions | **Pending owner** (needs a running gateway and key) |

## Notes

- The only failed checks are the media-bucket step and the briefed Compose command without placeholder variables; both are local stack requirements, not assistant-code failures.
- Without a stored `hermes_api_key`, `hermesHealth()` reports `unauthorized` rather than `unreachable`; the gateway was never started, so a true reachability check is pending the owner.
- Afterwards the dev server was stopped and `docker compose down -v` removed this worktree's container, volume and network.
