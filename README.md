# Dr Olawole website

Personal website and private dashboard for Dr Olawole Olawale Martins. The public site includes profile, articles and consultation booking. The dashboard manages content, editorial media, availability, bookings, payments, notifications and consultation notes.

## Requirements

- Node.js 22 or later
- Bun to install from the checked-in lockfile
- PostgreSQL 18 and RustFS or another S3-compatible object store
- Docker Compose if you are running the supplied PostgreSQL and RustFS services
- A Resend account and a verified sending domain for patient verification and administrator recovery email

## Install

```bash
bun install --frozen-lockfile
```

## Environment

Copy the example file and replace every placeholder:

```bash
cp .env.example .env.local
```

| Variable | Purpose |
| --- | --- |
| `SITE_URL` | Optional canonical HTTP(S) origin for site metadata, recovery links and callbacks. Set it on the running server when the canonical origin differs from `BETTER_AUTH_URL`. |
| `DATABASE_URL` | Server-only PostgreSQL connection string. Use a direct connection or a session-mode pool. The application role needs to own the tables and run the migrations. |
| `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_PASSWORD` | Compose database identity and credentials. Match these in `DATABASE_URL` and percent-encode any reserved characters there. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` | Server-side S3 API URL, region and private media bucket. The region defaults to `us-east-1`. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Server-only credentials for the media bucket. Compose also uses them to configure RustFS. |
| `S3_FORCE_PATH_STYLE` | Defaults to `true` for the supplied RustFS service. Set it to `false` for a service configured for virtual-hosted bucket addressing. |
| `POSTGRES_BIND_HOST`, `POSTGRES_PORT`, `S3_BIND_HOST`, `S3_PORT` | Optional Compose host bindings. The services default to loopback on ports 5432 and 9000. |
| `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` | Runtime HTTP(S) authentication origin and server-only signing secret of at least 32 characters. Generate the secret with `openssl rand -base64 32`. |
| `AUTH_TRUSTED_IP_HEADER` | Optional name of a single-IP header overwritten by the trusted ingress proxy. See password sign-in below. |
| `SETTINGS_ENCRYPTION_KEY` | 32-byte base64 key used to encrypt dashboard-managed integration secrets. Generate with `openssl rand -base64 32`. |
| `CONSULTATION_CLINICIAN_USER_ID` | Optional Better Auth UUID pin for the clinician. By default the bootstrapped administrator is the clinician. |
| `CONSULTATION_ENCRYPTION_KEYS` | Server-only JSON object mapping key IDs to base64-encoded 32-byte keys dedicated to consultation records. |
| `CONSULTATION_ENCRYPTION_ACTIVE_KEY_ID` | Case-sensitive key ID used for new consultation writes. Use up to 64 letters, digits, underscores or hyphens. |
| `USEREMAIL` | Email address for the single dashboard administrator. |
| `PASSWORD` | First-run password for that account. It is used only during initial bootstrap. |
| `RESEND_API_KEY` | Server-only Resend API key used for patient verification and administrator recovery email. |
| `EMAIL_FROM` | Verified Resend sender, for example `Dr Olawole <hello@example.com>`. |
| `KEYWORD_SIDECAR_URL`, `KEYWORD_SIDECAR_TOKEN` | Optional server-only free keyword sidecar base URL and bearer token for live keyword research. The token is optional. |
| `HERMES_API_SERVER_KEY`, `HERMES_API_KEY` | Shared key for the Compose Hermes service. The configured app key takes precedence over a key saved in the dashboard. |
| `HERMES_DASHBOARD_USERNAME`, `HERMES_DASHBOARD_PASSWORD`, `HERMES_DASHBOARD_SECRET` | Webapp password authentication for private networks. Hermes retains the legacy variable names for its shared sign-in providers. |
| `HERMES_WEBAPP_PUBLIC_URL` | Optional browser-facing Webapp URL, for example `https://hermes.example.com`. |
| `HERMES_BIND_HOST`, `HERMES_API_PORT`, `HERMES_WEBAPP_PORT` | Optional Compose host bindings for the Hermes API (8642) and Webapp (9119). The port mappings in `compose.yaml` are commented out by default. |
| `CRON_SECRET` | Bearer secret protecting the maintenance cron endpoint. |

