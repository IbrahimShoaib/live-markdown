import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const MIGRATIONS = path.resolve(import.meta.dirname, "../../supabase/migrations");

/** The parts of a Supabase project that our migrations expect to be there. */
const SUPABASE = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  -- Many Supabase projects open up everything new unless a migration closes it
  alter default privileges in schema public
    grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public
    grant execute on functions to anon, authenticated, service_role;

  create schema auth;
  grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users (
    id uuid primary key,
    email text,
    raw_user_meta_data jsonb not null default '{}'
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
  $$;

  create schema realtime;
  grant usage on schema realtime to anon, authenticated, service_role;
  create table realtime.messages (
    id bigint generated always as identity,
    topic text not null,
    extension text not null
  );
  alter table realtime.messages enable row level security;
  grant select, insert on realtime.messages to anon, authenticated;
  create function realtime.topic() returns text language sql stable as $$
    select nullif(current_setting('realtime.topic', true), '');
  $$;

  create publication supabase_realtime;
`;

export const people = {
  owner: "00000000-0000-4000-8000-000000000001",
  editor: "00000000-0000-4000-8000-000000000002",
  viewer: "00000000-0000-4000-8000-000000000003",
  stranger: "00000000-0000-4000-8000-000000000004",
};
export type Person = keyof typeof people | "nobody";

export const docs = {
  private: "10000000-0000-4000-8000-000000000001",
  publicView: "10000000-0000-4000-8000-000000000002",
  publicEdit: "10000000-0000-4000-8000-000000000003",
};

/**
 * An in-memory Postgres with every migration applied, plus sample data. Pass a
 * file name to stop after that migration.
 */
export async function createDatabase(last = "~") {
  const db = new PGlite();
  await db.exec(SUPABASE);
  for (const file of readdirSync(MIGRATIONS).sort()) {
    if (file > last) break;
    await db.exec(readFileSync(path.join(MIGRATIONS, file), "utf8"));
  }
  await resetData(db);
  return db;
}

/** Puts the sample people and documents back as they were. */
export async function resetData(db: PGlite) {
  // Everything belongs to a person, so this empties every table
  await db.exec("truncate auth.users cascade");
  for (const [name, id] of Object.entries(people)) {
    await db.query("insert into auth.users (id, email) values ($1, $2)", [
      id,
      `${name}@x.com`,
    ]);
  }
  await db.query(
    `insert into documents (id, owner_id, title, content, is_public, public_access_level)
     values ($1, $4, 'Private', 'secret', false, null),
            ($2, $4, 'Public view', 'open', true, 'viewer'),
            ($3, $4, 'Public edit', 'open', true, 'editor')`,
    [docs.private, docs.publicView, docs.publicEdit, people.owner],
  );
  await db.query(
    `insert into document_collaborators (document_id, user_id, role)
     values ($1, $2, 'editor'), ($1, $3, 'viewer')`,
    [docs.private, people.editor, people.viewer],
  );
}

type Options = {
  /** The document ID the app sends along when opening a link. */
  link?: string;
  /** The live channel being joined. */
  topic?: string;
};

/**
 * Runs one statement as a person using the app, then undoes it, so that every
 * test starts from the same data. Returns the rows.
 */
export const runAs = <Row = Record<string, unknown>>(
  db: PGlite,
  person: Person,
  sql: string,
  params: unknown[] = [],
  options: Options = {},
) => run<Row>(db, person, sql, params, options, false);

/** Like `runAs`, but keeps the changes. */
export const saveAs = <Row = Record<string, unknown>>(
  db: PGlite,
  person: Person,
  sql: string,
  params: unknown[] = [],
) => run<Row>(db, person, sql, params, {}, true);

async function run<Row>(
  db: PGlite,
  person: Person,
  sql: string,
  params: unknown[],
  { link, topic }: Options,
  keep: boolean,
) {
  let rows: Row[] = [];
  await db.transaction(async (tx) => {
    const set = (name: string, value: string) =>
      tx.query("select set_config($1, $2, true)", [name, value]);
    await set(
      "request.jwt.claim.sub",
      person === "nobody" ? "" : people[person],
    );
    await set(
      "request.headers",
      JSON.stringify(link ? { "x-document-id": link } : {}),
    );
    await set("realtime.topic", topic ?? "");
    await tx.exec(
      `set local role ${person === "nobody" ? "anon" : "authenticated"}`,
    );
    rows = (await tx.query<Row>(sql, params)).rows;
    if (!keep) await tx.rollback();
  });
  return rows;
}
