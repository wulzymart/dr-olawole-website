-- Database-backed throttling for password-reset email. The claim function is
-- serialized per administrator so concurrent server instances cannot both
-- send a reset email or exceed the daily cap.

create table public.password_reset_requests (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users (id) on delete cascade,
  requested_minute timestamptz not null,
  requested_at     timestamptz not null default now(),
  unique (user_id, requested_minute)
);

alter table public.password_reset_requests enable row level security;

create index password_reset_requests_user_time_idx
  on public.password_reset_requests (user_id, requested_at desc);

-- No policies: only the server's service role may read or manage this table.
revoke all on public.password_reset_requests from anon, authenticated;
grant select, insert, delete on public.password_reset_requests to service_role;

create or replace function public.claim_password_reset_request(
  p_user_id          uuid,
  p_cooldown_seconds integer default 60,
  p_daily_cap        integer default 5,
  p_retention_days   integer default 7
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := clock_timestamp();
begin
  if p_cooldown_seconds < 0 or p_daily_cap < 1 or p_retention_days < 1 then
    raise exception 'invalid password reset rate limit configuration';
  end if;

  -- Serialize claims for this administrator across application instances.
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  -- Opportunistic cleanup keeps the table small.
  delete from public.password_reset_requests
   where user_id = p_user_id
     and requested_at < v_now - make_interval(days => p_retention_days);

  if exists (
    select 1
      from public.password_reset_requests
     where user_id = p_user_id
       and requested_at > v_now - make_interval(secs => p_cooldown_seconds)
  ) then
    return 'cooldown';
  end if;

  if (
    select count(*)
      from public.password_reset_requests
     where user_id = p_user_id
       and requested_at > v_now - interval '24 hours'
  ) >= p_daily_cap then
    return 'daily_cap';
  end if;

  insert into public.password_reset_requests (user_id, requested_minute)
  values (p_user_id, date_trunc('minute', v_now));

  return 'allowed';
end;
$$;

revoke execute on function public.claim_password_reset_request(uuid, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.claim_password_reset_request(uuid, integer, integer, integer)
  to service_role;
