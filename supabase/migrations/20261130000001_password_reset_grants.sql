-- Single-use authorization for the new-password page. Supabase verifies the
-- actual recovery link first; this table only binds that verified session to
-- one short-lived password-change attempt.

create table public.password_reset_grants (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);

alter table public.password_reset_grants enable row level security;

create index password_reset_grants_active_user_idx
  on public.password_reset_grants (user_id)
  where used_at is null;

-- No policies: only the server's service role may read or manage grants.
revoke all on public.password_reset_grants from anon, authenticated;
grant select, insert, update, delete on public.password_reset_grants to service_role;
