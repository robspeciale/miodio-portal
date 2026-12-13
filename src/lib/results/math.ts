// The small calculations behind the client's Results dashboard (/results),
// as plain functions with no database or network, so they can be tested
// alone (tests/results.test.ts).
//
// The money and hours rules themselves (minutes saved, hours, dollar value at
// the company's hourly rate) live in src/lib/reports/math.ts and are reused
// here unchanged, so the dashboard and the monthly email always agree.
import { localDate, monthKey, previousMonth, type Month } from "../reports/math";

// How many months the trend bars cover (this month included).
export const TREND_MONTHS = 6;

// How many past emailed reports the dashboard lists.
export const PAST_REPORTS = 12;

// The month that is running now, in the company's time zone.
export function currentMonthAt(at: Date, timeZone: string): Month {
  const d = localDate(at, timeZone);
  return { year: d.year, month: d.month };
}

// -1 when a is before b, 0 when the same month, 1 when after.
export function compareMonths(a: Month, b: Month): number {
  const x = a.year * 12 + a.month;
  const y = b.year * 12 + b.month;
  return x === y ? 0 : x < y ? -1 : 1;
}

// The month the person picked, kept sensible: a month in the future has no
// runs yet, so it becomes the current month. Nothing picked: last month
// (the month the latest report covers).
export function chosenMonth(picked: Month | null, current: Month): Month {
  if (!picked) return previousMonth(current);
  return compareMonths(picked, current) > 0 ? current : picked;
}

// The last n months ending with `end`, oldest first (for the trend bars).
export function lastMonths(end: Month, n: number): Month[] {
  const out: Month[] = [];
  let m = end;
  for (let i = 0; i < n; i++) {
    out.unshift(m);
    m = previousMonth(m);
  }
  return out;
}

// "2026-11": how a month goes in the page address and the month picker.
export const monthParam = (m: Month) => monthKey(m).slice(0, 7);

// One bar of the trend.
export type TrendPoint = { month: string; tasksDone: number; minutesHundredths: number; valueCents: number };
export type TrendBar = TrendPoint & { heightPercent: number };

// Turns the months into bar heights, as a percentage of the tallest month.
// Bars follow HOURS saved, not dollars: hours do not change when the
// hourly rate changes, so the shape of the trend is the work itself.
// A month with any time saved gets at least a sliver (4%), so it never
// looks the same as a month with none.
export function trendBars(points: TrendPoint[]): TrendBar[] {
  const max = Math.max(0, ...points.map((p) => p.minutesHundredths));
  return points.map((p) => {
    if (max === 0 || p.minutesHundredths <= 0) return { ...p, heightPercent: 0 };
    return { ...p, heightPercent: Math.max(4, Math.round((p.minutesHundredths / max) * 100)) };
  });
}

// Gridlines for the hours scale: three or four round steps (1, 2, 5, 10,
// 20, 50 ... hours) that cover the busiest month.
export function hourTicks(maxHours: number): number[] {
  if (maxHours <= 0) return [1];
  const steps = [1, 2, 5];
  let step = 1;
  for (let mag = 1; ; mag *= 10) {
    const found = steps.map((x) => x * mag).find((x) => maxHours / x <= 4);
    if (found) { step = found; break; }
  }
  const out: number[] = [];
  for (let v = step; v < maxHours + step; v += step) out.push(v);
  return out;
}
