# Studio foundation smoke test

Date: 2026-12-07 (task run)
Worktree: isolated `be3761/social-studio` worktree
Environment: Docker 29.9.3 / Compose v5.7.1, Postgres 18.7 container on `127.0.0.1:55432`, Bun 1.4.4, Next.js 16.4.6 dev server on port 3100.
Real social accounts, Composio keys and OAuth were **not** used: those steps are pending the owner. No `.env` file was created; every value was passed inline as a placeholder.

## Checks

| Check | How it was run | Result |
| --- | --- | --- |
| Migration applied | `POSTGRES_PASSWORD=smoke POSTGRES_PORT=55432 docker compose up -d postgres`, then `DATABASE_URL=postgres://olawole:smoke@127.0.0.1:55432/olawole bun run db:initialize` with placeholder auth/S3/admin env | **Passed (database part)**. All 8 migrations (`0000`-`0007`) are recorded in `drizzle.__drizzle_migrations`, seed version 1 applied, admin bootstrapped, and `social_accounts`, `social_posts`, `social_post_targets`, `social_post_media`, `social_schedule_slots` exist. The command itself exits 1 after the database work: `Deployment initialization failed while ensuring the media bucket (ECONNREFUSED).` RustFS was intentionally not started. |
| Suite counts | `bun run test` | **Passed**: 58 test files passed, 1 skipped (59); 364 tests passed, 30 skipped (394); duration 4.02s. |
| Cron 401 | `GET http://127.0.0.1:3100/api/cron/social` with no `Authorization` header | **Passed**: HTTP 401, body `{"error":"unauthorised"}`. |
| Cron 200 | Same URL with `Authorization: Bearer smoke-secret` (`CRON_SECRET=smoke-secret`) | **Passed**: HTTP 200, body `{"claimed":0,"published":0,"retried":0,"failed":0}` (empty database, no due targets). |
| Live publish | Brief step 2-3: connect a network, schedule a post, run the worker against the real network | **Pending owner**: needs a Composio key and a real connected account. Not executed. The worker's empty-DB path was exercised by the cron 200 check. |
| OAuth connect | Brief step 2: connect one network from `/dashboard/social/accounts` | **Pending owner**: needs a real Composio key and account. Not executed. |
| Browser drag | Brief step 2: calendar drag rescheduling in the browser | **Pending owner**: no browser driver in this environment. Covered in code by the calendar tests in the suite (`316f975`). |

## Notes

- The dev server was started with throwaway env (`DATABASE_URL`, `CRON_SECRET`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `PORT=3100`) and stopped afterwards. The pre-existing dev server on port 3000 (main checkout) was left untouched.
- The throwaway Postgres container, its `social-studio_postgres_data` volume and the compose network were removed with `docker compose down -v` after the run.
- `db:initialize` will only exit cleanly once RustFS (or another S3 endpoint) is running; that is a stack dependency, not a migration failure. The migration SQL itself applied cleanly on its first real execution.
