import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { openDashboard } from "./helpers";

test("my documents are listed", async () => {
  await openDashboard();
  expect(screen.queryByText("Doc")).not.toBeNull();
});
