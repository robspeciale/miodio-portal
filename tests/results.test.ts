// The client Results dashboard (src/lib/results): the month helpers, the
// trend bars, and getResults() with a pretend database, checking that the
// dashboard's numbers follow the same rules as the monthly value report
// (src/lib/reports/math.ts). No network, no real database.
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// A pretend Supabase client: value_report_totals answers from a list of
// runs, filtered by the time window asked for; value_reports answers from a
// list of saved reports. Every call is recorded.
type Run = { automation_id: string; name: string; finished_at: string; tasks_done: number; minutes_saved: number };
const db = vi.hoisted(() => ({
  runs: [] as Run[],
  reports: [] as Record<string, unknown>[],
  rpcCalls: [] as { from: string; to: string }[],
  reportFilters: [] as string[],
}));
vi.mock("@/lib/auth/session", () => ({
  getAuth: async () => ({
    supabase: {
      rpc: async (_name: string, args: { p_org: string; p_from: string; p_to: string }) => {
        db.rpcCalls.push({ from: args.p_from, to: args.p_to });
        const inWindow = db.runs.filter((r) => r.finished_at >= args.p_from && r.finished_at < args.p_to);
        const by = new Map<string, { automation_id: string; name: string; runs: number; tasks_done: number; minutes_saved: number }>();
        for (const r of inWindow) {
          const row = by.get(r.automation_id) ?? { automation_id: r.automation_id, name: r.name, runs: 0, tasks_done: 0, minutes_saved: 0 };
          row.runs++;
          row.tasks_done += r.tasks_done;
          row.minutes_saved += r.minutes_saved;
          by.set(r.automation_id, row);
        }
        // The database sends bigint and numeric as strings.
        return { data: [...by.values()].map((r) => ({ ...r, runs: String(r.runs), minutes_saved: r.minutes_saved.toFixed(2) })), error: null };
      },
      from: () => {
        const chain = {
          select: () => chain,
          eq: (col: string, v: string) => { db.reportFilters.push(`${col}=${v}`); return chain; },
          not: (col: string, op: string, v: unknown) => { db.reportFilters.push(`${col} not ${op} ${v}`); return chain; },
          order: () => chain,
          limit: async () => ({ data: db.reports, error: null }),
        };
        return chain;
      },
    },
  }),
}));

const math = await import("../src/lib/results/math");
const { getResults } = await import("../src/lib/results/queries");
const { monthStart } = await import("../src/lib/reports/math");

const NY = "America/New_York";

describe("months", () => {
  it("knows the current month in the company's time zone", () => {
    // 03:00 UTC on Dec 1 is still Nov 30 in New York.
    expect(math.currentMonthAt(new Date("2026-12-01T03:00:00Z"), NY)).toEqual({ year: 2026, month: 11 });
    expect(math.currentMonthAt(new Date("2026-12-01T06:00:00Z"), NY)).toEqual({ year: 2026, month: 12 });
  });

  it("defaults to last month and never shows a future month", () => {
    const now = { year: 2026, month: 1 };
    expect(math.chosenMonth(null, now)).toEqual({ year: 2025, month: 12 });
    expect(math.chosenMonth({ year: 2026, month: 3 }, now)).toEqual(now);
    expect(math.chosenMonth({ year: 2027, month: 1 }, now)).toEqual(now);
    expect(math.chosenMonth({ year: 2025, month: 6 }, now)).toEqual({ year: 2025, month: 6 });
    expect(math.chosenMonth(now, now)).toEqual(now);
  });

  it("compares months across years", () => {
    expect(math.compareMonths({ year: 2025, month: 12 }, { year: 2026, month: 1 })).toBe(-1);
    expect(math.compareMonths({ year: 2026, month: 1 }, { year: 2026, month: 1 })).toBe(0);
    expect(math.compareMonths({ year: 2026, month: 2 }, { year: 2025, month: 12 })).toBe(1);
  });

  it("lists the last months oldest first, across a new year", () => {
    expect(math.lastMonths({ year: 2026, month: 2 }, 4).map(math.monthParam)).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(math.lastMonths({ year: 2026, month: 2 }, math.TREND_MONTHS)).toHaveLength(6);
  });
});

