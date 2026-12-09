# Direct adapters and extras smoke test

Date: 2026-12-09 (task run)
Worktree: isolated `be3761/social-studio-direct` worktree
Environment: Docker 29.9.3 / Compose v5.7.1, Postgres 18.7 and RustFS 1.0.7 containers from `compose.yaml`, Bun 1.4.4, Next.js 16.4.6 dev server on port 3100.

No real social accounts, developer apps, OAuth credentials or live publishes were used. No `.env` file was added to the repository; every value was a throwaway placeholder passed through the environment. This pass covers what can run without platform apps: the database and migration, the studio pages, the RSS import, the CSV import path, evergreen recycling and the composer's Insert control. Every direct OAuth connect is listed as pending owner because no developer app exists for any network yet.

## Checks

| Check | Command | Result | Pending owner |
| --- | --- | --- | --- |
| Throwaway database and media bucket | `POSTGRES_PASSWORD=smoke POSTGRES_PORT=55432 S3_PORT=59000 S3_ACCESS_KEY_ID=smoke-access S3_SECRET_ACCESS_KEY=smoke-secret-key KEYWORD_SIDECAR_TOKEN=smoke docker compose up -d postgres rustfs` | **Passed**: `social-studio-direct-postgres-1` healthy on `127.0.0.1:55432` and `social-studio-direct-rustfs-1` healthy on `127.0.0.1:59000`. Non-default ports keep the main checkout's stack untouched. RustFS needs a secret of at least 8 bytes. | - |
| Migrations, seed and admin bootstrap | `DATABASE_URL=postgres://olawole:smoke@127.0.0.1:55432/olawole BETTER_AUTH_SECRET=... BETTER_AUTH_URL=http://127.0.0.1:3100 SITE_URL=http://127.0.0.1:3100 S3_ENDPOINT=http://127.0.0.1:59000 S3_BUCKET=media S3_ACCESS_KEY_ID=smoke-access S3_SECRET_ACCESS_KEY=smoke-secret-key SETTINGS_ENCRYPTION_KEY=... USEREMAIL=admin@example.com PASSWORD=smoke-admin-password bun run db:initialize` | **Passed**: migration 0013 applied (14 migrations `0000`-`0013` recorded in `drizzle.__drizzle_migrations`); `social_oauth_states` and `social_feeds` exist; seed version 1 applied; the administrator was bootstrapped; the media bucket was created. | - |
| Full test suite | `bun run test` | **Passed**: 133 test files passed, 1 skipped (134); 886 tests passed, 30 skipped (916); 15.18s. | - |
| Typecheck | `bun run typecheck` | **Pre-existing failure**: exit 2, 8 errors, all `keyword-sidecar/test/*` importing missing `../dist/*`. No error in the direct adapters, extras or any studio file. | Owner: build `keyword-sidecar` before typechecking (or exclude it from the root tsconfig). |
| Lint | `bun run lint` | **Pre-existing failure**: 46 problems (10 errors, 36 warnings) across 21 files, none in the new direct/extras code. The two social files only warn (`_result`, `_kind`, `_request` unused). | Owner: existing lint debt in `keyword-sidecar`, `account-client`, `booking-wizard` and `price`. |
| Production build | `bun run build` | **Passed after generating the missing sidecar build**: without `keyword-sidecar/dist` the Next compile succeeds and then the type-check phase fails on the same 8 pre-existing errors; after `tsc -p keyword-sidecar/tsconfig.json` the build exits 0 and lists every studio route. The generated `keyword-sidecar/dist` was removed afterwards. | Owner: build `keyword-sidecar` in CI. |
| Studio pages | Authenticated `GET /dashboard/social`, `/new`, `/accounts`, `/bulk`, `/developer`, `/ideas` | **Passed**: all 200. Unauthenticated they are 307 to `/login?next=...`. | Signing in through the login form is browser-only; the checks used an admin session row created directly in the throwaway database. |
| Direct OAuth start without a developer app | `GET /api/social/oauth/x` as admin; the same signed out | **Passed**: 307 to `/dashboard/social/accounts?connectError=x&via=direct` (a clear setup error, never a crash); 401 when signed out. | Owner: every direct OAuth flow, for all seven networks. No developer app or client credential exists. |
| Fixture RSS import | Feed row for `http://127.0.0.1:18080/feed.xml` (2 items); `GET /api/cron/social` with `CRON_SECRET` | **Passed**: `{"feeds":1,"drafts":2}`; two `rss` drafts with the item titles and links; the feed title and last-seen marker were stored. | - |
| RSS re-poll dedupe | Reset `last_checked_at`; `GET /api/cron/social` again | **Passed**: `{"feeds":1,"drafts":0}`; still exactly 2 RSS posts. | - |
| Live RSS fetch | Feed row for `https://blog.rust-lang.org/feed.xml`; `GET /api/cron/social` | **Passed**: `{"feeds":1,"drafts":10}`; title `Rust Blog`, last-seen marker stored. The network was reachable, so this is not pending. | - |
| Bulk CSV import | Harness running the same calls as the `importCsv` action: `parseScheduledCsv` -> `resolveTargetAccounts` -> `createPost` with the action's idempotency key, against the running database | **Passed**: 2 rows parsed with 0 errors; 2 scheduled posts created (`2026-12-15 09:00` and `2026-12-16 10:30` Africa/Lagos); a second run returned the same post ids (no duplicates); both captions appear in the `/dashboard/social` calendar HTML. | The bulk page's file upload and button are browser-only; the action wrapper is covered by the unit tests. |
| Evergreen recycling | Published post with `recycle_every_days = 1` and a target published 2 days ago; `GET /api/cron/social` twice | **Passed**: the first worker run cloned one inert draft (no repeat interval on the clone); the second run cloned nothing (clone count stayed 1). | Toggling the interval in the UI is browser-only; real recycling after a real publish is pending a connected account. |
| Composer Insert menu | Authenticated `GET /dashboard/social/new` | **Partly passed**: the Insert button renders in the server HTML (`aria-controls="composer-insert"`, `aria-expanded="false"`). Opening the menu and inserting needs a browser. | Owner: a browser check; the insert/append helpers are covered by `composer.test.ts` and `library.test.ts`. |
| Publish, inbox and analytics | - | **Not run**: there are no real accounts, apps or tokens. | Owner: all seven networks. |

