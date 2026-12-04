# Dr Olawole website

Personal website and private dashboard for Dr Olawole Olawale Martins. The public site includes profile, articles and consultation booking. The dashboard manages content, availability, bookings, payments, notifications and consultation notes.

## Requirements

- Node.js 22 or later
- Bun to install from the checked-in lockfile
- PostgreSQL 18 and RustFS or another S3-compatible object store
- Docker Compose if you are running the supplied PostgreSQL and RustFS services
- A Resend account and a verified sending domain for password-reset email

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
| `NEXT_PUBLIC_SITE_URL` | Canonical public origin used in recovery links. Use the production URL in production, with no path. |
| `DATABASE_URL` | Server-only PostgreSQL connection string. Use a direct connection or a session-mode pool. The application role needs to own the tables and run the migrations. |
| `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_PASSWORD` | Compose database identity and credentials. Match these in `DATABASE_URL` and percent-encode any reserved characters there. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` | Server-side S3 API URL, region and private media bucket. The region defaults to `us-east-1`. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Server-only credentials for the media bucket. Compose also uses them to configure RustFS. |
| `S3_FORCE_PATH_STYLE` | Defaults to `true` for the supplied RustFS service. Set it to `false` for a service configured for virtual-hosted bucket addressing. |
| `POSTGRES_BIND_HOST`, `POSTGRES_PORT`, `S3_BIND_HOST`, `S3_PORT` | Optional Compose host bindings. The services default to loopback on ports 5432 and 9000. |
| `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` | Public authentication origin and server-only signing secret. Use the production site origin and generate the secret with `openssl rand -base64 32`. |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anonymous key used by browser and RLS-bound server clients. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only key for bootstrap, recovery grants and trusted server operations. Never expose it to the browser. |
| `SETTINGS_ENCRYPTION_KEY` | 32-byte base64 key used to encrypt dashboard-managed integration secrets. Generate with `openssl rand -base64 32`. |
| `CONSULTATION_CLINICIAN_USER_ID` | Supabase Auth user UUID of the sole clinician. The account must also be a dashboard administrator. |
| `CONSULTATION_ENCRYPTION_KEYS` | Server-only JSON object mapping key IDs to base64-encoded 32-byte keys dedicated to consultation records. |
| `CONSULTATION_ENCRYPTION_ACTIVE_KEY_ID` | Case-sensitive key ID used for new consultation writes. Use up to 64 letters, digits, underscores or hyphens. |
| `USEREMAIL` | Email address for the single dashboard administrator. |
| `PASSWORD` | First-run password for that account. It is used only during initial bootstrap. |
| `RESEND_API_KEY` | Server-only Resend API key used for password-reset email. |
| `EMAIL_FROM` | Verified Resend sender, for example `Dr Olawole <hello@example.com>`. |
| `CRON_SECRET` | Bearer secret protecting the maintenance cron endpoint. |

`.env*` is ignored by git; `.env.example` is the only committed environment file. Never commit real credentials.

`USEREMAIL` and `PASSWORD` are intentionally empty in `.env.example`: a copied file cannot create an administrator with a known password. Set both to real values before the first deployment. Bootstrap reports `missing-config` until both are present.

## Database setup

For a local Compose deployment, set `POSTGRES_PASSWORD`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` in `.env.local`. Use a `DATABASE_URL` such as `postgresql://olawole:<encoded-password>@127.0.0.1:5432/olawole`. Then start the infrastructure:

```bash
docker compose --env-file .env.local config --quiet
docker compose --env-file .env.local up -d --wait
npm run db:initialize
```

Compose pins PostgreSQL 18.7 and RustFS 1.0.7. Named volumes retain the database and media objects when containers are recreated. PostgreSQL 18 writes under the mounted `/var/lib/postgresql` parent directory. For a separately hosted application, use its reachable private database and S3 addresses in the application environment and configure the host bindings as needed.

Initialization holds a session-level PostgreSQL advisory lock for the entire startup sequence. A direct connection or a session-mode pool keeps the same PostgreSQL session across transactions.

The initialization command locks the database across replicas, applies the checked-in Drizzle migrations, installs the starter profile, services and weekly hours once, and ensures the media bucket exists. Changes and deletions made through the dashboard persist after initialization reruns. Use `npm run db:generate -- --name <description>` after changing the Drizzle schema. The deployment package must include `drizzle/` and `scripts/initialize.ts`.

This deployment starts with a fresh database. The files under `supabase/` record the previous platform's schema and seed data.

## Consultation records

Generate a key using `openssl rand -base64 32`. Store it in the deployment's server-side secret store as the value for a key ID in `CONSULTATION_ENCRYPTION_KEYS` and set `CONSULTATION_ENCRYPTION_ACTIVE_KEY_ID` to that ID. Configure the clinician's Auth UUID and apply the consultation records migration before deploying the new app. The migration disables the old editor's database access, so schedule both steps together.

