begin;

insert into public.bookings (
  id, reference, access_token, service_name, duration_minutes, amount_minor,
  patient_name, patient_email, patient_phone, meeting_mode, consent_at, start_at, end_at, status
) values
  ('9cd287b0-8350-4e48-876d-5bc01b94adbb', 'TEST-RECORD', 'fictional', 'Test consultation', 30, 0,
   'Fictional Patient', 'record@example.test', '000', 'phone', now(), now(), now() + interval '30 minutes', 'completed');

do $$
declare
  booking constant uuid := '9cd287b0-8350-4e48-876d-5bc01b94adbb';
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated'] loop
    if has_table_privilege(role_name, 'public.consultation_records', 'SELECT,INSERT,UPDATE,DELETE')
      or has_function_privilege(role_name, 'public.save_consultation_record(uuid,integer,text,text,text)', 'EXECUTE') then
      raise exception 'Browser role has direct consultation access: %', role_name;
    end if;
  end loop;

  if (select revision from public.save_consultation_record(booking, 0, 'sealed note', 'sealed draft', 'sealed publication')) is distinct from 1 then
    raise exception 'First save did not start revision 1';
  end if;
  if exists (select from public.save_consultation_record(booking, 0, 'competitor', 'competitor', 'competitor')) then
    raise exception 'A duplicate first writer overwrote the record';
  end if;
  if (select revision from public.save_consultation_record(booking, 1, 'new note', 'new draft', null)) is distinct from 2 then
    raise exception 'Private save did not increment the revision';
  end if;
  if exists (select from public.save_consultation_record(booking, 1, 'stale note', 'stale draft', 'stale publication')) then
    raise exception 'Stale publication overwrote the record';
  end if;
  begin
    perform public.save_consultation_record(booking, 2, null, 'failed draft', 'failed publication');
    raise exception 'Invalid publication unexpectedly succeeded';
  exception when not_null_violation then
    null;
  end;
  if not exists (
    select from public.consultation_records
    where booking_id = booking and revision = 2 and note_ciphertext = 'new note'
      and draft_ciphertext = 'new draft' and published_ciphertext = 'sealed publication' and published_at is not null
  ) then
    raise exception 'Private edits or failed publication changed the published snapshot';
  end if;

  begin
    delete from public.bookings where id = booking;
    raise exception 'Booking deletion did not protect encrypted documentation';
  exception when restrict_violation or foreign_key_violation then
    null;
  end;
end;
$$;

set local role service_role;
do $$
begin
  if (select revision from public.save_consultation_record(
    '9cd287b0-8350-4e48-876d-5bc01b94adbb', 2, 'service role note', 'service role draft', null
  )) is distinct from 3 then
    raise exception 'Service role could not save a consultation';
  end if;
end;
$$;
reset role;

rollback;
