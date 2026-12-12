// A small, safe Markdown reader for help pages.
//
// Help pages are written in Markdown by the team (Content > Help). This file
// turns that text into a simple list of blocks (headings, paragraphs, lists)
// made of plain pieces (text, bold, italic, code, links). The React side
// (src/components/help/markdown.tsx) draws those pieces as normal elements.
//
// Why our own instead of a library: we need only a handful of features, and
// this way nothing in a page can ever become raw HTML. Text is always drawn
// as text (React escapes it), so "<script>" in a page shows up as those
// characters and never runs. Links are kept only when they point to https,
// mailto or a page of the portal itself ("/billing"); anything else
// (javascript:, data:, http:) is shown as plain words.
//
// What it understands:
//   # Heading, ## Heading, ### Heading     (# and ## both become a section
//                                            heading: the page title is the
//                                            top heading)
//   - item  /  * item                      bulleted list
//   1. item                                numbered list
//   **bold**, *italic*, _italic_, `code`, [words](https://link)
//   blank line                             starts a new paragraph
// Pure (no React, no database), so the tests can check it directly.

export type Inline =
  | { t: "text"; v: string }
  | { t: "strong"; c: Inline[] }
  | { t: "em"; c: Inline[] }
  | { t: "code"; v: string }
  | { t: "link"; href: string; c: Inline[] };

export type Block =
  | { t: "heading"; level: 2 | 3; c: Inline[] }
  | { t: "paragraph"; c: Inline[] }
  | { t: "list"; ordered: boolean; items: Inline[][] };

// Links we keep: https, mailto, or a path on this site (one leading "/",
// not "//", which would be another site).
export function safeHref(href: string): string | null {
  const h = href.trim();
  if (/^https:\/\/[^\s]+$/i.test(h) || /^mailto:[^\s]+$/i.test(h)) return h;
  if (/^\/(?!\/)[^\s]*$/.test(h)) return h;
  return null;
}

// The inline marks, tried together; the earliest match wins.
//   1 `code`   2 **bold**   3 [words](href)   4 *italic*   5 _italic_
// Underscore italics must not touch a letter on either side, so names
// such as snake_case_words stay as they are.
const INLINE =
  /(`[^`\n]+`)|(\*\*[^*\n]+?\*\*)|(\[[^\]\n]+\]\([^)\s]+\))|(\*[^*\s][^*\n]*?\*)|((?<![\p{L}\p{N}])_[^_\s][^_\n]*?_(?![\p{L}\p{N}]))/u;

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let rest = text;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) {
      out.push({ t: "text", v: rest });
      break;
    }
    if (m.index > 0) out.push({ t: "text", v: rest.slice(0, m.index) });
    const [whole, code, strong, link, star, under] = m;
    if (code) out.push({ t: "code", v: code.slice(1, -1) });
    else if (strong) out.push({ t: "strong", c: parseInline(strong.slice(2, -2)) });
    else if (star || under) out.push({ t: "em", c: parseInline((star ?? under).slice(1, -1)) });
    else if (link) {
      const split = link.indexOf("](");
      const words = parseInline(link.slice(1, split));
      const href = safeHref(link.slice(split + 2, -1));
      // An unsafe link keeps its words but loses the link.
      out.push(...(href ? [{ t: "link", href, c: words } as Inline] : words));
    }
    rest = rest.slice(m.index + whole.length);
  }
  // Joins neighbouring text pieces (tidier output, same meaning).
  return out.reduce<Inline[]>((acc, piece) => {
    const last = acc.at(-1);
    if (last?.t === "text" && piece.t === "text") last.v += piece.v;
    else acc.push(piece);
    return acc;
  }, []);
}

const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBER = /^\s*\d{1,3}[.)]\s+(.*)$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

export function parseMarkdown(source: string): Block[] {
  const blocks: Block[] = [];
  // The open paragraph (its lines) and the open list, if any.
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const closePara = () => {
    if (para.length) blocks.push({ t: "paragraph", c: parseInline(para.join(" ")) });
    para = [];
  };
  const closeList = () => {
    if (list) blocks.push({ t: "list", ordered: list.ordered, items: list.items.map(parseInline) });
    list = null;
  };

  for (const raw of source.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      closePara();
      closeList();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      closePara();
      closeList();
      blocks.push({ t: "heading", level: heading[1].length <= 2 ? 2 : 3, c: parseInline(heading[2]) });
      continue;
    }
    const bullet = BULLET.exec(line);
    const number = bullet ? null : NUMBER.exec(line);
    if (bullet || number) {
      closePara();
      const ordered = !!number;
      // A list of the other kind closes the open one.
      if (list && list.ordered !== ordered) closeList();
      if (!list) list = { ordered, items: [] };
      list.items.push((bullet ?? number)![1].trim());
      continue;
    }
    // An indented line right after a list item continues that item.
    if (list && /^\s+/.test(raw)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    closeList();
    para.push(line.trim());
  }
  closePara();
  closeList();
  return blocks;
}

// The words alone, without marks (for excerpts and the AI Assistant).
export function inlineText(pieces: Inline[]): string {
  return pieces.map((p) => (p.t === "text" || p.t === "code" ? p.v : inlineText(p.c))).join("");
}

export function plainText(source: string): string {
  return parseMarkdown(source)
    .map((b) => (b.t === "list" ? b.items.map((i) => `- ${inlineText(i)}`).join("\n") : inlineText(b.c)))
    .join("\n");
}

// A short teaser: the first words of the text, cut at a word, with "...".
export function excerpt(source: string, max = 160): string {
  const flat = plainText(source).replace(/\s+/g, " ").replace(/^- /, "").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max / 2)).trimEnd()}...`;
}
