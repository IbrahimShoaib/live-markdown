import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { client, resetBackend, router } from "./fake-supabase";

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/utils/supabase/client", () => ({ createClient: () => client }));

// jsdom has no layout or screen settings, and the editor asks for both.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
window.matchMedia = () =>
  ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }) as unknown as MediaQueryList;

beforeEach(() => {
  resetBackend();
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
