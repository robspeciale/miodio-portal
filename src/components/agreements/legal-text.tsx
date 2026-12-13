// Shows a legal document (the NDA, the Terms of Service) written in simple
// Markdown. Unlike the help pages, every line is its own paragraph, because
// numbered clauses ("1.1 ...", "1.2 ...") sit on lines right after each other.
// Text always goes in as text (never as HTML). Works on the server and in
// the browser.
import type { ReactNode } from "react";
import { parseInline, type Inline } from "@/lib/help/markdown";

function inline(pieces: Inline[]): ReactNode[] {
  return pieces.map((p, i) => {
    switch (p.t) {
      case "text": return p.v;
      case "code": return <code key={i}>{p.v}</code>;
      case "strong": return <strong key={i} className="font-semibold text-ink">{inline(p.c)}</strong>;
      case "em": return <em key={i}>{inline(p.c)}</em>;
      case "link": return <a key={i} href={p.href} target="_blank" rel="noopener noreferrer" className="text-blue hover:underline">{inline(p.c)}</a>;
    }
  });
}

export function LegalText({ source }: { source: string }) {
  return (
    <div className="flex flex-col gap-2 text-sm leading-relaxed text-ink-2">
      {source.replace(/\r\n?/g, "\n").split("\n").map((raw, i) => {
        const line = raw.trim();
        if (!line || /^-{3,}$/.test(line)) return null;
        const heading = /^(#{1,4})\s+(.*)$/.exec(line);
        if (heading) {
          const c = inline(parseInline(heading[2]));
          return heading[1].length <= 1
            ? <h2 key={i} className="mt-4 font-display text-lg font-semibold text-ink">{c}</h2>
            : <h3 key={i} className="mt-3 font-semibold text-ink">{c}</h3>;
        }
        if (line.startsWith(">")) {
          return <p key={i} className="border-l-2 border-line pl-3">{inline(parseInline(line.replace(/^>\s?/, "")))}</p>;
        }
        if (/^[-*]\s+/.test(line)) {
          return <p key={i} className="pl-4">• {inline(parseInline(line.replace(/^[-*]\s+/, "")))}</p>;
        }
        return <p key={i}>{inline(parseInline(line))}</p>;
      })}
    </div>
  );
}
