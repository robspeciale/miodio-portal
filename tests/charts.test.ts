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
import { RoundedPie } from "@/components/charts/rounded-pie";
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
