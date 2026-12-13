// The chart pieces adapted from Panelo UI (src/components/charts) and the
// hours scale on the Results page.
//
// The main check: the HTML the server sends has no style="..." attribute.
// The portal's Content Security Policy blocks those, so a chart that relied
// on one would show up broken in production while looking fine in tests.
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TrendChart } from "@/components/charts/trend-chart";
import { DonutChart, segment } from "@/components/charts/donut-chart";
import { CssSize } from "@/components/charts/css-size";
import { hourTicks } from "@/lib/results/math";

const points = ["Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map((m, i) => ({
  value: [0, 3, 8, 12, 10, 4][i],
  label: m,
  title: `${m} 2026`,
  rows: [["Value", "$100"], ["Hours saved", "3"]] as [string, string][],
}));

describe("charts send no inline styles from the server", () => {
  it("trend chart", () => {
    const html = renderToString(createElement(TrendChart, {
      points, label: "Hours", ticks: [{ value: 5, label: "5 h" }, { value: 10, label: "10 h" }], lastIsPartial: true, partialLabel: "So far",
    }));
    expect(html).toContain('role="slider"');
    expect(html).not.toMatch(/style="/);
  });

  it("trend chart with no points draws nothing", () => {
    expect(renderToString(createElement(TrendChart, { points: [], label: "x", ticks: [] }))).toBe("");
  });

  it("donut, with the shares in its label", () => {
    const html = renderToString(createElement(DonutChart, {
      label: "Cost", total: "$4", totalLabel: "Total", slices: [{ label: "A", value: 3, display: "$3" }, { label: "B", value: 1, display: "$1" }, { label: "Zero", value: 0, display: "$0" }],
    }));
    expect(html).toContain("A 75%, B 25%");
    expect(html).not.toContain("Zero");
    expect(html).not.toMatch(/style="/);
  });

  it("donut with nothing to draw renders nothing", () => {
    expect(renderToString(createElement(DonutChart, { label: "x", total: "$0", totalLabel: "Total", slices: [{ label: "A", value: 0, display: "$0" }] }))).toBe("");
  });

  it("bar sizes are set in the browser, not in the HTML", () => {
    expect(renderToString(createElement(CssSize, { percent: 40, className: "h-2" }))).not.toMatch(/style="/);
  });
});

describe("hourTicks", () => {
  it("picks three or four round steps that cover the busiest month", () => {
    expect(hourTicks(0)).toEqual([1]);
    expect(hourTicks(0.4)).toEqual([1]);
    expect(hourTicks(7)).toEqual([2, 4, 6, 8]);
    expect(hourTicks(12)).toEqual([5, 10, 15]);
    expect(hourTicks(130)).toEqual([50, 100, 150]);
  });
});

describe("donut segments stay on the ring", () => {
  // Every point of every segment lies between the inner and outer radius.
  const onRing = (d: string) => {
    const pts = d.split(/[MLAZ]/).map((p) => p.trim()).filter(Boolean).map((p) => p.split(/[ ,]+/).map(Number).slice(-2));
    for (const [x, y] of pts) {
      const r = Math.hypot(x - 100, y - 100);
      expect(r).toBeGreaterThanOrEqual(70 - 0.01);
      expect(r).toBeLessThanOrEqual(96 + 0.01);
    }
  };
  for (const [start, end] of [[0, 0.01], [0, Math.PI / 2], [0.1, 6.2], [0, 2 * Math.PI]]) {
    it(`segment ${start.toFixed(2)} to ${end.toFixed(2)}`, () => onRing(segment(start, end)));
  }
});

describe("runningByDay", () => {
  it("fills empty days with zero and adds up to today", async () => {
    const { runningByDay } = await import("@/lib/charts/series");
    const out = runningByDay("2026-12-01", [{ day: "2026-12-02", amount: 5, calls: 1 }, { day: "2026-12-04", amount: 2, calls: 3 }],
      new Date("2026-12-04T15:00:00Z"));
    expect(out.map((d) => [d.day.slice(8), d.amount, d.running])).toEqual([["01", 0, 0], ["02", 5, 5], ["03", 0, 5], ["04", 2, 7]]);
  });

  it("a finished month runs to its last day; a future month has no days", async () => {
    const { runningByDay } = await import("@/lib/charts/series");
    expect(runningByDay("2026-11-01", [], new Date("2026-12-04T00:00:00Z"))).toHaveLength(30);
    expect(runningByDay("2027-01-01", [], new Date("2026-12-04T00:00:00Z"))).toEqual([]);
  });
});
