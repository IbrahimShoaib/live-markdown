const section = (i) => `## Section ${i}

This is paragraph **${i}** with some *emphasis*, a [link](https://example.com/${i}) and \`inline code\`. It carries on for a while so that it looks like a normal paragraph in a normal document.

- first item ${i}
- second item with **bold**
- [ ] a task

\`\`\`js
function add${i}(a, b) {
  return a + b; // section ${i}
}
\`\`\`

| Name | Value |
| --- | --- |
| row ${i} | ${i * 7} |

`;

/** Ordinary-looking markdown, exactly `size` characters long. */
export function makeDocument(size) {
  let text = "# Test document\n\n";
  for (let i = 1; text.length < size; i++) text += section(i);
  return text.slice(0, size);
}
