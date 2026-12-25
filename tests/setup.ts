import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { client, resetBackend, router } from "./fake-supabase";

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/utils/supabase/client", () => ({ createClient: () => client }));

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
