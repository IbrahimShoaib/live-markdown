"use client";

import { Fragment, memo, startTransition, useEffect, useState } from "react";
import { marked } from "marked";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import type * as Y from "yjs";

const REDRAW_AFTER = 100;
/** For long documents that have to be redrawn whole, which is slow. */
const REDRAW_SLOW_AFTER = 500;
const SLOW_LENGTH = 10_000;

type Block = { key: number; text: string };

/** Splits a document into parts that can be drawn on their own. */
function split(text: string) {
  const tokens = marked.lexer(text);
  // Links and footnotes can be defined in one part and used in another
  const hasDefinitions =
    Object.keys(tokens.links).length > 0 || /\[\^[^\]]+\]:/.test(text);
  if (hasDefinitions) return [text];
  return tokens.map((token) => token.raw).filter((raw) => raw.trim());
}

/** Matches parts to the ones already on screen, so those can stay. */
function update(old: Block[], text: string): Block[] {
  const parts = split(text);
  const shortest = Math.min(old.length, parts.length);
  let before = 0;
  while (before < shortest && old[before].text === parts[before]) before++;
  let after = 0;
  while (
    after < shortest - before &&
    old[old.length - 1 - after].text === parts[parts.length - 1 - after]
  ) {
    after++;
  }

  let nextKey = Math.max(0, ...old.map((block) => block.key)) + 1;
  return parts.map((part, i) => {
    if (i < before) return old[i];
    const fromEnd = parts.length - i;
    if (fromEnd <= after) return old[old.length - fromEnd];
    const isEdited = i < old.length - after;
    return { key: isEdited ? old[i].key : nextKey++, text: part };
  });
}

const DrawnBlock = memo(function DrawnBlock({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]}>
      {text}
    </ReactMarkdown>
  );
});

/**
 * The formatted document. Follows `text` as people type, but only redraws the
 * parts that changed. Until `text` is there, it shows `initialText`.
 */
export default function Preview({
  text,
  initialText,
}: {
  text: Y.Text | null;
  initialText: string;
}) {
  const [blocks, setBlocks] = useState(() => update([], initialText));
  const isSlow = blocks.some((block) => block.text.length > SLOW_LENGTH);

  useEffect(() => {
    if (!text) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const redraw = () => {
      timer = undefined;
      // Typing goes first
      startTransition(() => setBlocks((old) => update(old, text.toString())));
    };
    const redrawSoon = () => {
      timer ??= setTimeout(redraw, isSlow ? REDRAW_SLOW_AFTER : REDRAW_AFTER);
    };

    redrawSoon();
    text.observe(redrawSoon);
    return () => {
      clearTimeout(timer);
      text.unobserve(redrawSoon);
    };
  }, [text, isSlow]);

  if (!blocks.length) {
    return (
      <p>
        <em>Start typing to see the auto-updating preview...</em>
      </p>
    );
  }
  return blocks.map((block) => (
    <Fragment key={block.key}>
      <DrawnBlock text={block.text} />
      {"\n"}
    </Fragment>
  ));
}
