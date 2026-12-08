# Content pipeline smoke test

Date: 2026-12-08 (task run)
Worktree: isolated `be3761/social-studio-content` worktree
Environment: Docker 29.9.3 / Compose v5.7.1, Postgres 18.7 container on `127.0.0.1:55432`, Bun 1.4.4, Next.js 16.4.6 dev server on port 3100.

No real social accounts, live Hermes gateway, real network publishes or paid AI provider were used. No `.env` file was created; every value was passed inline as a placeholder (auth secret, S3 credentials, cron secret, admin email/password). `ai_settings` and `integration_secrets` are empty in the throwaway database, so every AI generation step is recorded as pending owner.

## Checks

| Check | Command | Result |
| --- | --- | --- |
| Throwaway database | `POSTGRES_PASSWORD=smoke POSTGRES_PORT=55432 S3_ACCESS_KEY_ID=smoke S3_SECRET_ACCESS_KEY=smoke KEYWORD_SIDECAR_TOKEN=smoke docker compose up -d postgres` | **Passed**: `social-studio-content-postgres-1` healthy, `127.0.0.1:55432->5432/tcp`. The S3/keyword placeholders only satisfy Compose interpolation; rustfs and keyword-sidecar were not started, and port 5432 was not touched. |
| Migrations, seed and admin bootstrap | `DATABASE_URL=postgres://olawole:smoke@127.0.0.1:55432/olawole BETTER_AUTH_SECRET=... BETTER_AUTH_URL=http://127.0.0.1:3100 S3_ENDPOINT=http://127.0.0.1:9000 S3_BUCKET=media S3_ACCESS_KEY_ID=smoke S3_SECRET_ACCESS_KEY=smoke USEREMAIL=admin@example.com PASSWORD=smoke-admin-password bun run db:initialize` | **Passed (database part)**: all 10 migrations `0000`-`0009` are recorded in `drizzle.__drizzle_migrations`; migration `0009` created `social_ideas`, `social_templates` and `social_hashtag_sets`; seed version 1 applied and the administrator was bootstrapped. A first run without `USEREMAIL`/`PASSWORD` stopped at `Set USEREMAIL to a valid administrator email for the first deployment.` after the migrations had applied; the retry with them completed the database work. |
| Media bucket (RustFS) | Final step of `bun run db:initialize` | **Failed in this environment**: `Deployment initialization failed while ensuring the media bucket (Error).` The underlying S3 error is `@aws-sdk XML parse error: unexpected content` because nothing is serving S3 at `127.0.0.1:9000` (RustFS was intentionally not started). This is a missing local stack dependency, not a migration failure. |
| Create API keys | `DATABASE_URL=... bun --conditions=react-server scripts/api-key.ts --name smoke-ideas --scopes ideas:read,ideas:write` (plus `smoke-all` with every scope) | **Passed**: one key printed per run, stored hashed with prefix only (`8460d340`, `d9e0e6f5`). |
| REST create idea | `POST /api/v1/ideas` with `{"title":"Smoke idea","notes":"Created during the smoke test.","platforms":["instagram"],"tags":["smoke"]}` and `Authorization: Bearer $KEY` | **Passed**: HTTP 201 `{"id":"e1938461-cec7-4c27-87ed-d337e036884a"}` |
| REST list ideas | `GET /api/v1/ideas` with the key | **Passed**: HTTP 200 `{"ideas":[{"id":"e1938461-...","title":"Smoke idea",...}]}` - the created idea is returned. |
| MCP initialize | `POST /api/mcp` `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}` | **Passed**: `protocolVersion 2025-06-18`, capabilities `{tools:{},resources:{},prompts:{}}`, `serverInfo dr-olawole-studio 0.1.0`. |
| MCP tools/list | `POST /api/mcp` `{"jsonrpc":"2.0","id":2,"method":"tools/list"}` with the all-scope key | **Passed**: 17 tools - `calendar_list`, `post_get`, `post_create`, `post_update`, `post_schedule`, `post_publish_now`, `post_cancel`, `ideas_list`, `ideas_create`, `article_list`, `article_get`, `article_create`, `article_update`, `article_publish`, `media_list`, `media_import_url`, `accounts_list`. With the ideas-only key the same call lists only `ideas_list` and `ideas_create`, because tools/list filters by the key's scopes. |
| MCP ideas_create | `tools/call` `{"name":"ideas_create","arguments":{"title":"MCP smoke idea","notes":"Created through MCP.","platforms":["x"],"tags":["mcp"]}}` | **Passed**: text content `{"id":"f8a31045-3c91-4553-947c-1683bcd0d5b6"}` |
| MCP ideas_list | `tools/call` `{"name":"ideas_list","arguments":{}}` | **Passed**: returns `MCP smoke idea` then `Smoke idea` (newest first). |
| AI route without an admin session | `GET /api/social/ai`; `POST /api/social/ai` with JSON body and `Origin: http://127.0.0.1:3100`, with and without the API key | **Passed**: GET is HTTP 405 (the route is POST-only); POST returns HTTP 401 `{"error":"Sign in to use AI in the studio."}` both without credentials and with a valid API key, confirming it is an admin-session route, not an API-key route. |
| AI provider key | `select count(*) from ai_settings;` and `select count(*) from integration_secrets;` | **Pending owner**: both tables are empty (0 and 0). Every AI generation step (hooks, caption, SEO suggestions, repurpose a published article, expand a post into an article) is pending a provider key. |
| Keyword research | Composer keyword panel | **Pending owner**: needs the keyword sidecar running (not started in this run) and a browser. |
| Studio pages unauthenticated | `GET /dashboard/social`, `/dashboard/social/ideas`, `/dashboard/social/new` | **Passed**: each returns HTTP 307 to `/login?next=...`. |
| Studio pages for the admin | Sign in and load the studio pages | **Pending owner** (browser-only): sign-in goes through role-checked server actions, so it was not driven over HTTP in this run. |
| Use idea prefill | Composer "Use idea" | **Pending owner** (browser-only). The `ideaToComposerText` logic is covered by the unit suite. |
| Save a template and a hashtag set | Studio library UI | **Pending owner** (browser-only). The library functions are covered by the unit suite. |
| SEO assistant click-through | Studio SEO assistant | **Pending owner** (browser-only, and needs an AI provider key). |
| Calendar drag | Drag a post in the calendar | **Pending owner** (browser-only; no browser driver in this environment). |
| Publish to a real network | Connect a real account and publish | **Pending owner**: needs real social accounts; none were connected in this run. |
| Hermes gateway | Register `/api/mcp` with the live Hermes gateway | **Pending owner** |
| Unit suite | `bun run test` | **Passed**: 87 test files passed, 1 skipped (88); 547 tests passed, 30 skipped (577); 6.73s. |

## Notes

- The dev server ran on port 3100 (`PORT=3100`) with throwaway env, so the main checkout's server on port 3000 was left untouched.
- The MCP endpoint is stateless and answers JSON directly (no SSE stream); `GET`/`DELETE /api/mcp` return 405.
- The audit trail recorded `api_key.create` x2 (actor `cli`) and `idea.create` x2 (actors `api:8460d340` and `mcp:8460d340`), one per creation path.
- The only failed check is the media-bucket step, which needs a local RustFS/S3 stack. Afterwards the dev server was stopped and `docker compose down -v` removed this worktree's container, volume and network.
