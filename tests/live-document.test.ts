import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { LiveDocument } from "@/app/editor/[id]/liveDocument";
import { backend, bob, client, createOtherClient, me } from "./fake-supabase";

// Two people in the same document, each with their own browser.

const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

async function open(who: "me" | "bob" | "viewer") {
  const browser = who === "me" ? client : createOtherClient(bob);
  const status = vi.fn();
  const live = new LiveDocument(browser as unknown as SupabaseClient, "d1", {
    canEdit: who !== "viewer",
    person: who === "me" ? me : bob,
    onSaveStatus: status,
    onPeople: () => {},
  });
  const { document_updates, documents } = backend.tables;
  const opened = live.open(
    document_updates as { id: number; data: string }[],
    documents[0].content as string,
  );
  await wait();
  return { live, status, opened: await opened, read: () => live.text.toString() };
}

const updates = () => backend.tables.document_updates;

beforeEach(() => {
  backend.tables.document_collaborators.push({
    id: "c1",
    document_id: "d1",
    user_id: "bob",
    role: "editor",
  });
});

describe("typing together", () => {
  test("two people typing at the same moment both keep their text", async () => {
    const mine = await open("me");
    const theirs = await open("bob");
    for (let i = 0; i < 50; i++) {
      mine.live.text.insert(i, "1");
      theirs.live.text.insert(theirs.live.text.length, "2");
      await wait(20);
    }
    await wait(1000);
    const expected = `${"1".repeat(50)}hello${"2".repeat(50)}`;
    expect(mine.read()).toBe(expected);
    expect(theirs.read()).toBe(expected);
    // And it's still all there for the next person
    await wait(5000);
    mine.live.destroy();
    theirs.live.destroy();
    expect((await open("bob")).read()).toBe(expected);
  });

  test("an edit sends the change, not the whole document", async () => {
    backend.tables.documents[0].content = "long text ".repeat(10_000);
    const mine = await open("me");
    await wait(1000);
    backend.sent = [];
    mine.live.text.insert(5, "x");
    await wait(1000);
    expect(JSON.stringify(backend.sent).length).toBeLessThan(500);
  });

  test("fast typing is sent in groups, to stay under Supabase's limit", async () => {
    const mine = await open("me");
    await wait(1000);
    backend.sent = [];
    for (let i = 0; i < 100; i++) {
      mine.live.text.insert(0, "x");
      await wait(10);
    }
    await wait(200);
    expect(backend.sent.length).toBeGreaterThan(5);
    expect(backend.sent.length).toBeLessThan(20);
  });

  test("text too big for a live message still reaches others", async () => {
    const mine = await open("me");
    const theirs = await open("bob");
    await wait(1000);
    backend.sent = [];
    mine.live.text.insert(0, "x".repeat(400_000));
    await wait(5000);
    expect(theirs.read().length).toBe(400_005);
    for (const message of backend.sent) {
      expect(JSON.stringify(message).length).toBeLessThan(256_000);
    }
  });
});

describe("converting an old document", () => {
  test("two people opening it at once don't double the text", async () => {
    backend.writeDelay = 100;
    const [mine, theirs] = [open("me"), open("bob")];
    await wait(500);
    expect((await mine).read()).toBe("hello");
    expect((await theirs).read()).toBe("hello");
    await wait(10_000);
    expect((await mine).read()).toBe("hello");
    expect(updates()).toHaveLength(1);
  });

  test("a viewer who opened it first can follow the edits", async () => {
    const viewer = await open("viewer");
    expect(viewer.read()).toBe("hello");
    expect(updates()).toEqual([]);
    const mine = await open("me");
    mine.live.text.insert(5, " world");
    await wait(1000);
    expect(viewer.read()).toBe("hello world");
  });

  test("Windows line endings become plain ones", async () => {
    // The editor counts a line ending as one character
    backend.tables.documents[0].content = "a\r\nb\rc";
    expect((await open("me")).read()).toBe("a\nb\nc");
  });

  test("a failed conversion is reported instead of showing an empty document", async () => {
    backend.writeError = { message: "offline" };
    expect((await open("me")).opened).toBe(false);
  });

  test("a new, empty document opens without waiting", async () => {
    backend.tables.documents[0].content = "";
    backend.writeDelay = 5000;
    const mine = await open("me");
    expect(mine.opened).toBe(true);
    backend.writeDelay = 0;
    mine.live.text.insert(0, "first words");
    await wait(3100);
    expect(backend.tables.documents[0].content).toBe("first words");
  });
});

