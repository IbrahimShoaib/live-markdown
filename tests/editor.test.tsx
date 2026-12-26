import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { backend, client, router } from "./fake-supabase";
import {
  canType,
  contentSaves,
  editor,
  editorText,
  openEditor,
  openPeer,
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
  const peer = await openPeer();
  await peer.type(5, " from peer");
  expect(editorText()).toBe("hello from peer");
});

describe("opening", () => {
  test("the text shows before the editor and sync are ready", async () => {
    // Converting an old document waits for the database
    backend.writeDelay = 2000;
    await openEditor();
    expect(document.querySelector(".cm-editor")).toBeNull();
    expect(screen.getByLabelText("Markdown").textContent).toBe("hello");
    expect(titleInput().value).toBe("Doc");
    await tick(3000);
    expect(screen.getAllByLabelText("Markdown")).toHaveLength(1);
    expect(editorText()).toBe("hello");
    expect(canType()).toBe(true);
  });

  test("a document that was opened before needs only one request", async () => {
    (await openEditor()).unmount();
    await tick();
    backend.tables.documents[0].owner_id = "stranger";
    backend.tables.document_collaborators = [
      { id: "c1", document_id: "d1", user_id: "me", role: "viewer" },
    ];
    backend.requests = [];
    backend.readDelay = 1000;
    await openEditor(1010);
    expect(editorText()).toBe("hello");
    expect(backend.requests[0]).toBe("select documents");
  });

  test("the preview follows what I type", async () => {
    const view = await openEditor();
    type("# Title");
    await tick(500);
    expect(view.container.querySelector("h1")?.textContent).toBe("Title");
  });
});

describe("small screens show one pane at a time", () => {
  const isPressed = (name: string) =>
    screen.getByRole("button", { name }).getAttribute("aria-pressed");

  test("editors start with writing, and can switch", async () => {
    await openEditor();
    expect([isPressed("Write"), isPressed("Preview")]).toEqual(["true", "false"]);
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect([isPressed("Write"), isPressed("Preview")]).toEqual(["false", "true"]);
  });

  test("people who can only view start with the preview", async () => {
    backend.user = null;
    backend.tables.documents[0].is_public = true;
    await openEditor();
    expect(isPressed("Preview")).toBe("true");
  });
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
    const peer = await openPeer();
    type("mine");
    await tick(200);
    await peer.type(4, " and theirs");
    await tick(3100);
    expect(contentSaves().at(-1)).toBe("mine and theirs");
    expect(editorText()).toBe("mine and theirs");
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
      expect(editorText()).toBe("hello");
      expect(canType()).toBe(false);
      const peer = await openPeer();
      await peer.type(5, ", live update");
      expect(editorText()).toBe("hello, live update");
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
    ["after it stays put", 5, " world", 2],
    ["before it moves along", 0, "oh, ", 6],
  ])("someone else typing %s", async (_name, position, text, expected) => {
    await openEditor();
    const peer = await openPeer();
    editor().dispatch({ selection: { anchor: 2 } });
    await peer.type(position, text);
    expect(editor().state.selection.main.head).toBe(expected);
  });
});

test("undo takes back my edit, not someone else's", async () => {
  await openEditor();
  const peer = await openPeer();
  type("mine");
  await tick(1000);
  await peer.type(0, "theirs ");
  expect(editorText()).toBe("theirs mine");
  fireEvent.keyDown(editor().contentDOM, { key: "z", ctrlKey: true });
  expect(editorText()).toContain("theirs");
  expect(editorText()).toContain("hello");
  expect(editorText()).not.toContain("mine");
});

test("a person invited as editor can type, and a viewer can't", async () => {
  backend.tables.documents[0].owner_id = "stranger";
  const share = { id: "c1", document_id: "d1", user_id: "me", role: "viewer" };
  backend.tables.document_collaborators = [share];
  const view = await openEditor();
  expect(canType()).toBe(false);
  view.unmount();
  share.role = "editor";
  await openEditor();
  expect(canType()).toBe(true);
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
    const peer = await openPeer();
    await peer.type(5, ", still live");
    expect(editorText()).toBe("hello, still live");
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
