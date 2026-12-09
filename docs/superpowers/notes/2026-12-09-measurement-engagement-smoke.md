# Measurement and engagement smoke test

Date: 2026-12-09
Environment: isolated git worktree; Postgres 18.7 in a throwaway Docker volume on port 55432; no RustFS and no keyword sidecar. Placeholder credentials were passed inline on each command, and no `.env` file was created. No real social accounts were connected, no real comments or replies were sent, no live Hermes gateway was registered, and no live AI provider was called.

| Check | Command | Result |
| --- | --- | --- |
| Throwaway database starts | `POSTGRES_PASSWORD=smoke POSTGRES_PORT=55432 docker compose up -d postgres` (with placeholder `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `KEYWORD_SIDECAR_TOKEN` so compose can interpolate the other services) | passed |
| Migrations 0011 and 0012 apply | `DATABASE_URL=postgres://olawole:smoke@127.0.0.1:55432/olawole bun run db:initialize` with placeholder auth and S3 env | passed for migrations - 13 rows in `drizzle.__drizzle_migrations` (0000 through 0012). The media-bucket step then failed without RustFS: `Deployment initialization failed while ensuring the media bucket (Error).` (script exit code 1) |
| Full test suite | `bun run test` | passed - 115 test files passed, 1 skipped; 687 tests passed, 30 skipped |
| Cron sync with the bearer secret | `curl -H 'Authorization: Bearer smoke-secret' http://localhost:3000/api/cron/social-sync` | passed - HTTP 200, `{"analytics":{"refreshed":0,"skipped":0},"external":{"fetched":0,"stored":0},"inbox":{"fetched":0,"inserted":0,"updated":0},"followers":0,"skipped":false}` |
| Cron sync without the bearer secret | `curl http://localhost:3000/api/cron/social-sync` | passed - HTTP 401, `{"error":"unauthorised"}` |
| Create a webhook through the REST API | `POST /api/v1/webhooks` with an API key carrying `webhooks:manage` | passed - HTTP 201, `{"id":"...","secret":"..."}` (the secret is returned once) |
| List webhooks | `GET /api/v1/webhooks` with the same API key | passed - HTTP 200; the webhook is listed with `id`, `url`, `events` and `active`, and the secret is not returned |
| Fake inbox row and unauthenticated inbox page | plain-SQL insert into `social_accounts` and `social_inbox_items`, then `GET /dashboard/social/inbox` | passed - HTTP 307 redirect to `/login?next=%2Fdashboard%2Fsocial%2Finbox` |
| Authenticated inbox interactions (filters, mark read, reply) | browser session as the bootstrapped admin | pending owner - browser-only server actions |
| Real analytics and comment pulls | - | pending owner - needs connected social accounts and a Composio key |
| Replies to real comments | - | pending owner - needs connected accounts; real replies were deliberately not sent |
| Live webhook consumer | - | pending owner - needs a real HTTPS endpoint receiving deliveries; only creation and listing were verified here |
| Best-time data from real performance | - | pending owner - only real published posts and their analytics can provide it |
| Media bucket creation | part of `bun run db:initialize` | failed locally without RustFS (`Deployment initialization failed while ensuring the media bucket (Error).`); needs RustFS running or a real S3-compatible bucket |

Cleanup: the dev server was stopped and the throwaway stack was removed with `docker compose down -v`.
