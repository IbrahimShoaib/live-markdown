import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createDatabase, docs, people, runAs, type Person } from "./database";

// Runs the real migrations on an in-memory Postgres. A write blocked by access
// rules either changes no rows or fails with "row-level security". Without any
// permission on the table or column, it fails with "permission denied".

let db: PGlite;
beforeAll(async () => {
  db = await createDatabase();
});
afterAll(() => db.close());

const BLOCKED = /row-level security/;
const everyone: Person[] = ["owner", "editor", "viewer", "stranger", "nobody"];

describe("reading documents", () => {
  const read = async (person: Person, id: string, link?: string) =>
    (
      await runAs(db, person, "select id from documents where id = $1", [id], {
        link,
      })
    ).length === 1;

  test.each<[Person, boolean]>([
    ["owner", true],
    ["editor", true],
    ["viewer", true],
    ["stranger", false],
    ["nobody", false],
  ])("a private document: %s can read = %s", async (person, allowed) => {
    expect(await read(person, docs.private)).toBe(allowed);
    // Knowing the link doesn't help
    expect(await read(person, docs.private, docs.private)).toBe(allowed);
  });

  test.each(everyone)("%s can open a public document by link", async (who) => {
    expect(await read(who, docs.publicView, docs.publicView)).toBe(true);
  });

  test.each<Person>(["stranger", "nobody"])(
    "%s can't list public documents",
    async (person) => {
      const list = "select id from documents";
      expect(await runAs(db, person, list)).toEqual([]);
      // One link only opens that one document
      expect(
        await runAs(db, person, list, [], { link: docs.publicView }),
      ).toEqual([{ id: docs.publicView }]);
    },
  );
});

describe("changing documents", () => {
  // Saving text has its own tests, in document-updates.test.ts
  const edit = (person: Person, id: string) =>
    runAs(
      db,
      person,
      "update documents set title = 'new' where id = $1 returning id",
      [id],
      { link: id },
    ).then(
      (rows) => rows.length === 1,
      (error: Error) => {
        expect(error.message).toMatch(/permission denied/);
        return false;
      },
    );

  test.each<[Person, boolean]>([
    ["owner", true],
    ["editor", true],
    ["viewer", false],
    ["stranger", false],
    ["nobody", false],
  ])("a private document: %s can edit = %s", async (person, allowed) => {
    expect(await edit(person, docs.private)).toBe(allowed);
  });

  test("a view-only public document can't be edited by strangers", async () => {
    expect(await edit("stranger", docs.publicView)).toBe(false);
  });

  test("an editable public document needs a signed-in person", async () => {
    expect(await edit("stranger", docs.publicEdit)).toBe(true);
    expect(await edit("nobody", docs.publicEdit)).toBe(false);
  });

  test("an editor can't take over a document", async () => {
    await expect(
      runAs(db, "editor", "update documents set owner_id = $1 where id = $2", [
        people.editor,
        docs.private,
      ]),
    ).rejects.toThrow(/permission denied/);
  });

  test("only the owner can change how a document is shared", async () => {
    const share =
      "update documents set is_public = true where id = $1 returning id";
    expect(await runAs(db, "owner", share, [docs.private])).toHaveLength(1);
    await expect(runAs(db, "editor", share, [docs.private])).rejects.toThrow(
      /Only the owner/,
    );
  });

  test("only the owner can delete a document", async () => {
    const remove = "delete from documents where id = $1 returning id";
    expect(await runAs(db, "owner", remove, [docs.private])).toHaveLength(1);
    for (const person of ["editor", "viewer", "stranger", "nobody"] as const) {
      expect(await runAs(db, person, remove, [docs.private])).toEqual([]);
    }
  });

  test("nobody can create a document in someone else's name", async () => {
    const create = "insert into documents (owner_id) values ($1) returning id";
    expect(await runAs(db, "stranger", create, [people.stranger])).toHaveLength(
      1,
    );
    await expect(
      runAs(db, "stranger", create, [people.owner]),
    ).rejects.toThrow(BLOCKED);
  });
});

