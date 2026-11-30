-- =====================================================================
-- Removes the retired slot_interval_minutes setting. Start times step
-- every 15 minutes unconditionally now (see grid.ts); the column, its
-- backfill and its fixed-15 check are dead weight. Runs after
-- 20261201000001, which is the last migration to reference the column.
-- =====================================================================

alter table public.private_settings drop constraint if exists private_settings_slot_interval_fixed;
alter table public.private_settings drop column if exists slot_interval_minutes;