describe("trend bars", () => {
  const point = (month: string, minutesHundredths: number) => ({ month, tasksDone: 0, minutesHundredths, valueCents: 0 });

  it("scales to the busiest month by hours, with a sliver for small months", () => {
    const bars = math.trendBars([point("a", 60000), point("b", 30000), point("c", 0), point("d", 10)]);
    expect(bars.map((b) => b.heightPercent)).toEqual([100, 50, 0, 4]);
  });

  it("draws no bars when nothing was saved", () => {
    expect(math.trendBars([point("a", 0), point("b", 0)]).map((b) => b.heightPercent)).toEqual([0, 0]);
    expect(math.trendBars([])).toEqual([]);
  });
});

describe("getResults", () => {
  const org = { id: "org-1", name: "Acme", hourlyRateCents: 7500, timeZone: null };
  // A run in the middle of a month (New York time).
  const at = (y: number, m: number, d = 15) => new Date(Date.UTC(y, m - 1, d, 17)).toISOString();

  it("adds up this month, the picked month and the trend at the current rate", async () => {
    db.runs = [
      // December 2026 so far: 30 tasks x 2 minutes = 60 minutes = 1 hour = $75.
      { automation_id: "a1", name: "Invoices", finished_at: at(2026, 12, 5), tasks_done: 30, minutes_saved: 60 },
      // November: 2 automations, 3 hours in all = $225.
      { automation_id: "a1", name: "Invoices", finished_at: at(2026, 11), tasks_done: 60, minutes_saved: 120 },
      { automation_id: "a2", name: "Inbox", finished_at: at(2026, 11), tasks_done: 12, minutes_saved: 60 },
      // October: 30 minutes = $37.50.
      { automation_id: "a2", name: "Inbox", finished_at: at(2026, 10), tasks_done: 6, minutes_saved: 30 },
      // A run at 23:30 New York time on Nov 30 counts in November, not December.
      { automation_id: "a2", name: "Inbox", finished_at: "2026-12-01T04:30:00Z", tasks_done: 1, minutes_saved: 0 },
      // Too old for the trend (June).
      { automation_id: "a1", name: "Invoices", finished_at: at(2026, 6), tasks_done: 1, minutes_saved: 600 },
    ];
    db.reports = [{ month: "2026-11-01", tasks_done: "72", minutes_saved: "180.00", value_cents: "22500", hourly_rate_cents: 7500, sent_at: "2026-12-01T14:00:00Z" }];
    db.rpcCalls = [];
    db.reportFilters = [];

    const now = new Date("2026-12-13T15:00:00Z");
    const data = await getResults(org, { year: 2026, month: 11 }, now);

    expect(data.current.month).toBe("2026-12-01");
    expect(data.current).toMatchObject({ runs: 1, tasks_done: 30, minutes_saved: 60, value_cents: 7500 });
    expect(data.chosen.month).toBe("2026-11-01");
    expect(data.chosen).toMatchObject({ runs: 3, tasks_done: 73, minutes_saved: 180, value_cents: 22500, prev_value_cents: 3750 });
    expect(data.chosen.by_automation.map((a) => [a.name, a.value_cents])).toEqual([["Invoices", 15000], ["Inbox", 7500]]);

    // Six months, July to December, oldest first.
    expect(data.trend.map((b) => b.month)).toEqual(["2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01"]);
    expect(data.trend.map((b) => b.valueCents)).toEqual([0, 0, 0, 3750, 22500, 7500]);
    expect(data.trend.map((b) => b.heightPercent)).toEqual([0, 0, 0, 17, 100, 33]);

    // Each month's window is asked for once, even though several parts need it.
    const windows = db.rpcCalls.map((c) => `${c.from}/${c.to}`);
    expect(new Set(windows).size).toBe(windows.length);
    expect(windows).toContain(`${monthStart({ year: 2026, month: 12 }, NY).toISOString()}/${monthStart({ year: 2027, month: 1 }, NY).toISOString()}`);

    // Past reports: only this company's, only those really sent; numbers as numbers.
    expect(db.reportFilters).toEqual(["org_id=org-1", "sent_at not is null"]);
    expect(data.past).toEqual([{ month: "2026-11-01", tasks_done: 72, minutes_saved: 180, value_cents: 22500, hourly_rate_cents: 7500, sent_at: "2026-12-01T14:00:00Z" }]);
  });

  it("uses the current month once when it is the month picked", async () => {
    db.runs = [];
    db.reports = [];
    const data = await getResults({ ...org, hourlyRateCents: 0 }, { year: 2026, month: 12 }, new Date("2026-12-13T15:00:00Z"));
    expect(data.chosen).toBe(data.current);
    expect(data.current.runs).toBe(0);
    expect(data.trend.every((b) => b.heightPercent === 0)).toBe(true);
  });
});
