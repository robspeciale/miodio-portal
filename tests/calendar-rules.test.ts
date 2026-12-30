// The booking calendar's rules: open hours, breaks, notice, holidays, and
// the days the clocks change.
import { describe, expect, it } from "vitest";
import { cellsOf, inTeamZone, isClosed, isHoliday, momentOf, mondayOf, openSlots, readRules, spansOf, type Busy } from "@/lib/calendar/rules";

const at = (iso: string) => Date.parse(iso);
const iso = (list: number[]) => list.map((t) => new Date(t).toISOString().slice(0, 16));
const FREE: Busy = { events: [], calls: [] };
const NOW = at("2027-01-04T12:00:00Z"); // a Monday, 7 AM in New York
const tuesday = readRules({ hours: { 2: [[600, 720]] }, minutes: 20, gap: 10, noticeHours: 24, daysAhead: 5 }); // Tue 10-12

describe("New York time", () => {
  it("knows winter and summer time, both ways", () => {
    expect(momentOf("2027-01-05", 600)).toBe(at("2027-01-05T15:00:00Z"));
    expect(momentOf("2027-07-06", 600)).toBe(at("2027-07-06T14:00:00Z"));
    // March 14, 2027: the clocks go forward at 2 AM. 10 AM is summer time already.
    expect(momentOf("2027-03-14", 600)).toBe(at("2027-03-14T14:00:00Z"));
    expect(momentOf("2027-11-07", 600)).toBe(at("2027-11-07T15:00:00Z"));
    expect(inTeamZone(at("2027-01-05T03:30:00Z"))).toEqual({ day: "2027-01-04", minute: 1350 });
    expect(momentOf("2027-01-05", 0)).toBe(at("2027-01-05T05:00:00Z"));
  });
  it("weeks start on Monday, also from a Sunday", () => {
    expect(mondayOf("2027-01-10")).toBe("2027-01-04");
    expect(mondayOf("2027-01-04")).toBe("2027-01-04");
  });
});

describe("open times", () => {
  it("start every half hour while the whole call still fits", () => {
    expect(iso(openSlots(tuesday, FREE, NOW))).toEqual(["2027-01-05T15:00", "2027-01-05T15:30", "2027-01-05T16:00", "2027-01-05T16:30"]);
    expect(iso(openSlots({ ...tuesday, minutes: 45 }, FREE, NOW))).toEqual(["2027-01-05T15:00", "2027-01-05T15:30", "2027-01-05T16:00"]);
  });
  it("an event blocks only its own time; a call also keeps the break around it", () => {
    const span: [number, number] = [at("2027-01-05T15:30:00Z"), at("2027-01-05T15:55:00Z")];
    expect(iso(openSlots(tuesday, { events: [span], calls: [] }, NOW))).toEqual(["2027-01-05T15:00", "2027-01-05T16:00", "2027-01-05T16:30"]);
    expect(iso(openSlots(tuesday, { events: [], calls: [span] }, NOW))).toEqual(["2027-01-05T15:00", "2027-01-05T16:30"]);
  });
  it("never inside the shortest notice, on a holiday, or beyond the days ahead", () => {
    expect(openSlots({ ...tuesday, noticeHours: 48 }, FREE, NOW)).toEqual([]);
    const fridays = { ...tuesday, hours: { 5: [[600, 630]] as [number, number][] } };
    expect(iso(openSlots(fridays, FREE, at("2026-12-23T12:00:00Z")))).toEqual([]); // Christmas is that Friday
    expect(iso(openSlots({ ...fridays, daysAhead: 16 }, FREE, at("2026-12-23T12:00:00Z")))).toEqual(["2027-01-08T15:00"]); // and so is New Year's Day
  });

  it("knows every US national holiday, and the workday taken for one on a weekend", () => {
    const closed = (year: number) => Array.from({ length: 366 }, (_, n) => new Date(Date.UTC(year, 0, 1 + n)).toISOString().slice(0, 10))
      .filter((day) => day.startsWith(String(year)) && isHoliday(day)).map((day) => day.slice(5));
    // As published by the US Office of Personnel Management. 2027: Juneteenth is a Saturday (so also
    // Friday June 18), July 4 a Sunday (also Monday the 5th), Christmas a Saturday (also Friday the 24th),
    // and New Year's Day 2028 a Saturday (so Friday December 31).
    expect(closed(2027)).toEqual(["01-01", "01-18", "02-15", "05-31", "06-18", "06-19", "07-04", "07-05", "09-06", "10-11", "11-11", "11-25", "12-24", "12-25", "12-31"]);
    expect(closed(2026)).toEqual(["01-01", "01-19", "02-16", "05-25", "06-19", "07-03", "07-04", "09-07", "10-12", "11-11", "11-26", "12-25"]);
  });

  it("never on a weekend, even when weekend hours are saved", () => {
    const weekend = { ...tuesday, daysAhead: 14, hours: { 6: [[600, 720]], 7: [[600, 720]] } as typeof tuesday.hours };
    expect(openSlots(weekend, FREE, NOW)).toEqual([]);
    expect(["2027-01-08", "2027-01-09", "2027-01-10", "2027-01-11"].map(isClosed)).toEqual([false, true, true, false]); // Friday to Monday
  });
});

describe("saved rules", () => {
  it("no hours means nothing is open", () => {
    expect(openSlots(readRules(null), FREE, NOW)).toEqual([]);
  });
  it("odd values fall back, odd hours are closed, touching hours are joined", () => {
    expect(readRules({ hours: { 1: [[600, 660], [660, 720], [1, 2], "x"], 9: [[600, 660]] }, minutes: 0, gap: "10", noticeHours: 4, daysAhead: 900 }))
      .toEqual({ hours: { 1: [[600, 720]] }, remoteMinutes: 90, onsiteMinutes: 180, onsiteNoticeHours: 120, minutes: 20, gap: 10, noticeHours: 4, daysAhead: 21 });
  });
  it("cells and stretches turn into each other", () => {
    expect(spansOf(cellsOf([[600, 690], [840, 870]]))).toEqual([[600, 690], [840, 870]]);
  });
});
