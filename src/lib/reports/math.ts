// The arithmetic of the monthly value report, as plain functions with no
// database or network, so it can be tested alone (tests/value-report.test.ts).
//
// The rules (Build spec, flow 7):
//   * each run already stores minutes_saved = tasks done x the automation's
//     agreed minutes per task (migration 20261208000800);
//   * hours saved = minutes saved / 60;
//   * dollar value = hours saved x the company's hourly rate (default $75).
// Money is whole US cents. Minutes are kept as whole hundredths of a minute
// (the database stores 2 decimals), so no step adds up floating-point dust.

// The zone a month is counted in until companies have their own time zone.
export const DEFAULT_TIME_ZONE = "America/New_York";
// The default hourly rate, in cents: $75, the same as the site's cost calculator.
export const DEFAULT_HOURLY_RATE_CENTS = 7500;
// The job runs once a day. A report is due on the 1st; if that day's run
// failed, the next two days catch up. After that, only the team sends it.
export const SEND_WINDOW_DAYS = 3;

// ---------------------------------------------------------------------------
// Months and time zones
// ---------------------------------------------------------------------------

export type Month = { year: number; month: number }; // month: 1 to 12

// The calendar day, in a time zone, at one instant.
export function localDate(at: Date, timeZone: string): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "numeric", day: "numeric",
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

// How far the zone's wall clock is ahead of UTC at one instant, in ms
// (negative west of Greenwich: New York is -5 or -4 hours).
function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return wall - Math.floor(instant / 1000) * 1000;
}

// The instant the month starts in the zone: midnight on the 1st, local time.
// Two passes, because the offset at the guess can differ from the offset at
// the answer when a daylight-saving change falls in between.
export function monthStart({ year, month }: Month, timeZone: string): Date {
  const wall = Date.UTC(year, month - 1, 1);
  let t = wall - zoneOffsetMs(wall, timeZone);
  t = wall - zoneOffsetMs(t, timeZone);
  return new Date(t);
}

export const nextMonth = ({ year, month }: Month): Month =>
  month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
export const previousMonth = ({ year, month }: Month): Month =>
  month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };

// The month's runs are those that finished in [from, to).
export function monthRange(m: Month, timeZone: string): { from: Date; to: Date } {
  return { from: monthStart(m, timeZone), to: monthStart(nextMonth(m), timeZone) };
}

// The month a report sent at this instant covers: the one before "now", in the zone.
export function reportMonthAt(at: Date, timeZone: string): Month {
  const d = localDate(at, timeZone);
  return previousMonth({ year: d.year, month: d.month });
}

// Is the report for last month due today? (The 1st to the 3rd, local time.)
export function isSendDay(at: Date, timeZone: string): boolean {
  return localDate(at, timeZone).day <= SEND_WINDOW_DAYS;
}

// "2026-11-01": how the database stores a report's month.
export const monthKey = ({ year, month }: Month) => `${year}-${String(month).padStart(2, "0")}-01`;

// Reads "2026-11" or "2026-11-01" back; null for anything else.
export function parseMonth(value: string | null | undefined): Month | null {
  const m = /^(\d{4})-(\d{2})(?:-01)?$/.exec(value ?? "");
  if (!m) return null;
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? { year: Number(m[1]), month } : null;
}

// ---------------------------------------------------------------------------
// Minutes, hours and money
// ---------------------------------------------------------------------------

// A minutes value from the database (a number or a numeric string with up to
// 2 decimals) as whole hundredths of a minute.
export function toHundredths(minutes: number | string): number {
  const n = Number(minutes);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100);
}

// Dollar value, in cents, of some minutes at an hourly rate, rounded to the
// nearest cent (half a cent rounds up). Uses BigInt so even very large
// months cannot lose precision:
//   cents = hundredths / 100 / 60 x rate  =  hundredths x rate / 6000
export function valueCents(minutesHundredths: number, hourlyRateCents: number): number {
  const top = BigInt(Math.round(minutesHundredths)) * BigInt(Math.round(hourlyRateCents));
  return Number((top * BigInt(2) + BigInt(6000)) / BigInt(12000));
}

