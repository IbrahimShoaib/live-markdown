"use client";

import { useEffect, useRef } from "react";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import {
  Language,
  defaultHighlightStyle,
  defineLanguageFacet,
  syntaxHighlighting,
} from "@codemirror/language";
import { Compartment, EditorState } from "@codemirror/state";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { GFM, parser } from "@lezer/markdown";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import type { LiveDocument } from "./liveDocument";

// @codemirror/lang-markdown would also bring in HTML, CSS and JavaScript, which
// makes the editor about 60% bigger to download.
const markdown = new Language(
  defineLanguageFacet(),
  parser.configure(GFM),
  [],
  "markdown",
);

const layout = EditorView.theme({
  "&": { height: "100%" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit" },
  ".cm-content": { padding: "var(--pane-padding)" },
  ".cm-line": { padding: "0" },
  // Always show whose cursor it is, not only when pointing at it (MDL-15)
  ".cm-ySelectionInfo": {
    opacity: "1",
    fontFamily: "var(--font-geist-sans), sans-serif",
    borderRadius: "3px",
    padding: "0 4px",
  },
});

const colors = (isDark: boolean) => [
  EditorView.theme({}, { dark: isDark }),
  syntaxHighlighting(isDark ? oneDarkHighlightStyle : defaultHighlightStyle),
];

/** The pane for writing Markdown, with other people's cursors in it. */
export default function MarkdownEditor({
  live,
  isEditable,
}: {
  live: LiveDocument;
  isEditable: boolean;
}) {
  const paneRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const darkMode = window.matchMedia("(prefers-color-scheme: dark)");
    const theme = new Compartment();
    const view = new EditorView({
      parent: paneRef.current!,
      state: EditorState.create({
        doc: live.text.toString(),
        extensions: [
          EditorState.readOnly.of(!isEditable),
          EditorView.editable.of(isEditable),
          EditorView.contentAttributes.of({ "aria-label": "Markdown" }),
          EditorView.lineWrapping,
          keymap.of([...yUndoManagerKeymap, ...defaultKeymap, indentWithTab]),
          markdown,
          layout,
          theme.of(colors(darkMode.matches)),
          yCollab(live.text, live.awareness),
        ],
      }),
    });

    const updateColors = () =>
      view.dispatch({ effects: theme.reconfigure(colors(darkMode.matches)) });
    darkMode.addEventListener("change", updateColors);

    // The on-screen keyboard can cover the place that was just tapped
    const visibleScreen = window.visualViewport;
    const isTouch = window.matchMedia("(pointer: coarse)");
    let height = visibleScreen?.height ?? 0;
    const keepCursorVisible = () => {
      // Zooming in with two fingers also changes the height
      if (!visibleScreen || visibleScreen.scale > 1.01) return;
      const isShorter = visibleScreen.height < height;
      height = visibleScreen.height;
      if (isShorter && isTouch.matches && view.hasFocus) {
        const { main } = view.state.selection;
        view.dispatch({
          effects: EditorView.scrollIntoView(main.head, { yMargin: 24 }),
        });
      }
    };
    visibleScreen?.addEventListener("resize", keepCursorVisible);
    return () => {
      visibleScreen?.removeEventListener("resize", keepCursorVisible);
      darkMode.removeEventListener("change", updateColors);
      view.destroy();
    };
  }, [live, isEditable]);

  return (
    <div
      ref={paneRef}
      className={`markdown-font h-full ${isEditable ? "" : "opacity-70 cursor-not-allowed"}`}
    />
  );
}
