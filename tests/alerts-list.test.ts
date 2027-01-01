// The rules of the notification lists (src/lib/alerts/list.ts): filters in
// the address, the "load more" bookmark, changes, and the day headings.
import { describe, expect, it } from "vitest";
import {
  NO_FILTERS, addNew, afterCursor, applyChange, cursorAfter, groupAlerts, putBack, putOnTop, rangeStart, readCursor,
  readFilters, writeFilters, type AlertRow,
} from "@/lib/alerts/list";

const NY = "America/New_York";
const id = (n: number) => `f0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number, over: Partial<AlertRow> = {}): AlertRow => ({
  id: id(n), kind: "messages", title: `Note ${n}`, body: null, link: null, readAt: null, archivedAt: null,
  createdAt: `2026-12-31T1${n}:00:00.123456+00:00`, ...over,
});
const ids = (rows: AlertRow[]) => rows.map((r) => Number(r.id.slice(-2)));
const NOW = "2026-12-31T21:00:00.000Z";

describe("filters in the address", () => {
  it("survive a round trip, and only what is set is written", () => {
    const f = { status: "archived", kind: "billing", range: "30", sort: "oldest", q: "late fee" } as const;
    expect(readFilters(Object.fromEntries(writeFilters(f)))).toEqual(f);
    expect(writeFilters(NO_FILTERS).toString()).toBe("");
  });
  it("fall back to no filter for anything unknown", () => {
    expect(readFilters({ status: "gone", type: "x", range: "5", sort: ["a", "b"], q: ["a"] })).toEqual(NO_FILTERS);
    expect(readFilters({ q: `  ${"x".repeat(200)}` }).q).toHaveLength(80);
  });
});

describe("the bookmark", () => {
  it("keeps the exact time and whether it was unread", () => {
    expect(readCursor(cursorAfter(row(2)))).toEqual({ unread: true, at: "2026-12-31T12:00:00.123456+00:00", id: id(2) });
    expect(readCursor(cursorAfter(row(2, { readAt: NOW })))?.unread).toBe(false);
  });
  it("refuses anything that is not one of ours", () => {
    for (const bad of [null, "", "u|2026|x", `u|2026-12-31T12:00:00+00:00|${id(1)}|x`, `x|2026-12-31T12:00:00+00:00|${id(1)}`,
      `u|2026-12-31T12:00:00+00:00",id.gt.0|${id(1)}`]) expect(readCursor(bad)).toBeNull();
  });
  it("asks for the rest of the unread ones and then all read ones", () => {
    const text = afterCursor(readCursor(cursorAfter(row(2)))!, "unread");
    expect(text).toContain("and(unread.is.true,created_at.lt.");
    expect(text.endsWith(",unread.is.false")).toBe(true);
    expect(afterCursor(readCursor(cursorAfter(row(2)))!, "oldest")).toContain("created_at.gt.");
  });
});

describe("dates", () => {
  it("today starts at midnight in the portal's time zone", () => {
    expect(rangeStart("today", new Date("2027-01-01T03:30:15.500Z"), NY)?.toISOString()).toBe("2026-12-31T05:00:00.000Z");
    // The days the clocks change (23 and 25 hours long).
    expect(rangeStart("today", new Date("2027-03-14T20:00:00Z"), NY)?.toISOString()).toBe("2027-03-14T05:00:00.000Z");
    expect(rangeStart("today", new Date("2026-11-01T20:00:00Z"), NY)?.toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(rangeStart("7", new Date(NOW), NY)?.toISOString()).toBe("2026-12-24T21:00:00.000Z");
    expect(rangeStart("any", new Date(NOW), NY)).toBeNull();
  });
  it("puts each one under the right heading", () => {
    const rows = [
      row(1, { createdAt: "2027-01-01T04:59:00+00:00" }), // 11:59 PM on Dec 31 in New York
      row(2, { createdAt: "2026-12-31T04:59:00+00:00", readAt: NOW }), // Dec 30
      row(3, { createdAt: "2026-12-29T12:00:00+00:00" }),
    ];
    const keys = (sort: "newest" | "oldest" | "unread") =>
      groupAlerts(rows, sort, new Date("2027-01-01T04:59:30Z"), NY).map((g) => [g.key, ids(g.items)]);
    expect(keys("newest")).toEqual([["today", [1]], ["yesterday", [2]], ["earlier", [3]]]);
    expect(keys("oldest").map(([k]) => k)).toEqual(["earlier", "yesterday", "today"]);
    expect(keys("unread")).toEqual([["unread", [1, 3]], ["read", [2]]]);
  });
});

describe("changes", () => {
  const list = [row(1), row(2, { readAt: "2026-12-30T00:00:00Z" }), row(3)];
  it("stay in place in the main list and leave the list they no longer fit", () => {
    const read = applyChange(list, { action: "read", ids: [id(1), id(2)] }, "all", NOW);
    expect(read.map((r) => r.readAt)).toEqual([NOW, "2026-12-30T00:00:00Z", null]);
    expect(ids(applyChange([row(1), row(3)], { action: "read", ids: [id(1)] }, "unread", NOW))).toEqual([3]);
    expect(ids(applyChange(list, { action: "archive", ids: [id(3)] }, "all", NOW))).toEqual([1, 2]);
    expect(applyChange(list, { action: "read", ids: null }, "unread", NOW)).toEqual([]);
  });
  it("mark all as read leaves archived ones alone", () => {
    const archived = [row(1, { archivedAt: NOW })];
    expect(applyChange(archived, { action: "read", ids: null }, "archived", NOW)).toEqual(archived);
  });
  it("never lists one twice, and undo puts them back in order", () => {
    expect(ids(addNew([row(3), row(2)], [row(2), row(1)]))).toEqual([3, 2, 1]);
    expect(ids(putBack([row(4), row(1)], [row(2), row(3)], "newest"))).toEqual([4, 3, 2, 1]);
    expect(ids(putBack([row(1), row(4)], [row(2)], "oldest"))).toEqual([1, 2, 4]);
    expect(ids(putBack([row(1)], [row(4, { readAt: NOW }), row(3)], "unread"))).toEqual([3, 1, 4]);
  });

  it("puts new ones on top of the open list, and starts it again when some may be missing", () => {
    const open = { items: [row(3), row(2)], next: "older" };
    const few = putOnTop(open, { items: [row(4), row(3)], next: "after-3" });
    expect([ids(few.items), few.next]).toEqual([[4, 3, 2], "older"]);
    // Nothing in common: there can be more between 6 and 3.
    const many = putOnTop({ ...open, next: null }, { items: [row(7), row(6)], next: "after-6" });
    expect([ids(many.items), many.next]).toEqual([[7, 6], "after-6"]);
  });
});
