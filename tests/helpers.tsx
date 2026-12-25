import { Suspense } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import DashboardPage from "@/app/dashboard/page";
import EditorPage from "@/app/editor/[id]/page";
import { backend } from "./fake-supabase";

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

export const textarea = () =>
  document.querySelector("textarea") as HTMLTextAreaElement;

export const titleInput = () =>
  screen.getByPlaceholderText("Document Title") as HTMLInputElement;

export const type = (value: string) =>
  fireEvent.change(textarea(), { target: { value } });

/** Another person's edit arriving over the live channel. */
export const peerEdit = (content: string, ts = Date.now() + 1) =>
  act(async () => {
    backend.channels[0].receive({ clientId: "peer", content, ts });
  });

export const contentSaves = () =>
  backend.writes.flatMap((write) =>
    write.values && "content" in write.values ? [write.values.content] : [],
  );
