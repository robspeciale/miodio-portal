"use client";
// The text of one approval version, with comments pinned to words.
//
// * Words that have a comment are highlighted, and a small number after
//   them matches the number on the comment in the side panel.
// * Selecting words (mouse, touch or keyboard) opens a form under the text
//   to comment on exactly those words. The selection is saved as character
//   positions in the version's text, which never changes (versions are never
//   edited), so the pin always stays on the same words.
import { useState } from "react";
import { useTranslations } from "next-intl";
import { CommentForm } from "./comment-form";

export type Pin = { number: number; start: number; end: number; resolved: boolean };

type Props = {
  versionId: string;
  content: string;
  pins: Pin[];
  canComment: boolean;
};

// Splits the text at every pin's start and end, so each piece is either
// plain or covered by one or more pins.
function pieces(content: string, pins: Pin[]) {
  const cuts = new Set([0, content.length]);
  for (const p of pins) {
    cuts.add(Math.min(p.start, content.length));
    cuts.add(Math.min(p.end, content.length));
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  return sorted.slice(0, -1).map((start, i) => {
    const end = sorted[i + 1];
    const covering = pins.filter((p) => p.start < end && p.end > start);
    // Numbers to show right after this piece: pins that end here.
    const endingHere = pins.filter((p) => Math.min(p.end, content.length) === end);
    return { start, end, text: content.slice(start, end), covering, endingHere };
  });
}

// How many characters of the text come before (node, offset). The pin
// numbers are drawn by CSS (not real text), so they are never counted.
function offsetIn(container: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(container);
  range.setEnd(node, offset);
  return range.toString().length;
}

export function VersionContent({ versionId, content, pins, canComment }: Props) {
  const t = useTranslations("approvals.comment");
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);

  // After a mouse or touch selection ends, or a keyboard selection changes,
  // read what is selected inside the text box.
  function readSelection(e: React.SyntheticEvent<HTMLDivElement>) {
    if (!canComment) return;
    const box = e.currentTarget;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!box.contains(range.startContainer) || !box.contains(range.endContainer)) return;
    let start = offsetIn(box, range.startContainer, range.startOffset);
    let end = offsetIn(box, range.endContainer, range.endOffset);
    // Leave out spaces around the selection.
    while (start < end && /\s/.test(content[start])) start++;
    while (end > start && /\s/.test(content[end - 1])) end--;
    if (end > start) setSelection({ start, end });
  }

  const quote = selection ? content.slice(selection.start, selection.end) : "";

  return (
    <div className="flex flex-col gap-4">
      <div
        data-testid="version-text"
        onMouseUp={readSelection}
        onTouchEnd={readSelection}
        onKeyUp={readSelection}
        className="whitespace-pre-wrap break-words text-base leading-8 text-ink"
      >
        {pieces(content, pins).map((p) => (
          <span key={p.start}>
            {p.covering.length > 0 ? (
              <mark
                className={`rounded-sm bg-transparent text-ink underline decoration-2 underline-offset-4 ${
                  p.covering.every((c) => c.resolved) ? "decoration-ink-3" : "decoration-amber"
                }`}
              >
                {p.text}
              </mark>
            ) : (
              p.text
            )}
            {p.endingHere.map((pin) => (
              // The number comes from data-n through CSS, so it is not part of the text.
              <span
                key={pin.number}
                data-n={pin.number}
                aria-hidden="true"
                className={`ml-0.5 inline-grid size-5 place-items-center rounded-full align-middle font-mono text-[11px] leading-none text-bg after:content-[attr(data-n)] ${
                  pin.resolved ? "bg-ink-3" : "bg-amber"
                }`}
              />
            ))}
          </span>
        ))}
      </div>

      {canComment && !selection && <p className="text-sm text-ink-3">{t("selectHint")}</p>}
      {selection && (
        <div data-testid="pinned-comment" className="rounded-xl border border-amber/40 bg-surface-2 p-4">
          <CommentForm
            key={`${selection.start}-${selection.end}`}
            versionId={versionId}
            anchor={selection}
            label={t("pinnedLabel", { quote: quote.length > 80 ? `${quote.slice(0, 80)}...` : quote })}
            placeholder={t("pinnedPlaceholder")}
            onDone={() => setSelection(null)}
            onCancel={() => setSelection(null)}
            autoFocus
          />
        </div>
      )}
    </div>
  );
}
