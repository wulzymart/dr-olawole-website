-- =====================================================================
-- Booking consultation full build: database foundation (Task 1).
--
-- Adds USD-required services pricing, booking biodata + Google sync +
-- patient ownership + refund bookkeeping, patient profiles with RLS,
-- patient booking reads (own rows only), Google OAuth CSRF states, and
-- the Google Calendar link on private settings.
--
-- Apply:  supabase db push   (or: psql -v ON_ERROR_STOP=1 -f this-file)
-- The whole file runs in one transaction: any failure rolls everything
-- back. Rollback check: BEGIN; \i this-file; verify; ROLLBACK.
--
-- NOTE on ordering: this file is timestamped 20261204 so it sorts after
-- 20261203000001_drop_slot_interval.sql. The task brief named it
-- 20261202000001, but that timestamp is already taken by
-- 20261202000001_set_date_hours.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. USD price becomes required.
--
-- NO placeholder backfill: the deployer must set real USD prices in
-- dashboard Services first. This block aborts the migration with a clear
-- message while any NULL remains (per the pre-flight ruling, 0 is
-- forbidden as a placeholder — 0 means "free in USD", set deliberately
-- per consultation type, never as a filler).
-- ---------------------------------------------------------------------
do $$
declare
  n integer;
begin
  select count(*) into n from public.services where price_usd_cents is null;
  if n > 0 then
    raise exception
      'Migration blocked: % service(s) still have NULL price_usd_cents. Set a real USD price for every consultation type in dashboard Services, then re-run. Placeholder 0 is forbidden.',
      n;
  end if;
end
$$;

alter table public.services alter column price_usd_cents set not null;

comment on column public.services.price_usd_cents is
  'USD price in cents (0 = free for patients paying in USD). Required for every consultation type.';

-- ---------------------------------------------------------------------
-- 2. Bookings: patient biodata, Google sync state, patient ownership,
--    and refund bookkeeping. All nullable except the two status flags,
--    which default so existing insert paths keep working unchanged.
-- ---------------------------------------------------------------------
alter table public.bookings
  add column patient_age integer
    check (patient_age is null or (patient_age between 0 and 130)),
  add column patient_gender text
    check (patient_gender is null or patient_gender in ('Female', 'Male', 'Other', 'Prefer not to say')),
  add column patient_address text,
  add column google_event_id text,
  add column calendar_status text not null default 'none'
    check (calendar_status in ('none', 'pending', 'synced', 'failed')),
  add column user_id uuid references auth.users (id) on delete set null,
  add column refund_status text not null default 'none'
    check (refund_status in ('none', 'pending', 'succeeded', 'failed', 'manual')),
  add column refund_amount_minor integer
    check (refund_amount_minor is null or refund_amount_minor >= 0),
  add column cancelled_by text
    check (cancelled_by is null or cancelled_by in ('patient', 'doctor'));

-- Lookup for the "patients read own bookings" policy below.
create index bookings_user_idx on public.bookings (user_id);

-- ---------------------------------------------------------------------
-- 3. Private settings: gateway display mode + Google Calendar link.
-- ---------------------------------------------------------------------
alter table public.private_settings
  add column google_calendar jsonb;

-- Rows written before display_mode existed keep every current key and
-- gain the default. New rows are always written with display_mode by
-- the dashboard (Task 2 makes it required in savePayments).
update public.private_settings
   set payments = coalesce(payments, '{}'::jsonb) || '{"display_mode": "both"}'::jsonb
 where not (coalesce(payments, '{}'::jsonb) ? 'display_mode');

-- NOTE: stored payments JSON may still carry the legacy bank_transfer
-- key until Task 2 removes the bank-transfer path and its UI.

comment on column public.private_settings.google_calendar is
  'Google Calendar sync target: {"connected_email": ..., "calendar_id": ...}. NULL = not connected.';

-- ---------------------------------------------------------------------
-- 4. Patient profiles: exactly one row per account (user_id PK).
--    Task 3 owns signup, prefill, and linking guest bookings.
-- ---------------------------------------------------------------------
create table public.patient_profiles (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  full_name  text,
  age        integer check (age is null or (age between 0 and 130)),
  gender     text check (gender is null or gender in ('Female', 'Male', 'Other', 'Prefer not to say')),
  phone      text,
  address    text,
  email      text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.patient_profiles enable row level security;

-- Patients read and maintain only their own profile. Rows are created by
-- the server (service role) at signup, so there is deliberately no
-- patient insert policy; admins work through the service role.
create policy "patients read own profile" on public.patient_profiles
  for select using (user_id = auth.uid());
create policy "patients update own profile" on public.patient_profiles
  for update using (user_id = auth.uid()) with check (user_id = auth.uid());

create trigger patient_profiles_updated before update on public.patient_profiles
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- 5. Booking reads for patients: own rows only (user_id = auth.uid()).
--    No insert/update/delete policies: patients never write bookings
--    directly — reschedule/cancel go through server actions (Task 4)
--    with the service role. Guest rows (user_id IS NULL) stay invisible
--    to every signed-in patient. The "admins manage bookings" policy is
--    unchanged.
-- ---------------------------------------------------------------------
create policy "patients read own bookings" on public.bookings
  for select using (user_id = auth.uid());

-- ---------------------------------------------------------------------
-- 6. Google OAuth CSRF states: server-only, short-lived rows consumed
--    by the OAuth callback (Task 5). Same pattern as the password-reset
--    tables: RLS on, no policies, service role only.
-- ---------------------------------------------------------------------
create table public.google_oauth_states (
  state         text primary key,
  admin_user_id uuid not null references auth.users (id) on delete cascade,
  expires_at    timestamptz not null,
  created_at    timestamptz not null default now()
);
alter table public.google_oauth_states enable row level security;
-- No policies: only the server's service role may read or manage states.
revoke all on public.google_oauth_states from anon, authenticated;
grant select, insert, delete on public.google_oauth_states to service_role;

-- ---------------------------------------------------------------------
-- 7. Google token storage (no new table by design).
--
-- Tokens live ONLY in public.integration_secrets (AES-256-GCM via
-- src/lib/secrets.ts), which has RLS enabled and no policies, so only
-- the server (service role) can read or write:
--   'google_refresh_token' : the long-lived OAuth refresh token.
--   'google_access_token'  : one JSON row {"access_token": ...,
--                            "expires_at": ...}; short-lived, refreshed
--                            server-side before use (expiry stored in the
--                            same row, not as a separate key).
-- Never add token columns to private_settings or any client-readable
-- table: connected_email/calendar_id are the only Google fields there.
-- ---------------------------------------------------------------------
-- (no DDL: integration_secrets already exists)
