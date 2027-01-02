"use client";

// A table the person can sort and search. Click a column heading to sort
// by it (again to flip the order); type in the box above to keep only the
// rows that contain the words. Both happen in the browser on the rows the
// page already has, so nothing is fetched again.
//
// The page (a server component) builds every cell itself, with its own
// links, pills and formatting, and passes:
//   * cells: what each cell shows;
//   * sort:  the value each cell sorts by (a number, text, or null for
//            "nothing", which always goes last);
//   * text:  the words the search box looks in (defaults to the sort values);
//   * tags:  for each filter, the choices this row belongs to (optional).
// With `stack`, each row becomes a small card on a phone.
// So the look of each table stays exactly as the page draws it.
import { useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

export type Column = {
  label: string;
  align?: "left" | "right";
  // Extra classes for this column's cells (padding, font, colour).
  cellClass?: string;
  // false: the heading is plain text, not a sort button.
  sortable?: boolean;
};

export type Row = {
  key: string;
  cells: ReactNode[];
  sort: (string | number | null)[];
  text?: string;
  // One list for each entry of `filters`: the values this row matches.
  tags?: string[][];
  className?: string;
};

// A drop-down above the table that keeps only the rows with one value.
export type Filter = { label: string; all: string; options: { value: string; label: string }[] };

type Props = {
  columns: Column[];
  rows: Row[];
  // Read out for the table and the search box ("Clients").
  caption: string;
  // The order before anyone clicks: column index and direction.
  initialSort?: { col: number; dir: "asc" | "desc" };
  // The search box shows only when there are more rows than this.
  searchFrom?: number;
  filters?: Filter[];
  // On phones, show each row as a card with the column names beside the values.
  stack?: boolean;
  testId?: string;
};

// Compares two sort values; empty values go last whatever the direction.
function compare(a: string | number | null, b: string | number | null): number {
  if (a === b) return 0;
  if (a === null || a === "") return 1;
  if (b === null || b === "") return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

const NO_FILTERS: Filter[] = [];

export function DataTable({ columns, rows, caption, initialSort, searchFrom = 5, filters = NO_FILTERS, stack = false, testId }: Props) {
  const t = useTranslations("table");
  const [sort, setSort] = useState(initialSort ?? null);
  const [query, setQuery] = useState("");
  // The chosen value of each filter; "" means all.
  const [chosen, setChosen] = useState<string[]>(() => filters.map(() => ""));
  const narrowed = query !== "" || chosen.some(Boolean);

  // The rows to draw: kept by the box and the filters, then sorted.
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const kept = rows.filter((r) => {
      if (!chosen.every((value, i) => !value || r.tags?.[i]?.includes(value))) return false;
      if (words.length === 0) return true;
      const hay = (r.text ?? r.sort.filter((v) => v !== null).join(" ")).toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    if (!sort) return kept;
    const sorted = [...kept].sort((x, y) => {
      const a = x.sort[sort.col] ?? null;
      const b = y.sort[sort.col] ?? null;
      // Empty values stay last in both directions.
      if (a === null || a === "" || b === null || b === "") return compare(a, b);
      return sort.dir === "asc" ? compare(a, b) : compare(b, a);
    });
    return sorted;
  }, [rows, query, sort, chosen]);

  // Classes for card mode. The roles are written out because a browser stops
  // treating a table as a table once its parts are not laid out as one.
  const card = (classes: string) => (stack ? classes : "");
  const role = (name: string) => (stack ? name : undefined);

  const toggle = (col: number) =>
    setSort((s) => (s && s.col === col ? { col, dir: s.dir === "asc" ? "desc" : "asc" } : { col, dir: "asc" }));

  return (
    <div data-testid={testId}>
      {rows.length > searchFrom && (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <label className="relative flex-1 max-w-xs">
            <span className="sr-only">{t("search", { what: caption })}</span>
            <svg aria-hidden="true" viewBox="0 0 20 20" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-3" fill="none" stroke="currentColor" strokeWidth="1.8">
              <circle cx="9" cy="9" r="5.5" /><path d="m13.5 13.5 3.5 3.5" strokeLinecap="round" />
            </svg>
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("placeholder")}
              className="w-full rounded-lg border border-hair bg-surface-2 py-1.5 pl-8 pr-3 text-sm focus:border-blue focus:outline-none" />
          </label>
          {filters.map((f, i) => (
            <label key={f.label} className="flex items-center gap-2 text-sm text-ink-2">{f.label}
              <select value={chosen[i]} onChange={(e) => setChosen(chosen.map((v, n) => (n === i ? e.target.value : v)))}
                className="rounded-lg border border-hair bg-surface-2 px-2 py-1.5 text-sm text-ink focus:border-blue focus:outline-none">
                <option value="">{f.all}</option>
                {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
          ))}
          {/* Says how many rows are left; read out when it changes. */}
          <p className="text-xs text-ink-3" aria-live="polite">
            {narrowed ? t("count", { shown: shown.length, total: rows.length }) : ""}
          </p>
        </div>
      )}
      <div className="overflow-x-auto">
        <table role={role("table")} className={`w-full text-sm ${card("max-md:block")}`}>
          <caption className="sr-only">{caption}</caption>
          <thead role={role("rowgroup")} className={card("max-md:block")}>
            <tr role={role("row")} className={`text-left font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3 ${card("max-md:flex max-md:flex-wrap max-md:gap-x-4")}`}>
              {columns.map((c, i) => {
                const on = sort?.col === i;
                const right = c.align === "right";
                return (
                  <th key={i} scope="col" role={role("columnheader")} aria-sort={on ? (sort!.dir === "asc" ? "ascending" : "descending") : undefined}
                    className={`pb-3 font-normal ${i < columns.length - 1 ? "pr-4" : ""} ${right ? "text-right" : ""}`}>
                    {c.sortable === false ? c.label : (
                      <button type="button" onClick={() => toggle(i)}
                        className={`inline-flex items-center gap-1 uppercase tracking-[0.15em] hover:text-ink ${on ? "text-ink" : ""} ${right ? "flex-row-reverse" : ""}`}>
                        {c.label}
                        {/* Arrow: up for ascending, down for descending, faint when not sorted. */}
                        <svg aria-hidden="true" viewBox="0 0 10 10" className={`size-2.5 ${on ? "" : "opacity-30"}`}>
                          {on && sort!.dir === "desc"
                            ? <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                            : <path d="M2 6.5 5 3.5 8 6.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />}
                        </svg>
                      </button>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody role={role("rowgroup")} className={`divide-y divide-hair ${card("max-md:block")}`}>
            {shown.map((r) => (
              <tr key={r.key} role={role("row")} className={`${r.className ?? ""} ${card("max-md:block max-md:py-3")}`}>
                {r.cells.map((cell, i) => (
                  <td key={i} role={role("cell")} className={`${columns[i]?.cellClass ?? "py-3"} ${i < columns.length - 1 ? "pr-4" : ""} ${columns[i]?.align === "right" ? "text-right" : ""} ${card("max-md:flex max-md:justify-between max-md:gap-4 max-md:whitespace-normal max-md:py-1 max-md:pr-0 max-md:text-right")}`}>
                    {stack && <span aria-hidden="true" className="shrink-0 text-left text-ink-3 md:hidden">{columns[i]?.label}</span>}
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
            {shown.length === 0 && rows.length > 0 && (
              <tr><td colSpan={columns.length} className="py-6 text-center text-sm text-ink-3">{t("noMatch")}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
