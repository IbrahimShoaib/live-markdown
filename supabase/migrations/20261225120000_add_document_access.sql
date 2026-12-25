-- Step 1 of 2: run this BEFORE deploying the new version of the app.
-- It only adds things, so the old version keeps working.

begin;

-- ---------------------------------------------------------------------------
-- Who can view and edit a document
-- "security definer" lets these look past the access rules, so they must only
-- ever answer yes or no about the person asking.
-- ---------------------------------------------------------------------------

create or replace function public.can_view_document(doc_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.documents d
    where d.id = doc_id
      and (
        d.is_public
        or d.owner_id = auth.uid()
        or exists (
          select 1
          from public.document_collaborators c
          where c.document_id = d.id and c.user_id = auth.uid()
        )
      )
  );
$$;

create or replace function public.can_edit_document(doc_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.documents d
    where d.id = doc_id
      and (
        (d.is_public and d.public_access_level = 'editor')
        or d.owner_id = auth.uid()
        or exists (
          select 1
          from public.document_collaborators c
          where c.document_id = d.id
            and c.user_id = auth.uid()
            and c.role = 'editor'
        )
      )
  );
$$;

-- ---------------------------------------------------------------------------
-- Only the owner controls ownership and sharing
-- Access rules decide which rows someone can update, not which columns. Without
-- this, anyone who can edit a document can make themselves its owner.
-- ---------------------------------------------------------------------------

create or replace function public.protect_document_sharing()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  -- Only limit requests that come through the app's API
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if new.id is distinct from old.id
    or new.owner_id is distinct from old.owner_id
  then
    raise exception 'The owner of a document cannot be changed'
      using errcode = '42501';
  end if;

  if old.owner_id is distinct from auth.uid()
    and (
      new.is_public is distinct from old.is_public
      or new.public_access_level is distinct from old.public_access_level
    )
  then
    raise exception 'Only the owner can change how a document is shared'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists protect_document_sharing on public.documents;
create trigger protect_document_sharing
  before update on public.documents
  for each row execute function public.protect_document_sharing();

-- ---------------------------------------------------------------------------
-- Public documents open by link, without being listable
-- The app sends the ID from the link in a header. Without it, public documents
-- stay hidden, so nobody can ask for all of them.
-- ---------------------------------------------------------------------------

drop policy if exists "Public documents open with their link" on public.documents;
create policy "Public documents open with their link"
  on public.documents for select
  to anon, authenticated
  using (
    is_public
    and id::text = (
      nullif(current_setting('request.headers', true), '')::json
        ->> 'x-document-id'
    )
  );

-- ---------------------------------------------------------------------------
-- Emails: see only the people you share documents with
-- ---------------------------------------------------------------------------

drop policy if exists "People can see who they share documents with" on public.profiles;
create policy "People can see who they share documents with"
  on public.profiles for select
  to authenticated
  using (
    id = (select auth.uid())
    -- document_collaborators has its own access rules, so this only finds
    -- people on documents that the person asking can also open.
    or exists (
      select 1
      from public.document_collaborators c
      where c.user_id = profiles.id
    )
  );

-- Used to invite someone by email. Reads the sign-in email, not the profile,
-- because people were able to change the email on their profile.
create or replace function public.find_user_by_email(lookup_email text)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select id
  from auth.users
  where lower(email) = lower(trim(lookup_email))
  limit 1;
$$;

revoke execute on function public.find_user_by_email(text) from public, anon;
grant execute on function public.find_user_by_email(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Live editing: private channels named "document-<id>"
-- ---------------------------------------------------------------------------

create or replace function public.document_id_from_topic(topic text)
returns uuid
language sql immutable set search_path = ''
as $$
  select substring(
    topic from '^document-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$'
  )::uuid;
$$;

drop policy if exists "Viewers can follow live edits" on realtime.messages;
create policy "Viewers can follow live edits"
  on realtime.messages for select
  to anon, authenticated
  using (
    public.can_view_document(
      public.document_id_from_topic((select realtime.topic()))
    )
  );

drop policy if exists "Editors can send live edits" on realtime.messages;
create policy "Editors can send live edits"
  on realtime.messages for insert
  to authenticated
  with check (
    extension = 'broadcast'
    and public.can_edit_document(
      public.document_id_from_topic((select realtime.topic()))
    )
  );

drop policy if exists "Viewers can show they are here" on realtime.messages;
create policy "Viewers can show they are here"
  on realtime.messages for insert
  to authenticated
  with check (
    extension = 'presence'
    and public.can_view_document(
      public.document_id_from_topic((select realtime.topic()))
    )
  );

commit;
