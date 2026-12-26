import { Suspense } from "react";
import { EditorView } from "@codemirror/view";
import type { SupabaseClient } from "@supabase/supabase-js";
import { act, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import DashboardPage from "@/app/dashboard/page";
import { LiveDocument } from "@/app/editor/[id]/liveDocument";
import EditorPage from "@/app/editor/[id]/page";
// The page loads these two when it opens. Have them ready, so it doesn't wait.
import "@/app/editor/[id]/MarkdownEditor";
import "@/app/editor/[id]/Preview";
import type { StoredUpdate } from "@/app/editor/[id]/storedDocument";
import { backend, bob, createOtherClient } from "./fake-supabase";

/** Moves the fake clock forward and lets pending work finish. */
export const tick = (ms = 10) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

export async function openDashboard() {
  const view = render(<DashboardPage />);
  await tick();
  return view;
}

export async function openEditor(waitMs = 50) {
  const params = Promise.resolve({ id: "d1" });
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <Suspense>
        <EditorPage params={params} />
      </Suspense>,
    );
  });
  await tick(waitMs);
  return view;
}

export const editor = () =>
  EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;

export const editorText = () => editor().state.doc.toString();

/** Whether the browser lets people type in the editor. */
export const canType = () =>
  editor().contentDOM.getAttribute("contenteditable") === "true";

export const titleInput = () =>
  screen.getByPlaceholderText("Document Title") as HTMLInputElement;

/** Replaces the text, as if by selecting everything and typing. */
export function type(insert: string) {
  if (!canType()) throw new Error("The editor is read-only");
  const { state } = editor();
  act(() =>
    editor().dispatch({
      changes: { from: 0, to: state.doc.length, insert },
      userEvent: "input.type",
    }),
  );
}

/** Opens the same document in someone else's browser. */
export async function openPeer() {
  const { document_collaborators, document_updates, documents } =
    backend.tables;
  document_collaborators.push({
    id: "c-bob",
    document_id: "d1",
    user_id: bob.id,
    role: "editor",
  });
  const browser = createOtherClient(bob) as unknown as SupabaseClient;
  const peer = new LiveDocument(browser, "d1", {
    canEdit: true,
    person: bob,
    onSaveStatus: () => {},
    onPeople: () => {},
  });
  await act(async () => {
    await peer.open(
      document_updates as StoredUpdate[],
      documents[0].content as string,
    );
  });
  await tick(200);
  return {
    text: () => peer.text.toString(),
    /** Types somewhere, and waits for it to arrive. */
    type: async (position: number, text: string) => {
      peer.text.insert(position, text);
      await tick(200);
    },
  };
}

export const contentSaves = () =>
  backend.writes.flatMap((write) =>
    write.values && "content" in write.values ? [write.values.content] : [],
  );
