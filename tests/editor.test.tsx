import { expect, test } from "vitest";
import {
  contentSaves,
  openEditor,
  peerEdit,
  textarea,
  tick,
  type,
} from "./helpers";

test("an edit is saved after a pause", async () => {
  await openEditor();
  type("x");
  await tick(3100);
  expect(contentSaves()).toEqual(["x"]);
});

test("another person's edit appears", async () => {
  await openEditor();
  await peerEdit("from peer");
  expect(textarea().value).toBe("from peer");
});
