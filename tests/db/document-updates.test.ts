import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import {
  createDatabase,
  docs,
  people,
  resetData,
  runAs,
  saveAs,
  type Person,
} from "./database";

// Live edits are stored as a list of small updates instead of one text that the
// last save replaces.

let db: PGlite;
beforeAll(async () => {
  db = await createDatabase();
});
beforeEach(() => resetData(db));
afterAll(() => db.close());

const start = (person: Person, id: string, data = "start") =>
  saveAs<{ started: boolean }>(
    db,
    person,
    "select start_document($1, $2) as started",
    [id, data],
  ).then((rows) => rows[0].started);

const save = (person: Person, id: string, data: string, text = "text") =>
  saveAs<{ id: number }>(db, person, "select save_document($1, $2, $3) as id", [
    id,
    data,
    text,
  ]).then((rows) => rows[0].id);

const merge = (person: Person, id: string, ids: number[], data: string) =>
  saveAs<{ merged: boolean }>(
    db,
    person,
    "select merge_document_updates($1, $2, $3) as merged",
    [id, ids, data],
  ).then((rows) => rows[0].merged);

const stored = async (id: string) =>
  (
    await db.query<{ data: string }>(
      "select data from document_updates where document_id = $1 order by id",
      [id],
    )
  ).rows.map((row) => row.data);

describe("saving", () => {
  test("two people saving at once both keep their edits", async () => {
    await start("owner", docs.private);
    await save("owner", docs.private, "from owner");
    await save("editor", docs.private, "from editor");
    expect(await stored(docs.private)).toEqual([
      "start",
      "from owner",
      "from editor",
    ]);
  });

  test("saving also keeps a plain text copy", async () => {
    await start("owner", docs.private);
    await save("editor", docs.private, "edit", "new text");
    const { rows } = await db.query(
      "select content, updated_at > created_at as newer from documents where id = $1",
      [docs.private],
    );
    expect(rows).toEqual([{ content: "new text", newer: true }]);
  });

  test("an old document is only converted once", async () => {
    expect(await start("owner", docs.private, "first")).toBe(true);
    expect(await start("editor", docs.private, "second")).toBe(false);
    expect(await stored(docs.private)).toEqual(["first"]);
  });

  test("edits are refused until the old text is converted", async () => {
    await expect(save("owner", docs.private, "edit")).rejects.toThrow(
      /has not been started/,
    );
    expect(await stored(docs.private)).toEqual([]);
  });

  test("deleting a document deletes its updates", async () => {
    await start("owner", docs.private);
    await db.query("delete from documents where id = $1", [docs.private]);
    expect(await stored(docs.private)).toEqual([]);
  });
});

describe("merging many updates into one", () => {
  let ids: number[];
  beforeEach(async () => {
    await start("owner", docs.private);
    await save("owner", docs.private, "a");
    ids = (
      await db.query<{ id: number }>("select id from document_updates")
    ).rows.map((row) => row.id);
  });

  test("keeps updates that arrived meanwhile", async () => {
    await save("editor", docs.private, "late");
    expect(await merge("owner", docs.private, ids, "merged")).toBe(true);
    expect((await stored(docs.private)).sort()).toEqual(["late", "merged"]);
  });

  test("does nothing if someone else already merged them", async () => {
    await merge("owner", docs.private, ids, "merged");
    expect(await merge("editor", docs.private, ids, "again")).toBe(false);
    expect(await stored(docs.private)).toEqual(["merged"]);
  });

  test("can't touch another document's updates", async () => {
    await start("stranger", docs.publicEdit, "open");
    expect(await merge("stranger", docs.publicEdit, ids, "gone")).toBe(false);
    expect(await stored(docs.private)).toEqual(["start", "a"]);
    expect(await stored(docs.publicEdit)).toEqual(["open"]);
  });
});

