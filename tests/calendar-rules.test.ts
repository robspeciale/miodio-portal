// The booking calendar's rules: open hours, breaks, notice, holidays, and
// the days the clocks change.
import { describe, expect, it } from "vitest";
import { cellsOf, inTeamZone, isHoliday, momentOf, mondayOf, openSlots, readRules, spansOf, type Busy } from "@/lib/calendar/rules";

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
    expect(isHoliday("2027-11-25")).toBe(true); // Thanksgiving
    expect(isHoliday("2027-11-18")).toBe(false);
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
