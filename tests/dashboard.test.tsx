import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { backend, router } from "./fake-supabase";
import { openDashboard, tick } from "./helpers";

async function deleteDoc() {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  await act(async () => {
    fireEvent.click(screen.getByTitle("Delete"));
  });
  await tick();
}

async function renameDoc(title: string) {
  fireEvent.click(screen.getByTitle("Rename"));
  const input = screen.getByDisplayValue("Doc");
  fireEvent.change(input, { target: { value: title } });
  await act(async () => {
    fireEvent.blur(input);
  });
  await tick();
}

test("my documents are listed", async () => {
  await openDashboard();
  expect(screen.queryByText("Doc")).not.toBeNull();
});

test("the list needs only one request", async () => {
  await openDashboard();
  expect(backend.requests).toEqual(["select documents"]);
});

test("a document I delete disappears", async () => {
  await openDashboard();
  await deleteDoc();
  expect(screen.queryByText("Doc")).toBeNull();
  expect(backend.tables.documents).toEqual([]);
});

test("a document I rename shows its new title", async () => {
  await openDashboard();
  await renameDoc("Renamed");
  expect(screen.queryByText("Renamed")).not.toBeNull();
});

test("leaving a title unchanged does not count as an edit", async () => {
  await openDashboard();
  await renameDoc("Doc");
  expect(backend.writes).toEqual([]);
});

test("New Document sends me to login if my session has expired", async () => {
  await openDashboard();
  backend.user = null;
  const button = screen.getByText("New Document").closest("button")!;
  await act(async () => {
    fireEvent.click(button);
  });
  await tick();
  expect(router.push).toHaveBeenCalledWith("/login");
  expect(button.disabled).toBe(false);
});

test("a signed-out visitor is sent to login", async () => {
  backend.user = null;
  await openDashboard();
  expect(router.push).toHaveBeenCalledWith("/login");
});

describe("access", () => {
  test("documents shared with me are listed, strangers' public ones are not", async () => {
    // The app must not rely on the database hiding them
    backend.publicDocsNeedLink = false;
    const stranger = { owner_id: "x", updated_at: "2026-01-01T00:00:00.000Z" };
    backend.tables.documents.push(
      { ...stranger, id: "d2", title: "Shared with me", is_public: false },
      { ...stranger, id: "d3", title: "Public", is_public: true },
    );
    backend.tables.document_collaborators.push(
      { id: "c1", document_id: "d2", user_id: "me", role: "viewer" },
      { id: "c2", document_id: "d3", user_id: "bob", role: "viewer" },
    );
    await openDashboard();
    expect(screen.queryByText("Doc")).not.toBeNull();
    expect(screen.queryByText("Shared with me")).not.toBeNull();
    expect(screen.queryByText("Public")).toBeNull();
  });

  test("a delete blocked by the database keeps the document and says why", async () => {
    await openDashboard();
    backend.blockWrites = true;
    await deleteDoc();
    expect(screen.queryByText("Doc")).not.toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/owner/);
  });

  test("a rename blocked by the database keeps the old title and says why", async () => {
    await openDashboard();
    backend.blockWrites = true;
    await renameDoc("Renamed");
    expect(screen.queryByText("Doc")).not.toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/permission/);
  });

  test("a failed load is not shown as having no documents", async () => {
    backend.readError = { message: "network" };
    await openDashboard();
    expect(screen.queryByText("No documents yet")).toBeNull();
    expect(screen.queryByRole("alert")).not.toBeNull();
  });
});
