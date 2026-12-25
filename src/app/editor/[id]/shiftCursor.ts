/** Finds where a cursor at `position` in `before` belongs in `after`. */
export function shiftCursor(before: string, after: string, position: number) {
  const shortest = Math.min(before.length, after.length);

  let start = 0;
  while (start < shortest && before[start] === after[start]) start++;
  if (position <= start) return position;

  let end = 0;
  while (
    end < shortest - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end++;
  }
  if (position >= before.length - end) {
    return position + after.length - before.length;
  }

  // The text around the cursor was replaced
  return Math.min(position, after.length - end);
}
