import { expect, test } from "vitest";
import { shiftCursor } from "@/app/editor/[id]/shiftCursor";

// "|" marks the cursor.
test.each([
  ["text added after", "he|llo", "hello world", "he|llo world"],
  ["text added before", "he|llo", "oh, hello", "oh, he|llo"],
  ["text removed before", "oh, he|llo", "hello", "he|llo"],
  ["text removed around it", "one XX|XX three", "one three", "one |three"],
  ["text replaced around it", "a xx|xx b", "a y b", "a y| b"],
  ["text added right at it", "ab|cd", "abXcd", "ab|Xcd"],
  ["everything removed", "hel|lo", "", "|"],
  ["at the end, text added before", "hello|", "oh, hello", "oh, hello|"],
])("%s", (_name, before, after, expected) => {
  const position = shiftCursor(before.replace("|", ""), after, before.indexOf("|"));
  expect(`${after.slice(0, position)}|${after.slice(position)}`).toBe(expected);
});
