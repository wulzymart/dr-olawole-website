# Dr Olawole website

Personal website and private dashboard for Dr Olawole Olawale Martins. The public site includes profile, articles and consultation booking. The dashboard manages content, availability, bookings, payments, notifications and consultation notes.

## Requirements

- Node.js 22 or later
- npm
- A Supabase project
- A Resend account and a verified sending domain for password-reset email

## Install

```bash
npm install
```

## Environment

Copy the example file and replace every placeholder:

```bash
cp .env.example .env.local
```

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SITE_URL` | Canonical public origin used in recovery links. Use the production URL in production, with no path. |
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

Apply the migrations in this order, using the Supabase SQL editor or Supabase CLI:

1. `supabase/migrations/20261018000001_init.sql`
2. `supabase/migrations/20261018000002_harden.sql`
3. `supabase/migrations/20261130000001_password_reset_grants.sql`
4. `supabase/migrations/20261130000002_password_reset_rate_limit.sql`
5. `supabase/migrations/20261201000001_quarter_hour_grid.sql`
6. `supabase/migrations/20261202000001_set_date_hours.sql`
7. `supabase/migrations/20261203000001_drop_slot_interval.sql`
8. `supabase/migrations/20261204000001_booking_consultation_full.sql`
9. `supabase/migrations/20261205000001_booking_fix_wave.sql`
10. `supabase/migrations/20261206000001_consultation_records.sql`
11. `supabase/migrations/20261207000001_remove_legacy_consultation_notes.sql`

Migrations 3 and 4 are required for password reset. Migrations 5 to 7 lock scheduling to a 15-minute grid: times must fall on :00, :15, :30 or :45, consultation lengths must be multiples of 15 minutes, and date hours save atomically. Then apply `supabase/seed.sql` if you want the starter profile, consultation types and availability. Seed data does not create the administrator.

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
npm start
```

## Deployment

1. Create the Supabase project and apply the migrations listed above.
2. Verify the sending domain in Resend.
3. Set all required environment variables, including the production `NEXT_PUBLIC_SITE_URL`.
4. Deploy and start the Next.js server with Node.js so startup bootstrap can run.
5. Sign in with the configured email and initial password.
6. Exercise one password reset, then remove `PASSWORD` if you no longer need the first-run value.

The account is created only when the server runs with a reachable Supabase database and valid first-run configuration. Check deployment logs for the sanitized bootstrap failure reason if sign-in is unavailable.
