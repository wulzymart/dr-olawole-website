-- =====================================================================
-- Quarter-hour scheduling grid.
-- Locks slot stepping to 15 minutes, requires consultation lengths in
-- 15-minute steps, and constrains availability times to :00/:15/:30/:45.
-- Seed data (09:00-17:00, 15/30/60-minute services) already complies.
-- Constraints are NOT VALID so pre-existing off-grid rows stay readable;
-- Postgres still enforces them on every new or updated row.
-- =====================================================================

update public.private_settings set slot_interval_minutes = 15 where id = 1;

alter table public.private_settings drop constraint if exists private_settings_slot_interval_minutes_check;
alter table public.private_settings add constraint private_settings_slot_interval_fixed check (slot_interval_minutes = 15) not valid;

alter table public.services drop constraint if exists services_duration_minutes_check;
alter table public.services add constraint services_duration_quarter_hour check (duration_minutes between 15 and 480 and duration_minutes % 15 = 0) not valid;

alter table public.availability_rules add constraint availability_rules_quarter_hour check (
  extract(minute from start_time) in (0, 15, 30, 45)
  and extract(minute from end_time) in (0, 15, 30, 45)
  and extract(second from start_time) = 0
  and extract(second from end_time) = 0
) not valid;

alter table public.availability_exceptions add constraint availability_exceptions_quarter_hour check (
  start_time is null or (
    extract(minute from start_time) in (0, 15, 30, 45)
    and extract(minute from end_time) in (0, 15, 30, 45)
  )
) not valid;
