import { act, render } from "@testing-library/react";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import Preview from "@/app/editor/[id]/Preview";
import { tick } from "./helpers";

function open(initial: string) {
  const text = new Y.Doc().getText("t");
  text.insert(0, initial);
  const { container } = render(<Preview text={text} initialText={initial} />);
  return {
    container,
    html: () => container.innerHTML,
    edit: async (position: number, remove: number, insert: string) => {
      act(() => {
        text.doc!.transact(() => {
          text.delete(position, remove);
          text.insert(position, insert);
        });
      });
      await tick(600);
    },
  };
}

/** What drawing the whole document in one go gives. */
function drawnWhole(text: string) {
  const { container } = render(
    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]}>
      {text}
    </ReactMarkdown>,
  );
  return container.innerHTML;
}

/** Ignores blank lines between blocks and Windows line ends. Neither shows. */
const compact = (html: string) =>
  html.replace(/\r\n/g, "\n").replace(/>\n+</g, "><").trim();

const samples: Record<string, string> = {
  headings: "# One\ntext\n## Two\n\nThree\n===\n\nFour\n---\n\n***\n",
  paragraphs: "one\ntwo  \nthree\\\nfour\n\n\n\nfive *a* **b** ~~c~~ `d`",
  lists:
    "- a\n- b\n\n  more b\n\n  - nested\n\n- c\n\n* other\n\n3. three\n4. four\n\n1) x\n",
  tasks: "- [ ] todo\n- [x] done\n",
  "list then text": "- a\n- b\nlazy\n\ntext\n\n    indented code\n",
  "code with blank lines":
    "```js\nconst a = 1;\n\n\nconst b = `# no`;\n```\n\n~~~\n```\n~~~\n",
  "unfinished code": "text\n\n```js\nconst a = 1;\n\n# still code",
  quotes: "> a\n> b\nlazy\n\n> - x\n>\n>   y\n\n> second\n",
  tables: "| a | b |\n| :-- | --: |\n| 1 | **2** |\n\nafter\n",
  "html is shown as text, never run":
    '<div onclick="x()">\n\n**b**\n\n</div>\n\n<script>alert(1)</script>\n\na <b>c</b>',
  "dangerous links": "[a](javascript:alert(1)) [b](https://b.c)\n",
  "bare links": "see https://example.com and www.example.com\n",
  "reference links": "see [docs] and [this][docs]\n\ntext\n\n[docs]: https://a.b\n",
  "a reference inside a quote": "see [docs]\n\n> [docs]: https://a.b\n",
  footnotes: "a[^1] b[^n]\n\ntext\n\n[^1]: first note\n[^n]: second\n\n    more\n",
  "windows line endings": "# a\r\n\r\nb\r\nc\r\n\r\n- d\r\n",
  "a leading blank line and spaces": "\n\n   # a\n\n  b\n",
  escapes: "\\# not a heading\n\n1\\. not a list\n\n&amp; &copy;\n",
};

describe("drawing block by block gives the same result as all at once", () => {
  test.each(Object.entries(samples))("%s", async (_name, text) => {
    expect(compact(open(text).html())).toBe(compact(drawnWhole(text)));
  });

  test("also when the samples are typed one after another", async () => {
    const preview = open("");
    let all = "";
    for (const sample of Object.values(samples)) {
      const added = `${sample.replace(/\r\n/g, "\n")}\n\n`;
      await preview.edit(all.length, 0, added);
      all += added;
      expect(compact(preview.html())).toBe(compact(drawnWhole(all)));
    }
  });
});

describe("only what changed is redrawn", () => {
  const text = "# Title\n\nfirst\n\nsecond\n\nthird\n";
  const paragraphs = (container: HTMLElement) => [
    ...container.querySelectorAll("p"),
  ];

  test("typing in a paragraph leaves the others alone", async () => {
    const { container, edit } = open(text);
    const before = paragraphs(container);
    before.forEach((p) => p.setAttribute("data-seen", ""));
    await edit(text.indexOf("second"), 0, "my ");
    expect(paragraphs(container)[1].textContent).toBe("my second");
    expect(paragraphs(container)).toEqual(before);
  });

  test("adding a paragraph keeps the ones after it", async () => {
    const { container, edit } = open(text);
    const [first, second, third] = paragraphs(container);
    await edit(text.indexOf("second"), 0, "new\n\n");
    const after = paragraphs(container);
    expect(after.map((p) => p.textContent)).toEqual([
      "first",
      "new",
      "second",
      "third",
    ]);
    expect(after[0]).toBe(first);
    expect(after[2]).toBe(second);
    expect(after[3]).toBe(third);
  });
});

test("an empty document shows a hint", () => {
  expect(open("").container.textContent).toMatch(/Start typing/);
});
