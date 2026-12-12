// Draws a help page's Markdown as normal page elements.
//
// The text is first read by src/lib/help/markdown.ts into plain pieces;
// here each piece becomes a React element. Text always goes in as text
// (never as HTML), so nothing in a page can run as code. Links were already
// checked (https, mailto or a page of the portal); outside links open in a
// new tab without passing on where the reader came from.
//
// No hooks, so it works both on the server (the Help pages) and in the
// browser (the live preview in the team's editor).
import type { ReactNode } from "react";
import Link from "next/link";
import { parseMarkdown, type Inline } from "@/lib/help/markdown";

function inline(pieces: Inline[]): ReactNode[] {
  return pieces.map((p, i) => {
    switch (p.t) {
      case "text": return p.v;
      case "code": return <code key={i} className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[0.9em]">{p.v}</code>;
      case "strong": return <strong key={i} className="font-semibold text-ink">{inline(p.c)}</strong>;
      case "em": return <em key={i}>{inline(p.c)}</em>;
      case "link":
        // A page of the portal opens in place; anything else in a new tab.
        return p.href.startsWith("/")
          ? <Link key={i} href={p.href} className="text-blue hover:underline">{inline(p.c)}</Link>
          : <a key={i} href={p.href} target="_blank" rel="noopener noreferrer" className="text-blue hover:underline">{inline(p.c)}</a>;
    }
  });
}

export function Markdown({ source }: { source: string }) {
  return (
    <div className="flex flex-col gap-4 leading-relaxed text-ink-2">
      {parseMarkdown(source).map((b, i) => {
        if (b.t === "heading") {
          return b.level === 2
            ? <h2 key={i} className="mt-3 font-display text-xl font-semibold tracking-tight text-ink">{inline(b.c)}</h2>
            : <h3 key={i} className="mt-2 font-display text-lg font-semibold text-ink">{inline(b.c)}</h3>;
        }
        if (b.t === "list") {
          const items = b.items.map((item, j) => <li key={j}>{inline(item)}</li>);
          return b.ordered
            ? <ol key={i} className="flex list-decimal flex-col gap-1.5 pl-6">{items}</ol>
            : <ul key={i} className="flex list-disc flex-col gap-1.5 pl-6">{items}</ul>;
        }
        return <p key={i}>{inline(b.c)}</p>;
      })}
    </div>
  );
}
