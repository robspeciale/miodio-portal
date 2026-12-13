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
import { RoundedPie, wedge } from "@/components/charts/rounded-pie";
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

  it("rounded pie, with the shares in its label", () => {
    const html = renderToString(createElement(RoundedPie, {
      label: "Cost", slices: [{ label: "A", value: 3, display: "$3" }, { label: "B", value: 1, display: "$1" }, { label: "Zero", value: 0, display: "$0" }],
    }));
    expect(html).toContain("A 75%, B 25%");
    expect(html).not.toContain("Zero");
    expect(html).not.toMatch(/style="/);
  });

  it("rounded pie with nothing to draw renders nothing", () => {
    expect(renderToString(createElement(RoundedPie, { label: "x", slices: [{ label: "A", value: 0, display: "$0" }] }))).toBe("");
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

describe("pie slice shapes stay inside the chart", () => {
  // Every number pair in a path is a point; with the rounding stroke (13
  // units) added, it must stay inside the 240-unit box.
  const inside = (d: string, pad: number) => {
    const n = d.match(/-?\d+(\.\d+)?(e-?\d+)?/g)!.map(Number);
    // Skip the arc's radius and flag values: check only M, L and arc end points.
    const pts = d.split(/[MLAZ]/).filter(Boolean).map((part) => part.trim().split(/[ ,]+/).map(Number)).map((v) => v.slice(-2));
    expect(n.length).toBeGreaterThan(0);
    for (const [x, y] of pts) {
      expect(x).toBeGreaterThanOrEqual(-pad);
      expect(x).toBeLessThanOrEqual(240 + pad);
      expect(y).toBeGreaterThanOrEqual(-pad);
      expect(y).toBeLessThanOrEqual(240 + pad);
      // And within the circle (radius 112 around the centre) plus the stroke.
      expect(Math.hypot(x - 120, y - 120)).toBeLessThanOrEqual(112 + 0.5);
    }
  };
  for (const split of [[99, 1], [95, 5], [50, 50], [75, 25], [60, 30, 9, 1], [999, 1]]) {
    it(`split ${split.join("/")}`, () => {
      const total = split.reduce((a, b) => a + b, 0);
      let cursor = 0;
      for (const v of split) {
        const start = (cursor / total) * 2 * Math.PI;
        cursor += v;
        inside(wedge(start, (cursor / total) * 2 * Math.PI).d, 0);
      }
    });
  }
  it("thin slices are drawn without the rounding stroke", () => {
    expect(wedge(0, 0.02 * 2 * Math.PI).round).toBe(false);
    expect(wedge(0, 0.3 * 2 * Math.PI).round).toBe(true);
  });
});
