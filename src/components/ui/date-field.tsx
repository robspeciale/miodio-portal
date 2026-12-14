"use client";

// A date (or month) picker that matches the portal's look.
//
// Browsers draw <input type="date"> and <input type="month"> each in their
// own way (and Firefox and Safari have no month picker at all), so those
// boxes looked out of place on the dark theme. This one is a button that
// shows the chosen date ("Dec 13, 2026"); pressing it opens a small
// calendar under it.
//
// The form still gets the same value as before, because a hidden input
// with the same name carries it: "2026-12-13" for a date, "2026-12" for a
// month. So the server code that reads the form did not change at all.
//
// Keyboard: arrows move one day (or month); Page Up / Page Down move one
// month (or year); Enter picks; Escape closes.
//
// Dates are handled as plain "YYYY-MM-DD" text and all date math uses UTC,
// so the person's time zone can never shift a date by one day.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

type Props = {
  name: string;
  // "date" → YYYY-MM-DD, "month" → YYYY-MM.
  mode?: "date" | "month";
  defaultValue?: string | null;
  // Earliest / latest allowed value, in the same format as the value.
  min?: string;
  max?: string;
  required?: boolean;
  disabled?: boolean;
  // The id of a <form> elsewhere on the page that this field belongs to
  // (for a field that sits outside its form's tags).
  form?: string;
  // Read out when there is no visible label next to it.
  "aria-label"?: string;
  // Classes for the button (pass the page's usual input classes).
  className?: string;
};

// ---- Small date helpers (all in UTC) ----
const pad = (n: number) => String(n).padStart(2, "0");
// "2026-12-13" → Date at midnight UTC.
const parse = (v: string) => new Date(Date.UTC(+v.slice(0, 4), +v.slice(5, 7) - 1, v.length > 7 ? +v.slice(8, 10) : 1));
const toDay = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const toMonth = (d: Date) => toDay(d).slice(0, 7);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
// Same day in another month, kept inside that month (Jan 31 + 1 → Feb 28).
const addMonths = (d: Date, n: number) => {
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d.getUTCDate(), last)));
};
// Today's date where the person is (not UTC), as a UTC midnight date.
const today = () => { const n = new Date(); return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())); };

