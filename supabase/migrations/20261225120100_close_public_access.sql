-- Step 2 of 2: run this AFTER deploying the new version of the app.
-- It removes the open access that the old version relied on.

begin;

-- Anyone could read every user's email
drop policy if exists "Profiles are viewable by everyone" on public.profiles;

-- People could change the email on their own profile and receive invites meant
-- for someone else. The app never edits profiles.
drop policy if exists "Users can update own profile" on public.profiles;

-- Anyone could list every public document
drop policy if exists "Anyone can view public documents" on public.documents;

-- People could edit "anyone with the link can edit" documents without signing in
drop policy if exists "Anyone can update public editable documents" on public.documents;
drop policy if exists "Signed-in users can edit public editable documents" on public.documents;
create policy "Signed-in users can edit public editable documents"
  on public.documents for update
  to authenticated
  using (is_public and public_access_level = 'editor');

-- Access rules do nothing on a table unless this is on
alter table public.profiles enable row level security;
alter table public.documents enable row level security;
alter table public.document_collaborators enable row level security;

commit;
