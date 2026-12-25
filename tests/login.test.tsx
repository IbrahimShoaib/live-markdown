import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import LoginPage from "@/app/login/page";
import { backend, me, router } from "./fake-supabase";
import { tick } from "./helpers";

async function signUp() {
  render(<LoginPage />);
  await act(async () => {
    fireEvent.click(screen.getByText("Sign Up"));
  });
  await tick();
}

test("sign-up asks for email confirmation when the project requires it", async () => {
  await signUp();
  expect(screen.queryByText(/Check your email/)).not.toBeNull();
});

test("sign-up goes to the dashboard when no confirmation is needed", async () => {
  backend.signUp.session = { user: me };
  await signUp();
  expect(router.push).toHaveBeenCalledWith("/dashboard");
  expect(screen.queryByText(/Check your email/)).toBeNull();
});