// Hours saved, rounded to one decimal, for display ("12.5 hours").
export const hoursFrom = (minutesHundredths: number) => Math.round(minutesHundredths / 600) / 10;

// ---------------------------------------------------------------------------
// One month's numbers
// ---------------------------------------------------------------------------

// One row of public.value_report_totals().
export type TotalsRow = {
  automation_id: string; name: string; runs: number | string; tasks_done: number | string; minutes_saved: number | string;
};

export type AutomationLine = {
  automation_id: string; name: string; runs: number; tasks_done: number; minutes_saved: number; value_cents: number;
};

export type MonthNumbers = {
  runs: number;
  tasksDone: number;
  minutesHundredths: number;
  valueCents: number;
  byAutomation: AutomationLine[];
};

// Adds up one month. Each automation is valued on its own; the month's value
// is the sum of those, so the email's table always adds up to its total.
export function monthNumbers(rows: TotalsRow[], hourlyRateCents: number): MonthNumbers {
  const byAutomation = rows.map((r) => {
    const hundredths = toHundredths(r.minutes_saved);
    return {
      automation_id: r.automation_id,
      name: r.name,
      runs: Number(r.runs),
      tasks_done: Number(r.tasks_done),
      minutes_saved: hundredths / 100,
      value_cents: valueCents(hundredths, hourlyRateCents),
    };
  });
  return {
    runs: byAutomation.reduce((s, a) => s + a.runs, 0),
    tasksDone: byAutomation.reduce((s, a) => s + a.tasks_done, 0),
    minutesHundredths: rows.reduce((s, r) => s + toHundredths(r.minutes_saved), 0),
    valueCents: byAutomation.reduce((s, a) => s + a.value_cents, 0),
    byAutomation,
  };
}

// Change against the month before, in whole percent; null when the month
// before had nothing to compare with.
export function changePercent(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

// The row saved in public.value_reports (without id and send columns).
export type ReportRow = {
  org_id: string;
  month: string;
  time_zone: string;
  hourly_rate_cents: number;
  runs: number;
  tasks_done: number;
  minutes_saved: number;
  value_cents: number;
  prev_runs: number;
  prev_tasks_done: number;
  prev_minutes_saved: number;
  prev_value_cents: number;
  by_automation: AutomationLine[];
  computed_at: string;
};

// Builds the saved row from this month's and last month's totals. Both
// months are valued at the CURRENT rate, so the comparison shows the work
// done, not a rate change.
export function buildReportRow(input: {
  orgId: string; month: Month; timeZone: string; hourlyRateCents: number;
  current: TotalsRow[]; previous: TotalsRow[]; now: Date;
}): ReportRow {
  const cur = monthNumbers(input.current, input.hourlyRateCents);
  const prev = monthNumbers(input.previous, input.hourlyRateCents);
  return {
    org_id: input.orgId,
    month: monthKey(input.month),
    time_zone: input.timeZone,
    hourly_rate_cents: input.hourlyRateCents,
    runs: cur.runs,
    tasks_done: cur.tasksDone,
    minutes_saved: cur.minutesHundredths / 100,
    value_cents: cur.valueCents,
    prev_runs: prev.runs,
    prev_tasks_done: prev.tasksDone,
    prev_minutes_saved: prev.minutesHundredths / 100,
    prev_value_cents: prev.valueCents,
    by_automation: cur.byAutomation,
    computed_at: input.now.toISOString(),
  };
}

// The hourly rate as typed on a settings form ("75", "82.50", "$1,200") in
// cents; null when it is not a sensible amount (0 to $10,000, at most 2
// decimals), the same limits as the database.
export function parseRateDollars(input: string): number | null {
  const clean = input.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, frac = ""] = clean.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return cents <= 1_000_000 ? cents : null;
}