export function DateField({ name, mode = "date", defaultValue, min, max, required, disabled, form, className, ...rest }: Props) {
  const t = useTranslations("dateField");
  const locale = useLocale();
  const id = useId();
  const isMonth = mode === "month";
  const fmt = isMonth ? toMonth : toDay;

  // The chosen value ("" when empty), whether the calendar is open, and the
  // day (or month) the keyboard is on inside the calendar.
  const [value, setValue] = useState(defaultValue ?? "");
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(() => (defaultValue ? parse(defaultValue) : today()));
  const wrap = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const hidden = useRef<HTMLInputElement>(null);
  // Tell the page when the chosen value changes, the way a normal field does
  // (a "change" event), so code listening to the form (the proposal preview)
  // sees it. Skipped for the starting value.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    hidden.current?.dispatchEvent(new Event("change", { bubbles: true }));
  }, [value]);

  // Is this day/month outside min..max? (Text compare works for ISO dates.)
  const blocked = (v: string) => (!!min && v < min) || (!!max && v > max);

  // Words for the button and the calendar, in the page's language.
  const words = useMemo(() => ({
    value: new Intl.DateTimeFormat(locale, isMonth ? { month: "long", year: "numeric", timeZone: "UTC" } : { dateStyle: "medium", timeZone: "UTC" }),
    title: new Intl.DateTimeFormat(locale, isMonth ? { year: "numeric", timeZone: "UTC" } : { month: "long", year: "numeric", timeZone: "UTC" }),
    cell: new Intl.DateTimeFormat(locale, isMonth ? { month: "short", timeZone: "UTC" } : { day: "numeric", timeZone: "UTC" }),
    full: new Intl.DateTimeFormat(locale, isMonth ? { month: "long", year: "numeric", timeZone: "UTC" } : { dateStyle: "full", timeZone: "UTC" }),
    weekday: new Intl.DateTimeFormat(locale, { weekday: "narrow", timeZone: "UTC" }),
  }), [locale, isMonth]);

  // The cells the calendar shows: 6 weeks of days (from the Sunday on or
  // before the 1st), or the 12 months of the year.
  const cells = useMemo(() => {
    if (isMonth) return Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(cursor.getUTCFullYear(), i, 1)));
    const first = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), 1));
    const start = addDays(first, -first.getUTCDay());
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [cursor, isMonth]);

  // While open: close on a click outside, and keep keyboard focus on the
  // day the cursor is on.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    grid.current?.querySelector<HTMLButtonElement>('[data-cursor="true"]')?.focus();
    return () => document.removeEventListener("pointerdown", away);
  }, [open, cursor]);

  const pick = (d: Date) => {
    const v = fmt(d);
    if (blocked(v)) return;
    setValue(v);
    setOpen(false);
    button.current?.focus();
  };

  // Moves the keyboard cursor; one "step" is a day (or a month).
  const step = (n: number) => setCursor((c) => (isMonth ? addMonths(c, n) : addDays(c, n)));
  // One "page" is a month (or a year).
  const page = (n: number) => setCursor((c) => addMonths(c, isMonth ? n * 12 : n));

  const onKey = (e: React.KeyboardEvent) => {
    const cols = isMonth ? 3 : 7;
    const keys: Record<string, () => void> = {
      ArrowLeft: () => step(-1), ArrowRight: () => step(1),
      ArrowUp: () => step(-cols), ArrowDown: () => step(cols),
      PageUp: () => page(-1), PageDown: () => page(1),
      Enter: () => pick(cursor),
      Escape: () => { setOpen(false); button.current?.focus(); },
    };
    if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
  };

  const now = fmt(today());
  const navBtn = "grid size-8 place-items-center rounded-lg text-ink-2 hover:bg-surface-2 hover:text-ink";

  return (
    <div ref={wrap} className="relative">
      <button ref={button} type="button" disabled={disabled} aria-haspopup="dialog" aria-expanded={open}
        aria-controls={open ? id : undefined}
        // With an aria-label, say it together with the chosen date.
        aria-label={rest["aria-label"] ? `${rest["aria-label"]}: ${value ? words.value.format(parse(value)) : t(isMonth ? "pickMonth" : "pick")}` : undefined}
        onClick={() => { setCursor(value ? parse(value) : today()); setOpen((o) => !o); }}
        className={`${className ?? ""} flex items-center justify-between gap-2 text-left disabled:opacity-60`}>
        <span className={value ? "" : "text-ink-3"}>
          {value ? words.value.format(parse(value)) : t(isMonth ? "pickMonth" : "pick")}
        </span>
        {/* Small calendar icon. */}
        <svg aria-hidden="true" viewBox="0 0 20 20" className="size-4 shrink-0 text-ink-3" fill="none" stroke="currentColor" strokeWidth="1.6">
          <rect x="3" y="4.5" width="14" height="12" rx="2" /><path d="M3 8.5h14M7 3v3M13 3v3" strokeLinecap="round" />
        </svg>
      </button>

      {/* What the form sends. It is see-through and sits under the button (after it, so a
          <label> around this field names the button, not this input)
          so the browser's "please fill in this field" bubble points here. */}
      <input ref={hidden} name={name} value={value} required={required} disabled={disabled} form={form} onChange={() => {}}
        tabIndex={-1} aria-hidden="true" className="pointer-events-none absolute inset-0 opacity-0" />

      {open && (
        <div id={id} role="dialog" aria-label={rest["aria-label"] ?? t(isMonth ? "pickMonth" : "pick")}
          className="toast-in absolute left-0 top-full z-40 mt-2 w-72 rounded-xl border border-hair bg-bg p-3 shadow-lg shadow-black/25">
          {/* Header: ‹  December 2026  › */}
          <div className="mb-2 flex items-center justify-between">
            <button type="button" onClick={() => page(-1)} aria-label={t(isMonth ? "prevYear" : "prevMonth")} className={navBtn}>‹</button>
            <p className="font-medium" aria-live="polite">{words.title.format(cursor)}</p>
            <button type="button" onClick={() => page(1)} aria-label={t(isMonth ? "nextYear" : "nextMonth")} className={navBtn}>›</button>
          </div>

          {/* Weekday letters (S M T W T F S) above the days. */}
          {!isMonth && (
            <div aria-hidden="true" className="grid grid-cols-7 text-center font-mono text-[11px] text-ink-3">
              {cells.slice(0, 7).map((d) => <span key={d.getTime()} className="py-1">{words.weekday.format(d)}</span>)}
            </div>
          )}

          {/* The days (or months). Only the cursor's cell is in the Tab order;
              arrows move between cells. */}
          <div ref={grid} role="grid" onKeyDown={onKey} className={`grid gap-1 ${isMonth ? "grid-cols-3" : "grid-cols-7"}`}>
            {cells.map((d) => {
              const v = fmt(d);
              const chosen = v === value;
              const here = v === fmt(cursor);
              const outside = !isMonth && d.getUTCMonth() !== cursor.getUTCMonth();
              const off = blocked(v);
              return (
                <button key={v} type="button" role="gridcell" tabIndex={here ? 0 : -1} data-cursor={here}
                  aria-selected={chosen} aria-disabled={off} aria-label={words.full.format(d)}
                  onClick={() => pick(d)}
                  className={`rounded-lg text-sm ${isMonth ? "py-2.5" : "aspect-square"} ${
                    chosen ? "bg-blue font-medium text-white"
                      : off ? "cursor-not-allowed text-ink-3/40"
                      : `hover:bg-surface-2 ${outside ? "text-ink-3" : "text-ink"}`
                  } ${v === now && !chosen ? "ring-1 ring-blue/60" : ""} focus-visible:outline-2 focus-visible:outline-blue`}>
                  {words.cell.format(d)}
                </button>
              );
            })}
          </div>

          {/* Quick buttons: jump to today, or empty the field. */}
          <div className="mt-3 flex justify-between border-t border-hair pt-2 text-sm">
            <button type="button" onClick={() => pick(today())} disabled={blocked(now)}
              className="rounded-md px-2 py-1 text-blue hover:bg-surface-2 disabled:opacity-40">
              {t(isMonth ? "thisMonth" : "today")}
            </button>
            {!required && (
              <button type="button" onClick={() => { setValue(""); setOpen(false); button.current?.focus(); }}
                className="rounded-md px-2 py-1 text-ink-2 hover:bg-surface-2">
                {t("clear")}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
