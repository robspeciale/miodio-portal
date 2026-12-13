// Small sums for the ops dashboard (/team/dashboard) with no database, so
// they can be tested alone (tests/ops-math.test.ts). The heavy adding-up
// happens in the database (migration 20261213101000_ops_dashboard.sql);
// these only turn its totals into what the screen shows.
// Money is always whole cents (USD).

// Money kept after refunds and lost disputes ("net collected").
export function netCents(collectedCents: number, returnedCents: number): number {
  return collectedCents - returnedCents;
}

// Change from `previous` to `current` in whole percent (+25, -40).
// Null when there is nothing to compare with (previous is 0 or less),
// because "+infinity %" means nothing to a reader.
export function changePercent(current: number, previous: number): number | null {
  if (!(previous > 0)) return null;
  return Math.round(((current - previous) / previous) * 100);
}

// Width of a plain CSS bar, in percent of the largest value shown.
// A value above zero always gets at least a sliver (2%) so it is visible;
// zero stays empty.
export function barPercent(value: number, max: number): number {
  if (!(max > 0) || !(value > 0)) return 0;
  return Math.min(100, Math.max(2, Math.round((value / max) * 100)));
}

// The three kinds of "needs attention" line, as the database names them.
export type AttentionKind = "overdue_approval" | "failed_payment" | "quote_waiting";

// How many lines of each kind there are (every kind present, 0 if none).
export function countByKind(items: { kind: AttentionKind }[]): Record<AttentionKind, number> {
  const counts: Record<AttentionKind, number> = { overdue_approval: 0, failed_payment: 0, quote_waiting: 0 };
  for (const item of items) counts[item.kind] += 1;
  return counts;
}

// The open part of the pipeline: deals still being worked and their
// priced value (won and lost columns left out).
export function openPipeline(stages: { outcome: "open" | "won" | "lost"; deals: number; valueCents: number }[]) {
  return stages
    .filter((s) => s.outcome === "open")
    .reduce((sum, s) => ({ deals: sum.deals + s.deals, valueCents: sum.valueCents + s.valueCents }), { deals: 0, valueCents: 0 });
}

// The calendar day of a moment in a time zone, as "2026-12-17"
// (used to group this week's sessions by day).
export function dayKey(iso: string, timeZone: string): string {
  // en-CA writes dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

// Groups items that have a start time by their day in the time zone, days in
// order and items in the order given.
export function groupByDay<T extends { startsAt: string }>(items: T[], timeZone: string): { day: string; items: T[] }[] {
  const days = new Map<string, T[]>();
  for (const item of items) {
    const key = dayKey(item.startsAt, timeZone);
    days.set(key, [...(days.get(key) ?? []), item]);
  }
  return [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, list]) => ({ day, items: list }));
}
