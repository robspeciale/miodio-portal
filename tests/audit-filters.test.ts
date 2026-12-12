// Proves the audit screen's filters, paging, details view and CSV file
// (src/lib/audit/filters.ts) without a database.
import { describe, expect, it } from "vitest";
import {
  csvCell, csvLine, detailLines, encodeCursor, escapeLike, filtersToParams, ipSourceKey, nextDay, olderThan,
  parseCursor, parseFilters, startOfDayIn,
} from "../src/lib/audit/filters";

const ORG = "a0000000-0000-4000-8000-00000000000a";

describe("audit filters", () => {
  it("keeps good values and drops malformed ones", () => {
    expect(parseFilters({ org: ORG.toUpperCase(), person: " dana@x.test ", action: "View_As", from: "2026-12-01", to: "2026-12-07" }))
      .toEqual({ org: ORG, person: "dana@x.test", action: "view_as", from: "2026-12-01", to: "2026-12-07" });
    expect(parseFilters({ org: "x", person: "", action: "drop table;", from: "2026-13-45", to: "yesterday" }))
      .toEqual({ org: null, person: null, action: null, from: null, to: null });
    expect(parseFilters({ org: [ORG, "other"] }).org).toBe(ORG);
    expect(parseFilters({ person: "a".repeat(300) }).person).toHaveLength(200);
  });

  it("turns back into address parameters without empty ones", () => {
    expect(filtersToParams({ org: ORG, person: null, action: "vault", from: null, to: null })).toEqual({ org: ORG, action: "vault" });
  });

  it("makes LIKE wildcards match themselves", () => {
    expect(escapeLike("view_as")).toBe("view\\_as");
    expect(escapeLike("100%")).toBe("100\\%");
    expect(escapeLike("a\\b")).toBe("a\\\\b");
  });

  it("reads date ranges in New York time, including the whole last day", () => {
    expect(startOfDayIn("2026-12-01", "America/New_York")).toBe("2026-12-01T05:00:00.000Z"); // winter: UTC-5
    expect(startOfDayIn("2026-07-01", "America/New_York")).toBe("2026-07-01T04:00:00.000Z"); // summer: UTC-4
    expect(startOfDayIn("2026-12-01", "UTC")).toBe("2026-12-01T00:00:00.000Z");
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
  });
});

describe("audit paging", () => {
  it("round-trips a cursor in the database's time format", () => {
    const c = { at: "2026-12-08T15:04:05.123456+00:00", id: 48211 };
    expect(parseCursor(encodeCursor(c))).toEqual(c);
    expect(olderThan(c)).toBe('at.lt."2026-12-08T15:04:05.123456+00:00",and(at.eq."2026-12-08T15:04:05.123456+00:00",id.lt.48211)');
  });

  it("refuses anything else as a cursor", () => {
    for (const bad of [undefined, "", "48211", "2026-12-08|x", 'x"),id.gt.(0|1', "2026-12-08T15:04:05Z|1;drop"]) {
      expect(parseCursor(bad), String(bad)).toBeNull();
    }
  });
});

describe("audit entry details", () => {
  it("lists changed columns with before and after, keeping [redacted] as it is", () => {
    const details = {
      changed: ["status", "name"],
      old: { status: "lead", name: "[redacted]" },
      new: { status: "client", name: "[redacted]" },
    };
    expect(detailLines(details)).toEqual([
      { name: "status", before: "lead", after: "client" },
      { name: "name", before: "[redacted]", after: "[redacted]" },
    ]);
  });

  it("shows an insert's values as 'after' only, and server events as facts", () => {
    expect(detailLines({ changed: ["id"], old: null, new: { id: 7 } })).toEqual([{ name: "id", before: null, after: "7" }]);
    expect(detailLines({ reason: "Checking an invoice", rows: 3 })).toEqual([
      { name: "reason", before: null, after: "Checking an invoice" },
      { name: "rows", before: null, after: "3" },
    ]);
    expect(detailLines(null)).toEqual([]);
    expect(detailLines([1, 2])).toEqual([]);
  });

  it("names where an IP address came from", () => {
    expect(ipSourceKey("portal_signed")).toBe("portal_signed");
    expect(ipSourceKey("edge")).toBe("edge");
    expect(ipSourceKey("reported")).toBe("reported");
    expect(ipSourceKey(null)).toBe("unknown");
    expect(ipSourceKey("other")).toBe("unknown");
  });
});

describe("audit CSV", () => {
  it("quotes cells that need it", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell('say "hi", then go')).toBe('"say ""hi"", then go"');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
    expect(csvCell(null)).toBe("");
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
  });

  it("never lets a cell run as a spreadsheet formula", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe("\"'=HYPERLINK(\"\"http://x\"\")\"");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-2")).toBe("'-2");
    expect(csvCell("@sum")).toBe("'@sum");
  });

  it("ends each line with CRLF", () => {
    expect(csvLine(["a", "b,c", 3])).toBe('a,"b,c",3\r\n');
  });
});
