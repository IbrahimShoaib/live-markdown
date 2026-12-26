import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { backend } from "./fake-supabase";
import { openEditor, tick } from "./helpers";

async function openShareModal() {
  await openEditor();
  fireEvent.click(screen.getByTitle("Share Document"));
}

async function invite(email: string) {
  fireEvent.change(screen.getByPlaceholderText("Email address..."), {
    target: { value: email },
  });
  await act(async () => {
    fireEvent.click(screen.getByText("Invite"));
  });
  await tick();
}

test("a registered user can be invited", async () => {
  await openShareModal();
  await invite("bob@x.com");
  expect(backend.tables.document_collaborators).toMatchObject([
    { user_id: "bob", role: "editor" },
  ]);
});

test("inviting ignores capital letters in the email", async () => {
  await openShareModal();
  await invite("Bob@X.com");
  expect(backend.tables.document_collaborators).toMatchObject([
    { user_id: "bob" },
  ]);
});

test("I can't invite myself using different capitals", async () => {
  await openShareModal();
  await invite("ME@x.com");
  expect(screen.queryByText("You cannot invite yourself.")).not.toBeNull();
});

test("inviting someone without an account says so", async () => {
  await openShareModal();
  await invite("nobody@x.com");
  expect(screen.queryByText("User not found with this email.")).not.toBeNull();
});

test("a failed lookup is not reported as a missing user", async () => {
  await openShareModal();
  backend.readError = { message: "network" };
  await invite("bob@x.com");
  expect(screen.queryByText("User not found with this email.")).toBeNull();
  expect(screen.queryByText(/Could not look up/)).not.toBeNull();
});

describe("removing someone", () => {
  async function removeBob(problem: Partial<typeof backend> = {}) {
    backend.tables.document_collaborators.push({
      id: "c1",
      document_id: "d1",
      user_id: "bob",
      role: "editor",
    });
    await openShareModal();
    Object.assign(backend, problem);
    const row = screen.getByText("bob@x.com").parentElement!.parentElement!;
    await act(async () => {
      fireEvent.click(row.querySelector("button")!);
    });
    await tick();
  }

  test("takes them off the list", async () => {
    await removeBob();
    expect(screen.queryByText("bob@x.com")).toBeNull();
    expect(backend.tables.document_collaborators).toEqual([]);
  });

  test("keeps them on the list if it fails", async () => {
    await removeBob({ writeError: { message: "network" } });
    expect(screen.queryByText("bob@x.com")).not.toBeNull();
    expect(screen.queryByText(/still have access/)).not.toBeNull();
  });

  test("keeps them on the list if the database blocks it", async () => {
    await removeBob({ blockWrites: true });
    expect(screen.queryByText("bob@x.com")).not.toBeNull();
    expect(screen.queryByText(/still have access/)).not.toBeNull();
  });
});

describe("copy link", () => {
  async function copyLink(clipboard: unknown) {
    vi.stubGlobal("navigator", { ...navigator, clipboard });
    backend.tables.documents[0].is_public = true;
    await openShareModal();
    await act(async () => {
      fireEvent.click(screen.getByText("Copy link"));
    });
  }

  test("copies the link", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    await copyLink({ writeText });
    expect(writeText).toHaveBeenCalledWith(
      expect.stringMatching(/\/editor\/d1$/),
    );
    expect(screen.queryByText("Link copied!")).not.toBeNull();
  });

  test.each([
    ["is unavailable", undefined],
    ["refuses", { writeText: () => Promise.reject(new Error("denied")) }],
  ])("says so when the clipboard %s", async (_name, clipboard) => {
    await copyLink(clipboard);
    expect(screen.queryByText("Link copied!")).toBeNull();
    expect(screen.queryByText(/Could not copy/)).not.toBeNull();
  });
});
