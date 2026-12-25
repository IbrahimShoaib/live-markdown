import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { backend, client, router } from "./fake-supabase";
import {
  contentSaves,
  openEditor,
  peerEdit,
  textarea,
  tick,
  titleInput,
  type,
} from "./helpers";

function closeTab() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return { browserAsksFirst: event.defaultPrevented };
}

test("an edit is saved after a pause", async () => {
  await openEditor();
  type("x");
  await tick(3100);
  expect(contentSaves()).toEqual(["x"]);
});

test("another person's edit appears", async () => {
  await openEditor();
  await peerEdit("from peer");
  expect(textarea().value).toBe("from peer");
});

describe("work is not lost", () => {
  test("typing without a pause still saves", async () => {
    await openEditor();
    for (let second = 0; second < 10; second++) {
      type(`text ${second}`);
      await tick(1000);
    }
    expect(contentSaves().length).toBeGreaterThan(0);
  });

  test("closing the tab with unsaved text asks first, and staying saves it", async () => {
    await openEditor();
    type("last words");
    const { browserAsksFirst } = closeTab();
    await tick();
    expect(contentSaves()).toEqual(["last words"]);
    expect(browserAsksFirst).toBe(true);
  });

  test("closing the tab with nothing unsaved does not ask", async () => {
    await openEditor();
    type("x");
    await tick(3100);
    expect(closeTab().browserAsksFirst).toBe(false);
    expect(contentSaves()).toEqual(["x"]);
  });

  test("switching away from the tab saves straight away", async () => {
    await openEditor();
    type("x");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await tick();
    expect(contentSaves()).toEqual(["x"]);
  });

  test("leaving the editor saves straight away", async () => {
    const view = await openEditor();
    type("x");
    view.unmount();
    await tick();
    expect(contentSaves()).toEqual(["x"]);
  });

  test("a waiting save does not overwrite a newer edit from someone else", async () => {
    await openEditor();
    type("mine");
    await peerEdit("mine and theirs");
    await tick(3100);
    expect(contentSaves()).toEqual(["mine and theirs"]);
  });

  test("a slow save does not overwrite a later one", async () => {
    await openEditor();
    backend.writeDelay = 5000;
    type("old");
    await tick(3100);
    backend.writeDelay = 0;
    type("new");
    await tick(10000);
    expect(contentSaves().at(-1)).toBe("new");
  });

  test("a save blocked by the database is reported as an error", async () => {
    await openEditor();
    backend.blockWrites = true;
    type("x");
    await tick(3100);
    expect(screen.queryByText("Saved ✓")).toBeNull();
    expect(screen.queryByText(/^Error/)).not.toBeNull();
  });

  test("a title save blocked by the database is reported as an error", async () => {
    await openEditor();
    backend.blockWrites = true;
    fireEvent.change(titleInput(), { target: { value: "New title" } });
    await act(async () => {
      fireEvent.blur(titleInput());
    });
    await tick();
    expect(screen.queryByText("Saved ✓")).toBeNull();
    expect(screen.queryByText(/^Error/)).not.toBeNull();
  });

  // Browsers ignore edits stamped older than the last one they saw, so an edit
  // must always be stamped newer than the text it was typed on top of.
  test("my edits are stamped newer than what I have seen, even if my clock is slow", async () => {
    await openEditor();
    const theirs = Date.now() + 10_000;
    await peerEdit("theirs", theirs);
    type("theirs and mine");
    expect(backend.sent.at(-1)?.payload.ts).toBeGreaterThan(theirs);
  });

  test("my edits are stamped newer than the saved document I opened", async () => {
    const saved = Date.now() + 10_000;
    backend.tables.documents[0].updated_at = new Date(saved).toISOString();
    await openEditor();
    type("x");
    expect(backend.sent.at(-1)?.payload.ts).toBeGreaterThan(saved);
  });

  test("other people's edits show even if the saved document has a later time", async () => {
    const saved = Date.now() + 10_000;
    backend.tables.documents[0].updated_at = new Date(saved).toISOString();
    await openEditor();
    await peerEdit("theirs", Date.now());
    expect(textarea().value).toBe("theirs");
  });

  test("two edits with the same stamp settle on the same text everywhere", async () => {
    await openEditor();
    type("mine");
    const { ts, clientId } = backend.sent.at(-1)!.payload as {
      ts: number;
      clientId: string;
    };
    await act(async () => {
      backend.channels[0].receive({ clientId: "", content: "loses", ts });
    });
    expect(textarea().value).toBe("mine");
    await act(async () => {
      backend.channels[0].receive({
        clientId: `${clientId}z`,
        content: "wins",
        ts,
      });
    });
    expect(textarea().value).toBe("wins");
  });
});

