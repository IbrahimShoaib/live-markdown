-- The original tables, functions and access rules.
-- Only for setting up a NEW Supabase project. The live database already has all
-- of this, so running it there fails and changes nothing.
--
-- The first version also had rules that let anyone read every email and list
-- every public document. They are left out here, because
-- 20261225120100_close_public_access.sql removes them.

begin;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text,
  avatar_url text,
  updated_at timestamptz
);

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  title text not null default 'Untitled',
  content text not null default '',
  is_public boolean not null default false,
  public_access_level text check (public_access_level in ('viewer', 'editor')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.document_collaborators (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('viewer', 'editor')),
  created_at timestamptz not null default now(),
  unique (document_id, user_id)
);

-- Newer Supabase projects don't grant these by default. The access rules below
-- still decide which rows each person can reach.
grant select, insert, update, delete
  on public.profiles, public.documents, public.document_collaborators
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Create a profile when someone signs up
-- ---------------------------------------------------------------------------

create function public.handle_new_user()
returns trigger
language plpgsql security definer
as $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (
    new.id,
    new.email,
    new.raw_user_meta_data->>'full_name',
    new.raw_user_meta_data->>'avatar_url'
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Keep updated_at current
-- ---------------------------------------------------------------------------

create function public.update_modified_column()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger update_documents_modtime
  before update on public.documents
  for each row execute function public.update_modified_column();

-- ---------------------------------------------------------------------------
-- Access rules
-- The helpers are "security definer" so that the rules on documents and
-- document_collaborators can check each other without looping forever.
-- ---------------------------------------------------------------------------

create function public.is_document_owner(doc_id uuid)
returns boolean
language plpgsql security definer
as $$
begin
  return exists (
    select 1 from documents
    where id = doc_id and owner_id = auth.uid()
  );
end;
$$;

create function public.is_document_collaborator(
  doc_id uuid,
  check_role text default null
)
returns boolean
language plpgsql security definer
as $$
begin
  if check_role is null then
    return exists (
      select 1 from document_collaborators
      where document_id = doc_id and user_id = auth.uid()
    );
  else
    return exists (
      select 1 from document_collaborators
      where document_id = doc_id and user_id = auth.uid() and role = check_role
    );
  end if;
end;
$$;

alter table public.profiles enable row level security;
alter table public.documents enable row level security;
alter table public.document_collaborators enable row level security;

create policy "Owners have full access to their documents"
  on public.documents for all
  using (auth.uid() = owner_id);

create policy "Owners can insert documents"
  on public.documents for insert
  with check (auth.uid() = owner_id);

create policy "Collaborators can view documents"
  on public.documents for select
  using (public.is_document_collaborator(id));

create policy "Editors can update documents"
  on public.documents for update
  using (public.is_document_collaborator(id, 'editor'));

create policy "Owners can manage collaborators"
  on public.document_collaborators for all
  using (public.is_document_owner(document_id));

create policy "Collaborators can view co-collaborators"
  on public.document_collaborators for select
  using (public.is_document_collaborator(document_id));

-- Broadcasts database changes. The app doesn't use this today.
alter publication supabase_realtime add table public.documents;

commit;
