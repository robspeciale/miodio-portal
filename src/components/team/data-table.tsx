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
//   * text:  the words the search box looks in (defaults to the sort values).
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
  className?: string;
};

type Props = {
  columns: Column[];
  rows: Row[];
  // Read out for the table and the search box ("Clients").
  caption: string;
  // The order before anyone clicks: column index and direction.
  initialSort?: { col: number; dir: "asc" | "desc" };
  // The search box shows only when there are more rows than this.
  searchFrom?: number;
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

export function DataTable({ columns, rows, caption, initialSort, searchFrom = 5, testId }: Props) {
  const t = useTranslations("table");
  const [sort, setSort] = useState(initialSort ?? null);
  const [query, setQuery] = useState("");

  // The rows to draw: filtered by the box, then sorted.
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const kept = words.length === 0 ? rows : rows.filter((r) => {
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
  }, [rows, query, sort]);

  const toggle = (col: number) =>
    setSort((s) => (s && s.col === col ? { col, dir: s.dir === "asc" ? "desc" : "asc" } : { col, dir: "asc" }));

  return (
    <div data-testid={testId}>
      {rows.length > searchFrom && (
        <div className="mb-3 flex items-center gap-3">
          <label className="relative flex-1 max-w-xs">
            <span className="sr-only">{t("search", { what: caption })}</span>
            <svg aria-hidden="true" viewBox="0 0 20 20" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-3" fill="none" stroke="currentColor" strokeWidth="1.8">
              <circle cx="9" cy="9" r="5.5" /><path d="m13.5 13.5 3.5 3.5" strokeLinecap="round" />
            </svg>
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("placeholder")}
              className="w-full rounded-lg border border-hair bg-surface-2 py-1.5 pl-8 pr-3 text-sm focus:border-blue focus:outline-none" />
          </label>
          {/* Says how many rows are left; read out when it changes. */}
          <p className="text-xs text-ink-3" aria-live="polite">
            {query ? t("count", { shown: shown.length, total: rows.length }) : ""}
          </p>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="text-left font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
              {columns.map((c, i) => {
                const on = sort?.col === i;
                const right = c.align === "right";
                return (
                  <th key={i} scope="col" aria-sort={on ? (sort!.dir === "asc" ? "ascending" : "descending") : undefined}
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
          <tbody className="divide-y divide-hair">
            {shown.map((r) => (
              <tr key={r.key} className={r.className}>
                {r.cells.map((cell, i) => (
                  <td key={i} className={`${columns[i]?.cellClass ?? "py-3"} ${i < columns.length - 1 ? "pr-4" : ""} ${columns[i]?.align === "right" ? "text-right" : ""}`}>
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
