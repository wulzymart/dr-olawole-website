begin;

-- Stop imports before purging the source and records derived from it.
drop function public.import_legacy_consultation_record(uuid, timestamptz, text, text, text);
lock table public.consultation_records in access exclusive mode;
delete from public.consultation_records where legacy_ciphertext is not null;
alter table public.consultation_records drop column legacy_ciphertext;
drop table public.consultation_notes;

create or replace function public.save_consultation_record(
  p_booking_id uuid,
  p_expected_revision integer,
  p_note_ciphertext text,
  p_draft_ciphertext text,
  p_published_ciphertext text
)
returns table (revision integer, published_at timestamptz)
language plpgsql
set search_path = ''
as $$
begin
  if p_expected_revision = 0 then
    return query
      insert into public.consultation_records as recorded (
        booking_id, note_ciphertext, draft_ciphertext, published_ciphertext, published_at
      )
      values (
        p_booking_id, p_note_ciphertext, p_draft_ciphertext, p_published_ciphertext,
        case when p_published_ciphertext is not null then statement_timestamp() end
      )
      on conflict (booking_id) do nothing
      returning recorded.revision, recorded.published_at;
  else
    return query
      update public.consultation_records as recorded
      set note_ciphertext = p_note_ciphertext,
          draft_ciphertext = p_draft_ciphertext,
          published_ciphertext = coalesce(p_published_ciphertext, recorded.published_ciphertext),
          published_at = case when p_published_ciphertext is null then recorded.published_at else statement_timestamp() end,
          revision = recorded.revision + 1
      where recorded.booking_id = p_booking_id and recorded.revision = p_expected_revision
      returning recorded.revision, recorded.published_at;
  end if;
end;
$$;


commit;
