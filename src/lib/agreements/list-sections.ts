// The "Included" and "Not included" texts of a proposal have one thing per
// line. A line that ends with a colon is a heading for the lines under it.
// Pure: tests/orders.test.ts.
export type ListSection = { heading: string | null; items: string[] };

export function listSections(body: string | null): ListSection[] {
  const sections: ListSection[] = [];
  for (const line of (body ?? "").split("\n").map((l) => l.trim()).filter(Boolean)) {
    if (line.endsWith(":")) sections.push({ heading: line.slice(0, -1), items: [] });
    else (sections.at(-1) ?? sections[sections.push({ heading: null, items: [] }) - 1]).items.push(line);
  }
  return sections;
}

// The same as Markdown, for the signed text. A single line stays as it is.
export function listMarkdown(body: string | null): string | null {
  const sections = listSections(body);
  if (sections.length === 1 && !sections[0].heading && sections[0].items.length === 1) return sections[0].items[0];
  return sections.map((s) => [...(s.heading ? [`**${s.heading}**`, ""] : []), ...s.items.map((i) => `- ${i}`)].join("\n")).join("\n\n") || null;
}
