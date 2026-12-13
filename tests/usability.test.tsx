// The usability pieces added on top of the Panelo charts: the quick
// search's text pattern, the sortable table, the "Saved" pop-up and the
// date picker.
//
// As with the charts, the server HTML must have no style="..." attribute,
// because the portal's Content Security Policy blocks those.
import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import messages from "../messages/en.json";
import { likePattern } from "@/lib/search/pattern";
import { DataTable } from "@/components/team/data-table";
import { Toast } from "@/components/ui/toast";
import { DateField } from "@/components/ui/date-field";

// Renders a client component the way the app does: inside the
// translations provider, in English.
const render = (node: ReactNode) =>
  renderToString(<NextIntlClientProvider locale="en" messages={messages} timeZone="America/New_York">{node}</NextIntlClientProvider>);

describe("quick search pattern", () => {
  it("wraps the text for a contains search", () => {
    expect(likePattern("  bright ")).toBe("%bright%");
  });
  it("escapes LIKE wildcards and the escape character", () => {
    expect(likePattern("50%_off\\")).toBe("%50\\%\\_off\\\\%");
  });
  it("turns filter-breaking characters into spaces and caps the length", () => {
    expect(likePattern("a,b(c)")).toBe("%a b c %");
    expect(likePattern("x".repeat(200))).toHaveLength(82);
  });
});

describe("sortable table", () => {
  const rows = ["Cedar", "Ash", "Birch"].map((n, i) => ({ key: n, cells: [n, i], sort: [n, i] }));

  it("draws rows in the starting sort order with aria-sort", () => {
    const html = render(createElement(DataTable, {
      caption: "Trees", columns: [{ label: "Name" }, { label: "Count" }], rows, initialSort: { col: 0, dir: "asc" },
    }));
    expect(html.indexOf("Ash")).toBeLessThan(html.indexOf("Birch"));
    expect(html.indexOf("Birch")).toBeLessThan(html.indexOf("Cedar"));
    expect(html).toContain('aria-sort="ascending"');
    expect(html).not.toMatch(/style="/);
  });

  it("shows the search box only past the row threshold", () => {
    const cols = [{ label: "Name" }, { label: "Count" }];
    expect(render(createElement(DataTable, { caption: "Trees", columns: cols, rows }))).not.toContain('type="search"');
    expect(render(createElement(DataTable, { caption: "Trees", columns: cols, rows, searchFrom: 2 }))).toContain('type="search"');
  });
});

describe("saved pop-up", () => {
  it("is a status message with no inline style", () => {
    const html = render(createElement(Toast, null, "Client created."));
    expect(html).toContain('role="status"');
    expect(html).toContain("Client created.");
    expect(html).not.toMatch(/style="/);
  });
});

describe("date picker", () => {
  it("sends the same form value as the old date box", () => {
    const html = render(createElement(DateField, { name: "due_date", defaultValue: "2026-12-13" }));
    expect(html).toMatch(/name="due_date"[^>]*value="2026-12-13"/);
    expect(html).toContain("Dec 13, 2026");
    expect(html).not.toMatch(/style="/);
  });
  it("month mode shows the month name and keeps YYYY-MM", () => {
    const html = render(createElement(DateField, { name: "month", mode: "month", defaultValue: "2026-11", required: true }));
    expect(html).toMatch(/value="2026-11"/);
    expect(html).toContain("November 2026");
  });
  it("empty shows the prompt", () => {
    expect(render(createElement(DateField, { name: "on" }))).toContain("Pick a date");
  });
});
