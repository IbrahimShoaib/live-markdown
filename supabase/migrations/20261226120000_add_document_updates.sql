-- Run this BEFORE deploying the version of the app that syncs edits.
-- It only adds things, so the current version keeps working.
--
-- A document used to be one text that every save replaced, so two people saving
-- at once lost edits. Now each save adds a small update, and the app combines
-- them (with Yjs). documents.content stays as a plain text copy.

begin;

create table public.document_updates (
  -- Saving locks the document first, so within a document a higher id always
  -- means a later save.
  id bigint generated always as identity primary key,
  document_id uuid not null references public.documents (id) on delete cascade,
  -- A Yjs update, as base64
  data text not null,
  created_at timestamptz not null default now()
);

create index document_updates_document_id_idx
  on public.document_updates (document_id, id);

-- ---------------------------------------------------------------------------
-- Reading: whoever can open the document. Writing: only the functions below.
-- ---------------------------------------------------------------------------

alter table public.document_updates enable row level security;

revoke all on public.document_updates from anon, authenticated;
grant select on public.document_updates to anon, authenticated;
grant select, insert, update, delete on public.document_updates to service_role;

create policy "Updates open with their document"
  on public.document_updates for select
  to anon, authenticated
  using (
    -- documents has its own access rules, so this only finds documents that the
    -- person asking can open. Public ones still need their link.
    exists (select 1 from public.documents d where d.id = document_id)
  );

-- ---------------------------------------------------------------------------
-- Writing
-- "security definer" lets these look past the access rules, so each one has to
-- check that the person asking can edit the document.
-- ---------------------------------------------------------------------------

-- Locks the document until the save is finished, so saves happen one at a time.
create function public.lock_document_for_edit(doc_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.can_edit_document(doc_id) then
    raise exception 'You cannot edit this document' using errcode = '42501';
  end if;
  perform 1 from public.documents where id = doc_id for update;
end;
$$;

-- Stores a document's existing text as its first update. Only the first person
-- to do this succeeds, because converting it twice would double the text.
create function public.start_document(doc_id uuid, update_data text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.lock_document_for_edit(doc_id);
  if exists (
    select 1 from public.document_updates where document_id = doc_id
  ) then
    return false;
  end if;
  insert into public.document_updates (document_id, data)
  values (doc_id, update_data);
  return true;
end;
$$;

-- Adds an edit, and refreshes the plain text copy.
create function public.save_document(
  doc_id uuid,
  update_data text,
  full_text text
)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  new_id bigint;
begin
  perform public.lock_document_for_edit(doc_id);
  if not exists (
    select 1 from public.document_updates where document_id = doc_id
  ) then
    raise exception 'This document has not been started';
  end if;
  insert into public.document_updates (document_id, data)
  values (doc_id, update_data)
  returning id into new_id;
  update public.documents set content = full_text where id = doc_id;
  return new_id;
end;
$$;

-- Swaps many small updates for one that contains them all, so that documents
-- stay quick to open. Does nothing if any of them is already gone, which means
-- that someone else merged them first.
create function public.merge_document_updates(
  doc_id uuid,
  update_ids bigint[],
  merged_data text
)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.lock_document_for_edit(doc_id);
  if cardinality(update_ids) = 0 or cardinality(update_ids) <> (
    select count(*)
    from public.document_updates
    where document_id = doc_id and id = any (update_ids)
  ) then
    return false;
  end if;
  delete from public.document_updates
  where document_id = doc_id and id = any (update_ids);
  insert into public.document_updates (document_id, data)
  values (doc_id, merged_data);
  return true;
end;
$$;

revoke execute on function
  public.lock_document_for_edit(uuid),
  public.start_document(uuid, text),
  public.save_document(uuid, text, text),
  public.merge_document_updates(uuid, bigint[], text)
  from public, anon, authenticated;
grant execute on function
  public.start_document(uuid, text),
  public.save_document(uuid, text, text),
  public.merge_document_updates(uuid, bigint[], text)
  to authenticated;

commit;
