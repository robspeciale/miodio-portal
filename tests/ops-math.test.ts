// Unit tests for the ops dashboard's small sums (src/lib/ops/math.ts).
// The database's own sums are tested in tests/db/ops-dashboard.test.ts.
import { describe, expect, it } from "vitest";
import { barPercent, changePercent, countByKind, dayKey, groupByDay, netCents, openPipeline } from "@/lib/ops/math";

describe("ops dashboard math", () => {
  it("net collected takes refunds and lost disputes off, in whole cents", () => {
    expect(netCents(25000, 3000)).toBe(22000);
    expect(netCents(0, 0)).toBe(0);
    expect(netCents(1000, 1500)).toBe(-500); // more went back than came in
  });

  it("change in percent, rounded; nothing to compare with gives null", () => {
    expect(changePercent(22000, 38000)).toBe(-42);
    expect(changePercent(15000, 10000)).toBe(50);
    expect(changePercent(10000, 10000)).toBe(0);
    expect(changePercent(1, 3)).toBe(-67);
    expect(changePercent(5000, 0)).toBeNull();
    expect(changePercent(5000, -100)).toBeNull();
  });

  it("bar widths are a share of the largest value, with a visible sliver for small ones", () => {
    expect(barPercent(5, 10)).toBe(50);
    expect(barPercent(10, 10)).toBe(100);
    expect(barPercent(1, 1000)).toBe(2);
    expect(barPercent(0, 10)).toBe(0);
    expect(barPercent(3, 0)).toBe(0);
    expect(barPercent(20, 10)).toBe(100);
  });

  it("counts every kind of attention line, zero when absent", () => {
    expect(countByKind([])).toEqual({ overdue_approval: 0, failed_payment: 0, quote_waiting: 0 });
    expect(countByKind([{ kind: "overdue_approval" }, { kind: "quote_waiting" }, { kind: "overdue_approval" }]))
      .toEqual({ overdue_approval: 2, failed_payment: 0, quote_waiting: 1 });
  });

  it("the open pipeline leaves the won and lost columns out", () => {
    expect(openPipeline([
      { outcome: "open", deals: 1, valueCents: 150000 },
      { outcome: "open", deals: 2, valueCents: 0 },
      { outcome: "won", deals: 4, valueCents: 900000 },
      { outcome: "lost", deals: 1, valueCents: 5000 },
    ])).toEqual({ deals: 3, valueCents: 150000 });
    expect(openPipeline([])).toEqual({ deals: 0, valueCents: 0 });
  });

  it("groups sessions by their day in New York time, days in order", () => {
    // 03:30 UTC on the 18th is still the 17th in New York.
    expect(dayKey("2026-12-18T03:30:00Z", "America/New_York")).toBe("2026-12-17");
    const groups = groupByDay([
      { id: "c", startsAt: "2026-12-18T15:00:00Z" },
      { id: "a", startsAt: "2026-12-17T15:00:00Z" },
      { id: "b", startsAt: "2026-12-18T03:30:00Z" },
    ], "America/New_York");
    expect(groups.map((g) => [g.day, g.items.map((i) => i.id)])).toEqual([
      ["2026-12-17", ["a", "b"]],
      ["2026-12-18", ["c"]],
    ]);
  });
});