## Developer app setup (owner)

Credentials are saved under Dashboard -> Settings (they are encrypted at rest, so `SETTINGS_ENCRYPTION_KEY` must be set), then the account is connected from Dashboard -> Social -> Accounts with "Direct OAuth app" selected. Every callback URL is `{SITE_URL}/api/social/oauth/{platform}/callback`; `SITE_URL` (or `BETTER_AUTH_URL` when it is unset) must be the public origin. A network with no saved client id/secret shows a setup error on the accounts page instead of starting consent.

### Google / YouTube
- Console: console.cloud.google.com. Create a project, enable **YouTube Data API v3**, configure the OAuth consent screen, then create an OAuth client of type **Web application**.
- Redirect URI: `{SITE_URL}/api/social/oauth/youtube/callback`.
- Save `google_client_id` and `google_client_secret`.
- Scopes requested: `youtube.upload`, `youtube.readonly`. Upload is a sensitive/restricted scope: while the app is unverified only test users can connect, and the channel must be allowed to upload.

### Meta / Facebook
- Console: developers.facebook.com. Create a **Business** app, add **Facebook Login for the Web**, and connect a Facebook Page.
- Redirect URI: `{SITE_URL}/api/social/oauth/facebook/callback`.
- Save `meta_app_id` and `meta_app_secret` (the same Meta app serves Facebook, Instagram and Threads).
- Scopes requested: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `read_insights`. Advanced access needs App Review; until then only app admins/testers can connect.
- Inbox reads/replies for Facebook need `pages_manage_engagement`, which the app does not request yet.

### Meta / Instagram
- Same Meta app; add the Instagram Graph API product and a Professional Instagram account linked to a Facebook Page.
- Redirect URI: `{SITE_URL}/api/social/oauth/instagram/callback`.
- Scopes requested: `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `pages_show_list`, `pages_read_engagement`. App Review is required for content publishing.
- Comment reads/replies need `instagram_manage_comments`, which the app does not request yet.

### Meta / Threads
- Same Meta app; add the **Threads API** product and a Threads test user/account.
- Redirect URI: `{SITE_URL}/api/social/oauth/threads/callback`.
- Scopes requested: `threads_basic`, `threads_content_publish`, `threads_manage_insights`, `threads_read_replies`.

### LinkedIn
- Console: developer.linkedin.com. Create an app, associate it with a Page, and request the **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect** products.
- Redirect URI: `{SITE_URL}/api/social/oauth/linkedin/callback`.
- Save `linkedin_client_id` and `linkedin_client_secret`.
- Scopes requested: `openid`, `profile`, `w_member_social` (posts as the member). Inbox analytics/replies need `r_member_postAnalytics`/`r_member_social`.

### X
- Console: developer.x.com. Create a project and app, then enable **OAuth 2.0** user authentication with app type **Web App** (confidential client, which the studio's PKCE flow supports).
- Redirect URI: `{SITE_URL}/api/social/oauth/x/callback`.
- Save `x_client_id` and `x_client_secret`.
- Scopes requested: `tweet.read`, `tweet.write`, `users.read`, `media.write`, `offline.access`. The free API tier allows only a low monthly post count.

### TikTok
- Console: developers.tiktok.com. Create an app, add **Login Kit** and the **Content Posting API**.
- Redirect URI: `{SITE_URL}/api/social/oauth/tiktok/callback`.
- Save `tiktok_client_key` and `tiktok_client_secret` (TikTok calls the client id a client key).
- Scopes requested: `user.info.basic`, `video.publish`, `video.upload`, `video.list`. The Content Posting API needs TikTok's audit before posts can be public; an unaudited app can only post privately to sandbox targets.

## Pending owner summary

- Every direct OAuth connect (YouTube, Facebook, Instagram, Threads, LinkedIn, X, TikTok): no developer apps or credentials exist, and several networks still need app review/audit after the apps are created.
- Real publishing, inbox/engagement sync and analytics sync on all seven networks: needs connected accounts and tokens.
- Real recycling after a real publish: the clone logic ran, but the source publish was simulated.
- Browser-only UI checks: sign-in form, composer Insert menu, bulk CSV upload button, recycling toggle.

## Notes

- The throwaway stack ran on ports 55432 (Postgres) and 59000 (RustFS) so the main checkout's services were never touched; `docker compose down -v` removed the containers, volumes and network afterwards.
- Better Auth exposes no `/api/auth/sign-in/email` HTTP endpoint in this app (auth is a server action), so page checks used a signed session cookie backed by a session row inserted directly into the throwaway database.
- `bun run build` needs `keyword-sidecar/dist`; generating it turns the build green. The generated directory was deleted after the check.
- No secret was logged or written to the notes: all credentials above are placeholder names.