describe("signed-out visitors", () => {
  test.each(["viewer", "editor"])(
    "can view, but not edit, a public document shared as %s",
    async (level) => {
      backend.user = null;
      backend.tables.documents[0].is_public = true;
      backend.tables.documents[0].public_access_level = level;
      await openEditor();
      expect(router.push).not.toHaveBeenCalled();
      expect(textarea().value).toBe("hello");
      expect(textarea().disabled).toBe(true);
      await peerEdit("live update");
      expect(textarea().value).toBe("live update");
      expect(backend.channels[0].track).not.toHaveBeenCalled();
    },
  );

  test("are sent to login for a document they can't read", async () => {
    backend.user = null;
    backend.tables.documents = [];
    await openEditor();
    expect(router.push).toHaveBeenCalledWith("/login");
  });
});

test("a signed-in user goes to the dashboard for a document they can't read", async () => {
  backend.tables.documents = [];
  await openEditor();
  expect(router.push).toHaveBeenCalledWith("/dashboard");
});

describe("cursor", () => {
  test.each([
    ["after it stays put", "hello world", 2],
    ["before it moves along", "oh, hello", 6],
  ])("someone else typing %s", async (_name, content, expected) => {
    await openEditor();
    textarea().focus();
    textarea().setSelectionRange(2, 2);
    await peerEdit(content);
    expect(textarea().selectionStart).toBe(expected);
    expect(textarea().selectionEnd).toBe(expected);
  });
});

describe("leaving before the document has loaded", () => {
  test("does not leave a live connection open", async () => {
    backend.readDelay = 500;
    const view = await openEditor(0);
    view.unmount();
    await tick(3000);
    expect(backend.channels).toEqual([]);
  });

  test("does not break live updates after coming back", async () => {
    backend.readDelay = 500;
    const view = await openEditor(0);
    view.unmount();
    backend.readDelay = 0;
    await openEditor();
    await tick(3000);
    await peerEdit("still live");
    expect(textarea().value).toBe("still live");
  });
});

describe("title", () => {
  async function editTitle(value: string) {
    await openEditor();
    fireEvent.change(titleInput(), { target: { value } });
    await act(async () => {
      fireEvent.blur(titleInput());
    });
    await tick();
  }

  test("is saved when changed", async () => {
    await editTitle("New title");
    expect(backend.tables.documents[0].title).toBe("New title");
  });

  test("goes back to the saved one when cleared", async () => {
    await editTitle("  ");
    expect(titleInput().value).toBe("Doc");
    expect(backend.writes).toEqual([]);
  });

  test("clicking in and out does not count as an edit", async () => {
    await editTitle("Doc");
    expect(backend.writes).toEqual([]);
  });
});

test("the live channel is private and joined as the signed-in user", async () => {
  await openEditor();
  expect(backend.channels[0].isPrivate).toBe(true);
  expect(client.realtime.setAuth).toHaveBeenCalled();
});

test("a public document shared as editor can be edited by its link", async () => {
  Object.assign(backend.tables.documents[0], {
    owner_id: "stranger",
    is_public: true,
    public_access_level: "editor",
  });
  await openEditor();
  type("x");
  fireEvent.change(titleInput(), { target: { value: "New title" } });
  await act(async () => {
    fireEvent.blur(titleInput());
  });
  await tick(3100);
  expect(backend.tables.documents[0]).toMatchObject({
    content: "x",
    title: "New title",
  });
});
