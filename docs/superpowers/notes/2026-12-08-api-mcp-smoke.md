# API and MCP smoke test

Date: 2026-12-08 (task run)
Worktree: isolated `be3761/social-studio-api` worktree
Environment: Docker 29.9.3 / Compose v5.7.1, Postgres 18.7 container on `127.0.0.1:55432`, Next.js 16.4.6 dev server on port 3100.

No real social accounts, live Hermes gateway or real network publishes were used: those are pending the owner. No `.env` file was created; every value was passed inline as a placeholder (auth secret, S3 credentials, cron secret, encryption key).

## Checks

| Check | Command | Result |
| --- | --- | --- |
| Throwaway database | `POSTGRES_PASSWORD=smoke POSTGRES_PORT=55432 S3_ACCESS_KEY_ID=smoke S3_SECRET_ACCESS_KEY=smoke KEYWORD_SIDECAR_TOKEN=smoke docker compose up -d postgres` | **Passed**: container healthy, `127.0.0.1:55432 -> 5432`. The S3/keyword placeholders are only needed because Compose interpolates every service; rustfs and keyword-sidecar were not started, and port 5432 was not touched. |
| Migrations | `DATABASE_URL=postgres://olawole:smoke@127.0.0.1:55432/olawole bun run db:initialize` with placeholder auth/S3/admin env | **Passed (database part)**: all 9 migrations `0000`-`0008` recorded in `drizzle.__drizzle_migrations`, including `0008` (the API-key/audit migration); seed version 1 applied and the admin was bootstrapped. The command exits 1 at the final media-bucket step: `Deployment initialization failed while ensuring the media bucket (ECONNREFUSED).` RustFS was intentionally not started, so that is a stack dependency, not a migration failure. |
| Create keys | `DATABASE_URL=... bun --conditions=react-server scripts/api-key.ts --name smoke --scopes calendar:read,calendar:write,posts:read,posts:write,articles:read,articles:write,media:read,media:write,accounts:read` (plus a second `--name smoke-readonly --scopes posts:read`) | **Passed**: one key printed per run. Stored hashed with prefix only (`9492952e`, `9e3a29b0`). |
| No key | `GET /api/v1/accounts` with no `Authorization` header | **Passed**: HTTP 401 `{"error":{"code":"unauthorized","message":"Send an API key in the Authorization header."}}` |
| With key | `GET /api/v1/accounts` with `Authorization: Bearer $KEY` | **Passed**: HTTP 200, accounts list (one synthetic local account, see Notes). |
| Create scheduled post | `POST /api/v1/posts` with `{"title":"Smoke scheduled post","body":"...","scheduledAt":"2026-12-10T09:00:00.000Z","targets":[{"platform":"instagram","kind":"post","content":"Smoke target"}]}` and `Idempotency-Key: smoke-idem-1` | **Passed**: HTTP 201 `{"id":"7c04e417-1e4d-4d0e-b9cc-96de7213aaf0"}` |
| Idempotent replay | Same request again with the same `Idempotency-Key` | **Passed**: HTTP 201, same id `7c04e417-1e4d-4d0e-b9cc-96de7213aaf0` |
| Reschedule | `PATCH /api/v1/posts/7c04e417-...` with `{"scheduledAt":"2026-12-11T10:30:00.000Z"}` | **Passed**: HTTP 200; `GET /api/v1/posts/{id}` then shows `"scheduledAt":"2026-12-11T10:30:00.000Z"` and status `scheduled`. |
| Article, publish and public page | `POST /api/v1/articles` `{"title":"Smoke article","contentHtml":"<p>Smoke article body from the API.</p>","status":"draft"}`, then `POST /api/v1/articles/{id}/publish`, then `GET http://127.0.0.1:3100/articles/smoke-article` | **Passed**: create 201 (`slug: smoke-article`), publish 200 with `url: /articles/smoke-article`, public page returns HTTP 200 HTML. |
| Media import rejects loopback | `POST /api/v1/media/import` `{"url":"http://127.0.0.1/x.jpg"}` | **Passed**: HTTP 400 `{"error":{"code":"invalid_request","message":"Enter a public http(s) URL."}}` |
| Wrong scope | `POST /api/v1/posts` with the `posts:read`-only key | **Passed**: HTTP 403 `{"error":{"code":"forbidden","message":"This key lacks posts:write.","details":{"scope":"posts:write"}}}` |
| MCP initialize | `POST /api/mcp` `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{...}}` | **Passed**: `protocolVersion 2025-06-18`, capabilities `{tools:{},resources:{},prompts:{}}`, `serverInfo dr-olawole-studio 0.1.0`. |
| MCP tools/list | `POST /api/mcp` `{"jsonrpc":"2.0","id":2,"method":"tools/list"}` | **Passed**: 15 tools (`calendar_list`, `post_get`, `post_create`, `post_update`, `post_schedule`, `post_publish_now`, `post_cancel`, `article_list`, `article_get`, `article_create`, `article_update`, `article_publish`, `media_list`, `media_import_url`, `accounts_list`). |
| MCP calendar_list | `POST /api/mcp` `tools/call` `{"name":"calendar_list","arguments":{"from":"2026-12-01T00:00:00Z","to":"2026-12-31T23:59:59Z"}}` | **Passed**: returns the scheduled smoke post. Note: date-only values (`"2026-12-01"`) are rejected with `-32602 Invalid ISO datetime`; the tool schema requires a full ISO datetime. |
| MCP unknown tool | `POST /api/mcp` `tools/call` `{"name":"no_such_tool","arguments":{}}` | **Passed**: JSON-RPC error `-32602` `{"name":"Unknown tool: no_such_tool"}` |
| Media bucket (RustFS) | Final step of `bun run db:initialize` | **Failed in this environment**: `Deployment initialization failed while ensuring the media bucket (ECONNREFUSED).` RustFS was not started; pending a local S3/RustFS stack. |
| Hermes gateway | Register `/api/mcp` with the Hermes gateway and try the assistant | **Pending owner** |
| Real social accounts | Connect real social accounts and publish to a real network | **Pending owner** |

## Notes

- A synthetic `social_accounts` row (`instagram`/`direct`, display name "Smoke Test Account", no tokens) was inserted directly into the throwaway database so post creation could be exercised: `resolveTargetAccounts` requires a connected account for the target platform. It is a local fixture, not a real connection.
- The audit trail recorded `api_key.create` x2, `post.create` x2 (the idempotent replay is audited too), `post.update`, `article.create` and `article.publish` in `audit_events`.
- The dev server ran on port 3100 so the main checkout's server on port 3000 was left untouched. Afterwards the server was stopped and `docker compose down -v` removed this worktree's container, volume and network.