The app runs maintenance (releasing unpaid holds, sending reminders, retrying calendar syncs) every minute in production. Set `MAINTENANCE_CRON=off` to disable that and schedule `GET /api/cron/maintenance` yourself with an `Authorization: Bearer $CRON_SECRET` header.

`.env*` is ignored by git; `.env.example` is the only committed environment file. Never commit real credentials.

`USEREMAIL` and `PASSWORD` are intentionally empty in `.env.example`: a copied file cannot create an administrator with a known password. Set both to real values before the first deployment. Initialization exits if first-run credentials are missing.

## Database setup

For a local Compose deployment, set `POSTGRES_PASSWORD`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` in `.env.local`. Use a `DATABASE_URL` such as `postgresql://olawole:<encoded-password>@127.0.0.1:5432/olawole`. Then start the infrastructure:

```bash
docker compose --env-file .env.local config --quiet
docker compose --env-file .env.local up -d --wait
npm run db:initialize
```

Compose pins PostgreSQL 18.7 and RustFS 1.0.7. Named volumes retain the database and media objects when containers are recreated. PostgreSQL 18 writes under the mounted `/var/lib/postgresql` parent directory. For a separately hosted application, use its reachable private database and S3 addresses in the application environment and configure the host bindings as needed.

Initialization holds a session-level PostgreSQL advisory lock for the entire startup sequence. A direct connection or a session-mode pool keeps the same PostgreSQL session across transactions.

The initialization command locks the database across replicas, applies the checked-in Drizzle migrations, installs the starter profile, services and weekly hours once, creates the administrator, and ensures the media bucket exists. Changes and deletions made through the dashboard persist after initialization reruns. Use `npm run db:generate -- --name <description>` after changing the Drizzle schema. The deployment package must include `drizzle/` and `scripts/initialize.ts`.

This deployment starts with a fresh database.

## Full stack with Docker Compose

With `.env` populated (see above), start the app with its infrastructure:

```bash
docker compose up -d --build --wait
```

The app is published at `http://127.0.0.1:3000` by default (`APP_BIND_HOST`,
`APP_PORT`). The container runs the same startup as `npm start`: it applies
migrations, seeds starter data, bootstraps the administrator and ensures the
media bucket before serving requests. Restarting the app reruns
initialization; the PostgreSQL advisory lock serializes it and completed steps
are idempotent.

Inside the Compose network the app uses `postgres:5432`, `rustfs:9000` and
`keyword-sidecar:8000`. If `POSTGRES_PASSWORD` contains URL-reserved
characters, set `APP_DATABASE_URL` with the percent-encoded password.
Application secrets are read from `.env` by default; set `APP_ENV_FILE` to use
another file, for example `APP_ENV_FILE=.env.local docker compose up -d`.
A bare `--env-file` only affects interpolation, not the app container's
environment. Compose also requires `KEYWORD_SIDECAR_TOKEN` for the
keyword-sidecar service, even though the app treats the token as optional.

## Hermes in the stack

The Compose stack runs Hermes (`nousresearch/hermes-agent`) with a persistent
`hermes_data` volume. The gateway automatically serves the built-in Hermes
Webapp on port `9119` and the assistant API on `8642`. An initialization script
sets the Webapp configuration before the gateway starts. The existing
`HERMES_DASHBOARD_USERNAME`, `HERMES_DASHBOARD_PASSWORD` and
`HERMES_DASHBOARD_SECRET` credentials are accepted by the Webapp on private
networks.

