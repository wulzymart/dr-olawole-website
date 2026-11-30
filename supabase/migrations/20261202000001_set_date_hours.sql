-- =====================================================================
-- Atomic date-hours write. Replaces the dashboard's delete-then-insert
-- round trips with a single transaction: existing rows for the date are
-- removed and the new windows inserted together, so a failed save can
-- never leave a date hour-less.
-- Service-role only, like expire_stale_holds. Validation (quarter-hour
-- grid, past dates) happens in the dashboard action; the table CHECK
-- constraints still reject off-grid times on new rows.
-- =====================================================================

create or replace function public.set_date_hours(p_on_date date, p_is_closed boolean, p_windows jsonb, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.availability_exceptions where on_date = p_on_date;
  if p_is_closed then
    insert into public.availability_exceptions (on_date, is_closed, start_time, end_time, note)
    values (p_on_date, true, null, null, nullif(p_note, ''));
  else
    insert into public.availability_exceptions (on_date, is_closed, start_time, end_time, note)
    select p_on_date, false, (w->>'start_time')::time, (w->>'end_time')::time, nullif(p_note, '')
      from jsonb_array_elements(p_windows) as w;
  end if;
end;
$$;

revoke execute on function public.set_date_hours(date, boolean, jsonb, text) from public, anon, authenticated;
grant execute on function public.set_date_hours(date, boolean, jsonb, text) to service_role;
