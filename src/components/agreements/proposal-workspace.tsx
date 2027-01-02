"use client";
// The team's proposal screen layout (option D, Rob 2026-12-14):
//   * Closed preview: a section list on the left, the numbered sections in the
//     middle and the "where it stands / what's left / next button" panel on
//     the right.
//   * Open preview: the section list and the right panel fold away, a slim
//     bar with the status and the next button shows on top, and the client's
//     page docks on the right. It updates as you type in the details form,
//     and the part you are editing lights up. Clicking a part jumps to it.
// The preview opens and closes with the Preview button (PreviewToggle), the
// "See on the client's page" links, or the P key.
//
// IMPORTANT: the sections (`main`) always stay in the same place in the page
// tree, open or closed. If they moved, React would rebuild them and anything
// typed but not saved yet would be lost. So the layout only swaps CSS classes.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ProposalPreview, type PreviewData, type PreviewDevice, type PreviewPart } from "./proposal-preview";

// The browser event the toggle buttons send ("open", "close" or "toggle").
const EVENT = "proposal-preview";
type Command = "open" | "close" | "toggle";
export const sendPreview = (command: Command) => window.dispatchEvent(new CustomEvent<Command>(EVENT, { detail: command }));

// Which details field fills which part of the client's page.
const PART_OF: Record<string, PreviewPart> = {
  title: "head", client_legal_name: "head", valid_until: "head", is_test: "head",
  purpose: "purpose", scope: "scope", deliverables: "deliverables", not_included: "notIncluded", timeline: "timeline",
  deposit: "price", allow_pay_in_full: "price",
};
// And the other way round: the field to jump to when a part is clicked.
const FIELD_OF: Record<PreviewPart, string> = {
  head: "title", purpose: "purpose", scope: "scope", deliverables: "deliverables", notIncluded: "not_included", timeline: "timeline", price: "deposit",
};

// A button that opens, closes or toggles the preview (used by the server page).
export function PreviewToggle({ command = "toggle", label, className }: { command?: Command; label: string; className: string }) {
  return <button type="button" onClick={() => sendPreview(command)} className={className}>{label}</button>;
}

