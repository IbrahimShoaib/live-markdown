import { act, fireEvent, screen } from "@testing-library/react";
import { expect, test } from "vitest";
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
