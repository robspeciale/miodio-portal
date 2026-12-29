"use client";

// The team's quick search. Press Ctrl+K (Cmd+K on a Mac) anywhere, or the
// search button in the top bar, and type: it lists the menu pages whose
// name matches, and companies and quotes found by
// GET /api/team/search (src/lib/search/team.ts). Arrow keys move, Enter
// opens, Esc closes.
//
// Built for the portal (no outside library). It is a modal dialog: focus
// stays inside while it is open and goes back to where it was on close.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useNavEntries } from "@/components/team/nav";
import type { SearchHit } from "@/lib/search/team";

type Show = Parameters<typeof useNavEntries>[0];
// One line of the results.
type Row = { key: string; href: string; title: string; detail: string | null; group: "pages" | "companies" | "quotes" };

// True on a Mac, so the hint says ⌘K instead of Ctrl K. Read once in the browser.
const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export function QuickSearch({ show }: { show: Show }) {
  const t = useTranslations("search");
  const router = useRouter();
  const pages = useNavEntries(show);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const [mac, setMac] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const listId = useId();

  // Ctrl+K / Cmd+K opens (or closes) it from anywhere on the page.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    // Runs after mount, in the browser only.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMac(isMac());
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // On open: remember where focus was and move it into the box. On close:
  // clear the box and put focus back.
  useEffect(() => {
    if (open) {
      opener.current = document.activeElement as HTMLElement | null;
      input.current?.focus();
    } else {
      opener.current?.focus?.();
    }
  }, [open]);

  // Ask the server for companies and quotes, 200 ms after typing stops.
  // Fewer than 2 letters asks nothing.
  useEffect(() => {
    if (!open) return;
    const q = text.trim();
    if (q.length < 2) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/team/search?q=${encodeURIComponent(q)}`, { signal: ctrl.signal, cache: "no-store" });
        if (res.ok) setHits(((await res.json()) as { hits: SearchHit[] }).hits);
      } catch {
        // A cancelled or failed search leaves the last results.
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 200);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [text, open]);

  // Everything to show, pages first. Pages match on any word of their name.
  const rows: Row[] = useMemo(() => {
    const q = text.trim().toLowerCase();
    const pageRows: Row[] = pages
      .filter((p) => q === "" || p.label.toLowerCase().includes(q))
      .map((p) => ({ key: `p-${p.href}`, href: p.href, title: p.label, detail: null, group: "pages" }));
    if (q.length < 2) return pageRows;
    const found: Row[] = hits.map((h) => ({
      key: `${h.kind}-${h.href}`, href: h.href, title: h.title,
      detail: h.kind === "quote" ? h.detail : t(`status.${h.kind}`),
      group: h.kind === "quote" ? "quotes" : "companies",
    }));
    return [...pageRows, ...found.filter((r) => r.group === "companies"), ...found.filter((r) => r.group === "quotes")];
  }, [pages, hits, text, t]);

  const close = useCallback(() => {
    setOpen(false);
    setText("");
    setHits([]);
    setActive(0);
  }, []);

  const go = (row: Row | undefined) => {
    if (!row) return;
    close();
    router.push(row.href);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(rows.length - 1, i + 1)); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); return; }
    if (e.key === "Enter") { e.preventDefault(); go(rows[active]); return; }
    // Keep Tab inside the dialog: the box is the only stop.
    if (e.key === "Tab") e.preventDefault();
  };

  // Keeps the highlighted line in view as the arrow keys move.
  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, listId]);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} data-testid="quick-search-open" aria-label={t("button")}
        className="flex size-9 items-center justify-center gap-2 rounded-full border border-hair bg-surface text-sm text-ink-3 hover:border-ink-3 hover:text-ink-2 sm:h-auto sm:w-56 sm:rounded-xl sm:px-3 sm:py-1.5 lg:w-72">
        {/* Phones: only the magnifying glass shows; the words and the
            shortcut appear from tablet width up. */}
        <svg aria-hidden="true" viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8">
          <circle cx="9" cy="9" r="5.5" /><path d="m13.5 13.5 3.5 3.5" strokeLinecap="round" />
        </svg>
        <span className="hidden flex-1 text-left sm:inline">{t("button")}</span>
        <kbd className="hidden rounded-md border border-hair bg-surface-2 px-1.5 font-mono text-[11px] sm:inline">{mac ? "⌘K" : "Ctrl K"}</kbd>
      </button>

      {/* Drawn at the end of the page, not here in the top bar: the bar blurs
          what is behind it, and that would keep the dimmed layer inside the bar. */}
      {open && createPortal(
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-bg/60 px-4 pt-[12vh] backdrop-blur-sm"
          onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
          <div role="dialog" aria-modal="true" aria-label={t("title")} data-testid="quick-search"
            className="w-full max-w-xl overflow-hidden rounded-2xl border border-hair bg-bg shadow-2xl">
            <div className="flex items-center gap-3 border-b border-hair px-4">
              <svg aria-hidden="true" viewBox="0 0 20 20" className="size-4 shrink-0 text-ink-3" fill="none" stroke="currentColor" strokeWidth="1.8">
                <circle cx="9" cy="9" r="5.5" /><path d="m13.5 13.5 3.5 3.5" strokeLinecap="round" />
              </svg>
              <input ref={input} value={text} onChange={(e) => { setText(e.target.value); setActive(0); }} onKeyDown={onKeyDown}
                role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={rows[active] ? `${listId}-${active}` : undefined}
                aria-autocomplete="list" placeholder={t("placeholder")} autoComplete="off" spellCheck={false} data-no-ring
                className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-ink-3" />
              {loading && <span className="text-xs text-ink-3">{t("searching")}</span>}
              <kbd className="rounded-md border border-hair bg-surface-2 px-1.5 font-mono text-[11px] text-ink-3">Esc</kbd>
            </div>
            <ul id={listId} role="listbox" aria-label={t("results")} className="max-h-[50vh] overflow-y-auto p-2">
              {rows.length === 0 && (
                <li className="px-3 py-6 text-center text-sm text-ink-3">{text.trim().length < 2 ? t("typeMore") : t("none")}</li>
              )}
              {rows.map((row, i) => (
                <li key={row.key} role="presentation">
                  {/* A small heading where a new group starts. */}
                  {(i === 0 || rows[i - 1].group !== row.group) && (
                    <p className="px-3 pb-1 pt-2 font-mono text-[10px] uppercase tracking-[0.18em] text-ink-3">{t(`group.${row.group}`)}</p>
                  )}
                  <div id={`${listId}-${i}`} role="option" aria-selected={i === active}
                    onMouseMove={() => setActive(i)} onClick={() => go(row)}
                    className={`flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm ${i === active ? "bg-surface-2 text-ink" : "text-ink-2"}`}>
                    <span className="min-w-0 flex-1 truncate">{row.title}</span>
                    {row.detail && <span className="max-w-[40%] truncate text-xs text-ink-3">{row.detail}</span>}
                    {i === active && <span aria-hidden="true" className="text-xs text-ink-3">↵</span>}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
