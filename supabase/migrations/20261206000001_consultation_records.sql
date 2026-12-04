create table public.consultation_records (
  booking_id uuid primary key references public.bookings (id) on delete restrict,
  note_ciphertext text not null,
  draft_ciphertext text not null,
  published_ciphertext text,
  legacy_ciphertext text,
  revision integer not null default 1 check (revision > 0),
  published_at timestamptz,
  check ((published_ciphertext is null) = (published_at is null))
);

alter table public.consultation_records enable row level security;
revoke all on public.consultation_records from public, anon, authenticated, service_role;
grant select, insert, update on public.consultation_records to service_role;

-- Preserve the previous editor's records until they can be encrypted by the server.
drop policy "admins manage consultation notes" on public.consultation_notes;
revoke all on public.consultation_notes from public, anon, authenticated, service_role;
grant select, update, delete on public.consultation_notes to service_role;
alter table public.consultation_notes
  drop constraint consultation_notes_booking_id_fkey,
  add constraint consultation_notes_booking_id_fkey
    foreign key (booking_id) references public.bookings (id) on delete restrict;

create function public.save_consultation_record(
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
      select p_booking_id, p_note_ciphertext, p_draft_ciphertext, p_published_ciphertext,
        case when p_published_ciphertext is not null then statement_timestamp() end
      where not exists (
        select 1 from public.consultation_notes as legacy where legacy.booking_id = p_booking_id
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

revoke all on function public.save_consultation_record(uuid, integer, text, text, text) from public, anon, authenticated;
grant execute on function public.save_consultation_record(uuid, integer, text, text, text) to service_role;

create function public.import_legacy_consultation_record(
  p_booking_id uuid,
  p_legacy_updated_at timestamptz,
  p_note_ciphertext text,
  p_draft_ciphertext text,
  p_legacy_ciphertext text
)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  if p_legacy_ciphertext is null then
    raise exception 'An encrypted legacy archive is required';
  end if;

  perform 1 from public.consultation_notes as legacy
    where legacy.booking_id = p_booking_id and legacy.updated_at = p_legacy_updated_at
    for update;
  if not found then
    return false;
  end if;

  insert into public.consultation_records (booking_id, note_ciphertext, draft_ciphertext, legacy_ciphertext)
  values (p_booking_id, p_note_ciphertext, p_draft_ciphertext, p_legacy_ciphertext)
  on conflict (booking_id) do nothing;
  if not found then
    return false;
  end if;

  delete from public.consultation_notes where booking_id = p_booking_id;
  return true;
end;
$$;

revoke all on function public.import_legacy_consultation_record(uuid, timestamptz, text, text, text) from public, anon, authenticated;
grant execute on function public.import_legacy_consultation_record(uuid, timestamptz, text, text, text) to service_role;