Both ports are internal by default. Route the Webapp through your HTTPS reverse
proxy at `http://hermes:9119` (including WebSocket traffic), and set
`HERMES_WEBAPP_PUBLIC_URL` to its HTTPS browser address. Configure
`dashboard.trusted_proxies` in Hermes with the proxy's exact IP or dedicated
subnet. For internet-facing deployments, follow the [Hermes Webapp authentication
guide](https://hermesagent.com/docs/user-guide/docker#running-the-webapp) to
configure Nous Portal OAuth. For local testing, uncomment the loopback port
bindings in `compose.yaml`. The old `HERMES_DASHBOARD_PORT` value is accepted
as a fallback for the optional Webapp host port.

The app reaches Hermes at `http://hermes:8642` inside the network. The assistant
uses `HERMES_API_SERVER_KEY` through the app's `HERMES_API_KEY`. Standalone
installations without `HERMES_API_KEY` use the key saved on the Developer page.

First run:

```bash
docker compose up -d --build --wait
docker compose exec hermes hermes setup
```

`hermes setup` configures a model provider before the assistant can answer.

To migrate an existing deployment or update the Hermes image:

```bash
docker compose pull hermes
docker compose up -d hermes
docker compose exec hermes hermes webapp --status
docker compose exec hermes curl -fsS http://127.0.0.1:8642/health
```

Open the configured Webapp URL (or `http://127.0.0.1:9119` with the local port
binding enabled) and sign in. Existing Hermes configuration remains in
`hermes_data` when the container is recreated.

To let Hermes use the studio tools, create an API key on the website's Developer
page and add the MCP server `http://app:3000/api/mcp` with that key in Hermes
Webapp's MCP settings.

The `hermes_data` volume holds Hermes' config, sessions and memories.
`docker compose down` keeps it; `docker compose down -v` deletes it. For
production, pin the Hermes image by digest instead of `stable`.

## Editorial media

Administrators can upload and search images and videos in Dashboard → Media. The article cover and editor can reuse images from the library. The editor also accepts video files and supported video links.

The bucket stays private. Completed files are served through stable public website URLs, including files uploaded for drafts. Keep clinical files out of this library. Images can be up to 50 MB and videos up to 50 MiB. Configure the application's ingress to accept 50 MiB upload requests.

## Keyword research

Set `KEYWORD_SIDECAR_URL` and optionally `KEYWORD_SIDECAR_TOKEN` in the application’s server environment. Dashboard → Settings → Publishing shows whether the sidecar is configured.

Run the free keyword sidecar alongside the app. It serves `GET /catalogue`, `GET /ideas` and `GET /trends` backed by search autocomplete and Trends data. Keep it on a private network and proxy it through the application: the Next.js route `/api/seo/keywords` calls the sidecar server-side, so the token never reaches the browser. Requests carry `Authorization: Bearer <token>` only when `KEYWORD_SIDECAR_TOKEN` is set.

Open **Research keywords** in the article editor and choose a country and language. **Check saved results** reads PostgreSQL. **Fetch live results (free)** requests fresh ideas from the sidecar and replaces the cached report for that phrase and market when it succeeds. The editor flags reports older than 14 days. During a sidecar outage, the editor lists the markets with saved results and keeps those results available. Selecting a keyword sets the target for the current editor session.

Ideas come from autocomplete with relative Trends interest (0–100) and rising queries where available. There is no exact search volume, organic difficulty or ad competition; a dash indicates missing data. The editor displays the original country, source and data dates where available.

On Vercel, add `KEYWORD_SIDECAR_URL` (and `KEYWORD_SIDECAR_TOKEN` when the sidecar requires one) under Project → Settings → Environment Variables for the Production and Preview environments, then redeploy. Point the URL at a publicly reachable sidecar or a tunnel to the private sidecar host.

## Editorial AI suggestions

Configure the provider, API key and model in Dashboard → Settings → Publishing. Choose the provider, save its API key, then pick a model from the provider’s live catalogue; the app derives the API protocol from the selected model. Keys are stored encrypted in the database and are never sent back to the browser. Requests may incur usage charges. Clear the saved model to disable suggestions.

Upgrading from the earlier environment-based setup: re-enter the provider key and choose a model in Settings. `EDITORIAL_AI_*` and the provider API key environment variables are no longer read.

Model lists come from the [OpenCode Inference API](https://opencode.ai/docs/console/api/inference/), [OpenCode Go](https://opencode.ai/docs/console/go/) and [OpenRouter](https://openrouter.ai/models). OpenCode Go subscriptions are designed for coding agents; live availability for this editorial app depends on OpenCode’s eligibility rules and remains unverified. Paid OpenCode Console (Zen) models and OpenRouter are alternatives for editorial deployments. [OpenCode Go usage](https://opencode.ai/docs/console/go/#where-can-i-use-it)

The article editor offers suggestions for titles, summaries, search and social copy, and selected body text. A request sends the relevant article text and the selected keyword’s country and language, if available, to the configured provider. Body rewrites require unformatted text within one text block. Accepting a suggestion updates the editor. Saving or publishing persists it.

## Consultation records

Generate a key using `openssl rand -base64 32`. Store it in the deployment's server-side secret store as the value for a key ID in `CONSULTATION_ENCRYPTION_KEYS` and set `CONSULTATION_ENCRYPTION_ACTIVE_KEY_ID` to that ID. The startup migrations install the record tables. Leave the optional clinician UUID pin empty on first deployment.

To rotate the write key, add the new key under a new ID to the keyring before changing the active ID. Keep earlier keys available for existing records and retained backups. Store a recovery copy of the keys separately from database backups. Verify recovery by restoring a test backup and its keyring in isolation and opening a fictional consultation and its published summary. The active key encrypts new writes.

New deployments create the encrypted record tables during PostgreSQL initialization.

## Scheduling

The dashboard Schedule page is a month calendar. Each day shows its open spans, which layer applies now, and booked-vs-free counts; expanding a day shows the timeline and lets you set that date's hours, including multiple windows in one day (for example 10:00–12:30 and 16:15–20:00). Date edits affect that date only and always win; the weekly template below the calendar repeats every week. Past days are view-only.

- Week and month schedules: below the calendar, week-long (Monday–Sunday) and month-long blocks set per-day hours or closed days across a date range in one save. Saves are atomic and validated (Monday-aligned weeks, calendar-month months, per-day window rules, no overlapping blocks of the same scope).
- Precedence for each date: day-specific hours > week schedule > month schedule > recurring weekly template > closed. The patient booking flow resolves availability with the same rule, so the dashboard and booking always agree.
- Fall-through: a week/month block covering a date applies only when it has an explicit entry for that date; otherwise lower layers apply. An explicit closed entry closes the day. Overlapping blocks of the same scope tiebreak by narrower range, then most recently created, then higher id.
- Calendar per-day override: expanding a day in the calendar edits that date only via that date's hours (day layer), which always takes precedence over any week/month block or weekly template.

- Hours, consultation lengths and patient start times all snap to 15 minutes.
- Patient start times step every 15 minutes; every consultation is 15, 30, 45 or 60 minutes.
- The dashboard home shows today's bookings, or a reminder to set hours when none are scheduled.

## Run locally

```bash
npm run dev
```

Open `http://localhost:3000`. The dashboard is at `/login`, and the public site is at `/`.

Run `npm run db:initialize` before starting the development server. Production startup runs it automatically.

## Administrator bootstrap

On first deployment, a PostgreSQL transaction creates the verified Better Auth user, password credential, administrator row and configuration marker. An existing identity at the configured address or an existing administrator without a marker causes initialization to fail. Subsequent deployments verify the marker and preserve the current password. After initialization you can remove `PASSWORD`. If you retain `USEREMAIL`, it must match the administrator.

Administrator passwords require at least 12 characters and at most 72 UTF-8 bytes.

## Password sign-in and recovery

The administrator signs in at `/login`. Patients register and sign in at `/signup`. A verification link confirms ownership of the patient email before login or claiming matching guest appointments. Google authorization connects the administrator's calendar.

PostgreSQL limits administrator sign-in to five credential attempts per source IP per ten minutes. A separate administrator-only bucket allows five attempts per ten minutes when the IP is unavailable. Patient sign-in allows five attempts per email per ten minutes, and signup allows three per email per hour. When trusted client IPs are available, each source can make thirty patient login attempts per ten minutes and ten signups per hour. Verification dispatch allows one message per email address and twenty across the site per minute. Email verification carries the requested destination through sign-in.

To identify source IPs, limit access to the Next.js origin to your ingress proxy and configure the proxy to overwrite a dedicated header with the verified client IP for every request. For example, an Nginx ingress that directly receives client connections can use `proxy_set_header X-Auth-Client-IP $remote_addr;` and the application can set `AUTH_TRUSTED_IP_HEADER=x-auth-client-ip`. With multiple ingress layers, configure the trusted proxy chain to resolve the client IP first. Leave the setting empty for direct deployments. Missing headers, lists of addresses and invalid addresses use the administrator fallback. Database counters use a hash of the IP for the source key.

1. The administrator requests a reset at `/forgot-password`. Valid email addresses receive the same response. Only the bootstrapped administrator receives a link.
2. PostgreSQL limits matching requests to one per 60 seconds and five per rolling 24 hours across instances.
3. The emailed link expires in 15 minutes and can be exchanged once at `/auth/callback` for an HTTP-only cookie scoped to `/reset-password`. A new reset link invalidates preceding links and cookies.
4. The form cookie is valid for 15 minutes. Saving the new password consumes the grant, updates the credential and revokes all administrator sessions in one transaction.

Authentication mail uses the server environment's `RESEND_API_KEY` and `EMAIL_FROM`. Verify the sender domain in Resend before deployment.

## Useful commands

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:auth
npm run test:deployment
npm start
```

## Deployment

1. Start the PostgreSQL and RustFS services or provision reachable managed equivalents. The object credentials need access to the configured bucket and permission to create it on first startup.
2. Verify the sending domain in Resend.
3. Set the production secrets and site URLs, including `DATABASE_URL`, the S3 settings, `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` and, when needed, `SITE_URL`.
4. Install the pinned dependencies with `bun install --frozen-lockfile`, build with `bun run build`, and start the Node.js application with `npm start`. The lockfile pins Next.js 16.4.6 and Better Auth 1.7.29. The supplied Compose file pins PostgreSQL 18.7 and RustFS 1.0.7 by image digest. Startup exits with an initialization error before serving requests if a required step fails.
5. Sign in with the configured email and initial password.
6. Exercise one password reset, then remove `PASSWORD` if you no longer need the first-run value.
7. If publishing providers are configured, verify their settings, research a keyword, save and preview a draft, and publish when ready.

Both runtime origins accept an optional trailing slash. Use only the scheme, hostname and optional port. The app resolves site links from `SITE_URL`, then `BETTER_AUTH_URL`, then a valid legacy `NEXT_PUBLIC_SITE_URL`, and finally `http://localhost:3000`. Next.js can freeze the legacy public variable during build. Set the runtime variables on each deployment to reuse a built artifact across origins.

Register the Google Calendar OAuth redirect URI using the `BETTER_AUTH_URL` origin and `/api/auth/google/callback`. For a split deployment with `SITE_URL=https://clinic.example` and `BETTER_AUTH_URL=https://dashboard.example`, register `https://dashboard.example/api/auth/google/callback`. Google returns the administrator to the host that receives the dashboard session cookie.

`npm run test:deployment` uses a disposable Docker Compose project to exercise a fresh deployment, interrupted initialization and persistent volumes.