describe("when messages go missing", () => {
  test("edits made while disconnected arrive after reconnecting", async () => {
    const mine = await open("me");
    const theirs = await open("bob");
    await wait(1000);
    backend.channels[0].disconnect();
    mine.live.text.insert(0, "[mine]");
    theirs.live.text.insert(5, "[theirs]");
    await wait(1000);
    expect(theirs.read()).toBe("hello[theirs]");
    backend.channels[0].reconnect();
    await wait(1000);
    expect(mine.read()).toBe("[mine]hello[theirs]");
    expect(theirs.read()).toBe("[mine]hello[theirs]");
  });

  test("a lost message is recovered from the saved edits", async () => {
    const mine = await open("me");
    const viewer = await open("viewer");
    await wait(10_000);
    backend.dropMessages = true;
    mine.live.text.insert(5, " lost");
    await wait(500);
    backend.dropMessages = false;
    expect(viewer.read()).toBe("hello");
    await wait(35_000);
    expect(viewer.read()).toBe("hello lost");
  });

  test("a later edit that builds on a lost one brings it back within seconds", async () => {
    const mine = await open("me");
    const viewer = await open("viewer");
    await wait(10_000);
    backend.dropMessages = true;
    mine.live.text.insert(5, " lost");
    await wait(500);
    backend.dropMessages = false;
    mine.live.text.insert(10, " and found");
    await wait(500);
    expect(viewer.read()).toBe("hello");
    await wait(6000);
    expect(viewer.read()).toBe("hello lost and found");
  });

  test("someone joining sees edits that aren't saved yet", async () => {
    const mine = await open("me");
    mine.live.text.insert(5, "!");
    await wait(500);
    expect(backend.writes).toEqual([]);
    const theirs = await open("bob");
    await wait(500);
    expect(theirs.read()).toBe("hello!");
  });
});

describe("saving", () => {
  test("a failed save is tried again", async () => {
    const mine = await open("me");
    backend.writeError = { message: "offline" };
    mine.live.text.insert(0, "x");
    await wait(3100);
    expect(mine.status).toHaveBeenLastCalledWith("Error saving");
    expect(mine.live.hasUnsavedEdits).toBe(true);
    backend.writeError = null;
    await wait(6000);
    expect(mine.status).toHaveBeenLastCalledWith("Saved ✓");
    expect(mine.live.hasUnsavedEdits).toBe(false);
    expect(backend.tables.documents[0].content).toBe("xhello");
  });

  test("a save refused by the access rules isn't tried again", async () => {
    const mine = await open("me");
    backend.blockWrites = true;
    mine.live.text.insert(0, "x");
    await wait(3100);
    expect(mine.status).toHaveBeenLastCalledWith("Error: no edit access");
    mine.status.mockClear();
    await wait(20_000);
    expect(mine.status).not.toHaveBeenCalled();
  });

  test("viewers never write", async () => {
    await open("me");
    await open("viewer");
    const before = updates().length;
    await wait(60_000);
    expect(updates()).toHaveLength(before);
  });

  test("many small updates are merged, without losing any", async () => {
    const mine = await open("me");
    const theirs = await open("bob");
    for (let i = 0; i < 150; i++) {
      mine.live.text.insert(0, "1");
      theirs.live.text.insert(theirs.live.text.length, "2");
      await wait(3500);
    }
    await wait(60_000);
    expect(updates().length).toBeLessThan(110);
    mine.live.destroy();
    theirs.live.destroy();
    const expected = `${"1".repeat(150)}hello${"2".repeat(150)}`;
    expect((await open("bob")).read()).toBe(expected);
  });
});

describe("cursors", () => {
  const names = (live: LiveDocument) =>
    [...live.awareness.getStates()]
      .filter(([id]) => id !== live.doc.clientID)
      .map(([, state]) => state.user?.name);

  test("editors see each other by name, until they leave", async () => {
    const mine = await open("me");
    const theirs = await open("bob");
    await wait(1000);
    expect(names(mine.live)).toEqual(["bob"]);
    expect(names(theirs.live)).toEqual(["me"]);
    theirs.live.destroy();
    await wait(100);
    expect(names(mine.live)).toEqual([]);
  });

  test("viewers see cursors, but have none", async () => {
    const mine = await open("me");
    const viewer = await open("viewer");
    mine.live.awareness.setLocalStateField("cursor", null);
    await wait(1000);
    expect(names(viewer.live)).toEqual(["me"]);
    expect(names(mine.live)).toEqual([]);
  });
});