describe("sharing", () => {
  const invite =
    "insert into document_collaborators (document_id, user_id, role) values ($1, $2, 'editor') returning id";

  test("only the owner can invite people", async () => {
    const values = [docs.private, people.stranger];
    expect(await runAs(db, "owner", invite, values)).toHaveLength(1);
    for (const person of ["editor", "viewer", "stranger"] as const) {
      await expect(runAs(db, person, invite, values)).rejects.toThrow(BLOCKED);
    }
  });

  test("a viewer can't make themselves an editor", async () => {
    expect(
      await runAs(
        db,
        "viewer",
        "update document_collaborators set role = 'editor' where user_id = $1 returning id",
        [people.viewer],
      ),
    ).toEqual([]);
  });

  test("strangers can't see who a document is shared with", async () => {
    const list = "select user_id from document_collaborators";
    expect(await runAs(db, "viewer", list)).toHaveLength(2);
    expect(await runAs(db, "stranger", list)).toEqual([]);
  });
});

describe("emails", () => {
  const emails = async (person: Person) =>
    (
      await runAs<{ email: string }>(
        db,
        person,
        "select email from profiles order by email",
      )
    ).map((row) => row.email);

  test("people only see emails of those they share documents with", async () => {
    expect(await emails("owner")).toEqual([
      "editor@x.com",
      "owner@x.com",
      "viewer@x.com",
    ]);
    expect(await emails("stranger")).toEqual(["stranger@x.com"]);
    expect(await emails("nobody")).toEqual([]);
  });

  test("people can't change the email on their profile", async () => {
    expect(
      await runAs(
        db,
        "stranger",
        "update profiles set email = 'owner@x.com' returning id",
      ),
    ).toEqual([]);
  });

  test("finding someone by email needs a signed-in person", async () => {
    const find = "select find_user_by_email($1) as id";
    expect(await runAs(db, "stranger", find, [" Owner@X.com "])).toEqual([
      { id: people.owner },
    ]);
    await expect(runAs(db, "nobody", find, ["owner@x.com"])).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe("live channels", () => {
  const topicOf = (id: string) => `document-${id}`;
  const send = (person: Person, topic: string, extension: string) =>
    runAs(
      db,
      person,
      "insert into realtime.messages (topic, extension) values ($1, $2)",
      [topic, extension],
      { topic },
    ).then(
      () => true,
      (error: Error) => {
        expect(error.message).toMatch(BLOCKED);
        return false;
      },
    );
  const listen = async (person: Person, topic: string) => {
    await db.query("delete from realtime.messages");
    await db.query(
      "insert into realtime.messages (topic, extension) values ($1, 'broadcast')",
      [topic],
    );
    const rows = await runAs(db, person, "select id from realtime.messages", [], {
      topic,
    });
    return rows.length === 1;
  };

  test.each<[Person, { listen: boolean; edit: boolean; show: boolean }]>([
    ["owner", { listen: true, edit: true, show: true }],
    ["editor", { listen: true, edit: true, show: true }],
    ["viewer", { listen: true, edit: false, show: true }],
    ["stranger", { listen: false, edit: false, show: false }],
    ["nobody", { listen: false, edit: false, show: false }],
  ])("on a private document, %s can %o", async (person, allowed) => {
    const topic = topicOf(docs.private);
    expect({
      listen: await listen(person, topic),
      edit: await send(person, topic, "broadcast"),
      show: await send(person, topic, "presence"),
    }).toEqual(allowed);
  });

  test("people without an account can only follow public documents", async () => {
    const topic = topicOf(docs.publicEdit);
    expect(await listen("nobody", topic)).toBe(true);
    expect(await send("nobody", topic, "broadcast")).toBe(false);
    expect(await send("nobody", topic, "presence")).toBe(false);
  });

  test.each(["lobby", "document-1", `x-document-${docs.publicEdit}`])(
    "a channel named %s is closed to everyone",
    async (topic) => {
      expect(await listen("owner", topic)).toBe(false);
      expect(await send("owner", topic, "broadcast")).toBe(false);
    },
  );
});
