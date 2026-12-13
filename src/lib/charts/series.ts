// Turns per-day sums into the points of a "month so far" line: one point
// per day from the 1st to today (or to the month's last day for a month
// already over), each with that day's amount and the running total.
// Days with nothing get zero. Days are "YYYY-MM-DD" (UTC).
export type DayAmount = { day: string; amount: number; calls: number };
export type RunningDay = DayAmount & { running: number };

export function runningByDay(month: string, rows: DayAmount[], now = new Date()): RunningDay[] {
  const start = new Date(`${month}T00:00:00Z`);
  const daysInMonth = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  const sameMonth = now.getUTCFullYear() === start.getUTCFullYear() && now.getUTCMonth() === start.getUTCMonth();
  // A month in the future has no days yet.
  if (!sameMonth && now < start) return [];
  const last = sameMonth ? now.getUTCDate() : daysInMonth;
  const byDay = new Map(rows.map((r) => [r.day, r]));
  let running = 0;
  const out: RunningDay[] = [];
  for (let d = 1; d <= last; d++) {
    const day = `${month.slice(0, 8)}${String(d).padStart(2, "0")}`;
    const row = byDay.get(day);
    running += row?.amount ?? 0;
    out.push({ day, amount: row?.amount ?? 0, calls: row?.calls ?? 0, running });
  }
  return out;
}
