-- Run this AFTER deploying the version of the app that syncs edits, and soon
-- after. The version before it can't save text any more once this has run.
--
-- A tab that was left open on the old version still saves by replacing the
-- whole text. The new version doesn't look at that, so the person would lose
-- their work without knowing. This makes the old tab show "Error saving".

begin;

-- Text can now only be saved with save_document(), which adds an edit
revoke update on public.documents from anon, authenticated;
grant update (title, is_public, public_access_level, updated_at)
  on public.documents to authenticated;

commit;
