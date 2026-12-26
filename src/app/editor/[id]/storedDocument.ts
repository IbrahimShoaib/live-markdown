// Kept apart from liveDocument.ts, so that a document can be requested before
// the code for syncing it has loaded.

export type StoredUpdate = { id: number; data: string };

// Other people's public documents stay hidden unless a request names the one it
// wants, so that nobody can list them all. See supabase/migrations.
export const LINK_HEADER = "x-document-id";

/** Rows to ask for at once. Supabase returns at most 1000. */
export const PAGE_SIZE = 500;