To rotate the write key, add the new key under a new ID to the keyring before changing the active ID. Keep earlier keys available for existing records and retained backups. Store a recovery copy of the keys separately from database backups. Verify recovery by restoring a test backup and its keyring in isolation and opening a fictional consultation and its published summary. The active key encrypts new writes.

The removal migration deletes the old notes table and any consultations imported from it, including edits to those imported records. Bookings and consultations created directly in the encrypted editor are preserved. Apply both consultation migrations before deploying this app version.

With the target Supabase URL and service role key configured locally, run `bun scripts/purge-legacy-note-uploads.ts --delete` to permanently delete the old editor's uploads under `notes/` in the `media` bucket. The database migration and storage command remove active copies. Older backups and previously sent emails are outside their scope.

## Scheduling

The dashboard Schedule page is a month calendar. Each day shows its open spans and booked-vs-free counts; expanding a day shows the timeline and lets you set that date's hours, including multiple windows in one day (for example 10:00–12:30 and 16:15–20:00). Date edits affect that date only; the weekly template below the calendar repeats every week. Past days are view-only.

- Hours, consultation lengths and patient start times all snap to 15 minutes.
- Patient start times step every 15 minutes; every consultation is 15, 30, 45 or 60 minutes.
- The dashboard home shows today's bookings, or a reminder to set hours when none are scheduled.

## Run locally

```bash
npm run dev
```

Open `http://localhost:3000`. The dashboard is at `/login`, and the public site is at `/`.

When the Node.js server starts, it initializes the administrator from `USEREMAIL` and `PASSWORD`. Use a development Supabase project first: running the app with production credentials can create the account in that project. If the first-run values are absent, the public site still runs and sign-in reports that it is unavailable.

## Administrator bootstrap

Bootstrap runs automatically at server startup and retries on login or reset requests if startup was temporarily unavailable. It is idempotent and create-only after success.

- On a fresh project, the account is created with a confirmed email and the `admins` row is added.
- On an existing magic-link installation, the matching account receives the environment password once and is recorded as initialized.
- Later changes to `PASSWORD` do not change the account password. Use the reset flow to change it.
- After successful initialization, `PASSWORD` may be removed from the deployment environment.
- If `USEREMAIL` remains configured, it must match the initialized account. Changing it causes bootstrap to fail closed rather than create a second administrator.
- To change the account email deliberately, update the Supabase Auth user and `app_config.admin_email` together, keep `bootstrap_admin_user_id` pointing at the same user, then update `USEREMAIL`. Do not simply point `USEREMAIL` at a new address.

Passwords require at least 12 characters and no more than 72 UTF-8 bytes. The byte limit comes from Supabase Auth's bcrypt constraint, so non-ASCII passwords can reach it before 72 characters.

## Password sign-in and recovery

Sign-in uses email and password through Supabase Auth. There is no public registration.

Password reset uses a Supabase recovery link delivered by Resend:

1. The administrator enters the configured email at `/forgot-password`.
2. The server returns the same generic response whether or not the address matches, and only the recorded administrator receives email.
3. Matching requests are throttled in PostgreSQL to one email per 60 seconds and at most five per rolling 24 hours, across all server instances. Throttled requests keep the same generic response.
4. The emailed link opens `/auth/callback`, which verifies the recovery token and creates a short-lived, single-use grant.
5. `/reset-password` requires both the verified recovery session and that grant. An ordinary dashboard session cannot change the password.
6. A successful change consumes the grant, expires the cookie, signs out globally and returns the administrator to `/login`.

Reset email uses `RESEND_API_KEY` and `EMAIL_FROM`, not dashboard-managed email secrets, so recovery works before the first dashboard configuration. Verify the sender domain in Resend before deployment.

## Useful commands

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:deployment
npm start
```

## Deployment

1. Start the PostgreSQL and RustFS services or provision reachable managed equivalents. The object credentials need access to the configured bucket and permission to create it on first startup.
2. Verify the sending domain in Resend.
3. Set the production secrets and site URLs, including `DATABASE_URL`, the S3 settings, `BETTER_AUTH_URL` and `NEXT_PUBLIC_SITE_URL`.
4. Install from the lockfile, run `npm run build` and start the Node.js application with `npm start`. Startup exits with an initialization error before serving requests if a required step fails.
5. Sign in with the configured email and initial password.
6. Exercise one password reset, then remove `PASSWORD` if you no longer need the first-run value.

`npm run test:deployment` uses a disposable Docker Compose project to exercise a fresh deployment, interrupted initialization and persistent volumes.