export function ProposalWorkspace({ formId, data, toc, main, side, strip }: {
  formId: string; // the id of the details <form> the fields belong to
  data: PreviewData; // the saved values, as the starting point
  toc: ReactNode; // the section list (left)
  main: ReactNode; // the numbered sections (middle)
  side: ReactNode; // the status panel (right)
  strip: ReactNode; // the slim status bar shown while the preview is open
}) {
  const t = useTranslations("agreements.team.layout");
  const [open, setOpen] = useState(false);
  const [device, setDevice] = useState<PreviewDevice>("desktop");
  const [live, setLive] = useState<PreviewData>(data);
  const [focus, setFocus] = useState<PreviewPart | null>(null);

  // Start again from the saved values whenever the page reloads with new ones
  // (after Save). React's way: remember the last values and compare while drawing.
  const [saved, setSaved] = useState(data);
  if (saved !== data) { setSaved(data); setLive(data); }

  // Open / close / toggle from the buttons and the P key.
  useEffect(() => {
    const onCommand = (e: Event) => {
      const c = (e as CustomEvent<Command>).detail;
      setOpen((was) => (c === "open" ? true : c === "close" ? false : !was));
    };
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
      if (typing || e.ctrlKey || e.metaKey || e.altKey || e.key.toLowerCase() !== "p") return;
      e.preventDefault();
      setOpen((was) => !was);
    };
    window.addEventListener(EVENT, onCommand);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener(EVENT, onCommand); window.removeEventListener("keydown", onKey); };
  }, []);

  // Follow what is typed in the details form, and which field has focus.
  useEffect(() => {
    // Only fields that belong to our details form count.
    const fieldOf = (e: Event) => {
      const el = e.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
      return el && "form" in el && el.form?.id === formId ? el : null;
    };
    const onInput = (e: Event) => {
      const el = fieldOf(e);
      if (!el) return;
      const v = el instanceof HTMLInputElement && el.type === "checkbox" ? el.checked : el.value;
      const blank = (s: string) => (s.trim() ? s : null);
      setLive((d) => {
        switch (el.name) {
          case "title": return { ...d, title: String(v) };
          case "client_legal_name": return { ...d, preparedFor: blank(String(v)) };
          case "purpose": case "scope": case "deliverables": case "timeline": return { ...d, [el.name]: blank(String(v)) };
          case "not_included": return { ...d, notIncluded: blank(String(v)) };
          case "deposit": { const n = Number(v); return Number.isFinite(n) && n >= 1 && n <= 100 ? { ...d, depositPercent: n } : d; }
          case "allow_pay_in_full": return { ...d, allowPayInFull: Boolean(v) };
          case "is_test": return { ...d, isTest: Boolean(v) };
          case "valid_until": return { ...d, validUntil: blank(String(v)) };
          default: return d;
        }
      });
    };
    const onFocus = (e: Event) => {
      const el = fieldOf(e);
      if (el && PART_OF[el.name]) setFocus(PART_OF[el.name]);
      // The line forms (pricing section) are separate forms: they light up the price.
      else if ((e.target as HTMLElement | null)?.closest?.("#pricing")) setFocus("price");
    };
    document.addEventListener("input", onInput);
    document.addEventListener("change", onInput);
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("input", onInput);
      document.removeEventListener("change", onInput);
      document.removeEventListener("focusin", onFocus);
    };
  }, [formId]);

  // Clicking a part of the preview: scroll to its field and put the cursor there.
  const pick = useCallback((p: PreviewPart) => {
    const form = document.getElementById(formId) as HTMLFormElement | null;
    const field = form?.elements.namedItem(FIELD_OF[p]);
    const target = field instanceof HTMLElement && !(field as HTMLInputElement).disabled ? field : document.getElementById(p === "price" ? "pricing" : "content");
    target?.scrollIntoView({ behavior: "smooth", block: "center" });
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) target.focus({ preventScroll: true });
    setFocus(p);
  }, [formId]);

  const seg = (d: PreviewDevice, label: string) => (
    <button type="button" onClick={() => setDevice(d)} aria-pressed={device === d}
      className={`rounded-md px-2.5 py-1 text-xs font-medium ${device === d ? "bg-surface-2 text-ink" : "text-ink-3 hover:text-ink"}`}>{label}</button>
  );

  return (
    <div className="flex flex-col gap-5">
      {/* The slim status bar: only while the preview is open. */}
      <div className={open ? "" : "hidden"}>{strip}</div>
      <div className={`grid items-start gap-5 ${open ? "xl:grid-cols-[minmax(0,1fr)_minmax(0,560px)]" : "xl:grid-cols-[180px_minmax(0,1fr)_320px]"}`}>
        <nav aria-label={t("sections")} className={open ? "hidden" : "hidden xl:sticky xl:top-6 xl:block"}>{toc}</nav>
        <div className="flex min-w-0 flex-col gap-5">{main}</div>
        <div className={open ? "hidden" : "flex flex-col gap-5 xl:sticky xl:top-6"}>{side}</div>
        {open && (
          <aside aria-label={t("previewTitle")} className="flex flex-col gap-3 xl:sticky xl:top-6">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium">{t("previewTitle")}</p>
              <span className="text-xs text-ink-3">{t("previewHint")}</span>
              <span className="ml-auto flex rounded-lg border border-hair p-0.5">{seg("desktop", t("desktop"))}{seg("phone", t("phone"))}</span>
            </div>
            <div className="max-h-[calc(100dvh-8rem)] overflow-y-auto">
              <ProposalPreview data={live} highlight={focus} onPick={pick} device={device} />
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