describe("who can save", () => {
  test.each<[Person, string, boolean]>([
    ["owner", docs.private, true],
    ["editor", docs.private, true],
    ["viewer", docs.private, false],
    ["stranger", docs.private, false],
    ["nobody", docs.private, false],
    ["stranger", docs.publicView, false],
    ["stranger", docs.publicEdit, true],
    ["nobody", docs.publicEdit, false],
  ])("%s on %s = %s", async (person, id, allowed) => {
    const all = async () => {
      await start(person, id);
      const update = await save(person, id, "edit");
      await merge(person, id, [update - 1, update], "merged");
    };
    if (allowed) {
      await all();
      expect(await stored(id)).toEqual(["merged"]);
      return;
    }
    await db.query(
      "insert into document_updates (document_id, data) values ($1, 'start')",
      [id],
    );
    await expect(start(person, id)).rejects.toThrow(/permission|cannot edit/);
    await expect(save(person, id, "x")).rejects.toThrow(
      /permission|cannot edit/,
    );
    await expect(merge(person, id, [1], "x")).rejects.toThrow(
      /permission|cannot edit/,
    );
    expect(await stored(id)).toEqual(["start"]);
  });

  test("nobody can change the stored updates directly", async () => {
    await start("owner", docs.private);
    for (const sql of [
      `insert into document_updates (document_id, data) values ('${docs.private}', 'x')`,
      "update document_updates set data = 'x'",
      "delete from document_updates",
    ]) {
      await expect(runAs(db, "owner", sql)).rejects.toThrow(
        /permission denied/,
      );
    }
  });
});

describe("who can read", () => {
  beforeEach(async () => {
    for (const id of Object.values(docs)) await start("owner", id, id);
  });
  const read = async (person: Person, link?: string) =>
    (
      await runAs<{ data: string }>(
        db,
        person,
        "select data from document_updates order by id",
        [],
        { link },
      )
    ).map((row) => row.data);

  test("people read the updates of documents they can open", async () => {
    expect(await read("owner")).toEqual(Object.values(docs));
    expect(await read("editor")).toEqual([docs.private]);
    expect(await read("viewer")).toEqual([docs.private]);
  });

  test.each<Person>(["stranger", "nobody"])(
    "%s needs the link, and only sees that public document",
    async (person) => {
      expect(await read(person)).toEqual([]);
      expect(await read(person, docs.private)).toEqual([]);
      expect(await read(person, docs.publicView)).toEqual([docs.publicView]);
    },
  );
});

describe("saving the old way, by replacing the whole text", () => {
  const replaceText = (database: PGlite, person: Person) =>
    runAs(
      database,
      person,
      "update documents set content = 'old tab', updated_at = now() where id = $1 returning id",
      [docs.private],
    );

  test("works until the second file is run, so the old app can be replaced", async () => {
    const before = await createDatabase(
      "20261226120000_add_document_updates.sql",
    );
    expect(await replaceText(before, "editor")).toHaveLength(1);
    await before.close();
  });

  test("is refused after that, so an old tab can't undo newer edits", async () => {
    for (const person of ["owner", "editor"] as const) {
      await expect(replaceText(db, person)).rejects.toThrow(
        /permission denied/,
      );
    }
  });

  test("titles and sharing can still be changed", async () => {
    const change =
      "update documents set title = 'New', updated_at = now(), is_public = true, public_access_level = 'viewer' where id = $1 returning title";
    expect(await runAs(db, "owner", change, [docs.private])).toEqual([
      { title: "New" },
    ]);
    const rename =
      "update documents set title = 'New', updated_at = now() where id = $1 returning title";
    expect(await runAs(db, "editor", rename, [docs.private])).toEqual([
      { title: "New" },
    ]);
  });

  test("documents can still be created", async () => {
    expect(
      await runAs(
        db,
        "stranger",
        "insert into documents (owner_id, title) values ($1, 'New') returning id",
        [people.stranger],
      ),
    ).toHaveLength(1);
  });
});
