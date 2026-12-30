// Unit tests for the small pieces the booking screens are drawn from: the
// weeks a visitor sees, blocks side by side on the team's week, the "add to
// your calendar" links, and the door of the 15-minute job.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { sync } = vi.hoisted(() => ({ sync: vi.fn(async () => ({ sent: 1, reminders: 2 })) }));
vi.mock("../src/lib/calendar/real", () => ({ realCalendar: () => ({ sync }) }));

import { GET as job } from "../src/app/api/jobs/calendar/route";
import { sideBySide } from "../src/components/calendar/layout";
import { weeksOf } from "../src/components/booking/weeks";
import { googleLink, icsFile } from "../src/lib/calendar/add-links";

describe("weeksOf", () => {
  it("puts each time on the visitor's own day and hour", () => {
    // Monday January 4, 2027, 10:00 in New York is 7:00 in Los Angeles.
    const { list, fromHour, toHour } = weeksOf(["2027-01-04T15:00:00.000Z", "2027-01-12T19:30:00.000Z"], "America/Los_Angeles");
    expect(list.map((w) => w.days[0].day)).toEqual(["2027-01-04", "2027-01-11"]);
    expect(list[0].days[0].slots).toEqual([{ start: "2027-01-04T15:00:00.000Z", minute: 7 * 60 }]);
    expect(list[1].days[1].slots[0].minute).toBe(11 * 60 + 30);
    expect([fromHour, toHour]).toEqual([7, 13]);
  });
  it("starts on Tuesday where our Friday is already Saturday", () => {
    const { list } = weeksOf(["2027-01-08T20:00:00.000Z"], "Australia/Sydney"); // Saturday 7:00 there
    expect(list[0].days.map((d) => d.day)).toEqual(["2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09"]);
    expect(list[0].days[4].slots).toHaveLength(1);
  });
  it("shows six days where the times fall on Monday and on Saturday", () => {
    const { list } = weeksOf(["2027-01-04T14:00:00.000Z", "2027-01-08T16:00:00.000Z"], "Asia/Tokyo"); // Monday 23:00, Saturday 1:00
    expect(list[0].days).toHaveLength(6);
    expect([list[0].days[0], list[0].days[5]].map((d) => d.slots.length)).toEqual([1, 1]);
  });
  it("has no weeks without open times", () => expect(weeksOf([], "America/New_York").list).toEqual([]));
});

describe("sideBySide", () => {
  it("shares the width only between things that overlap", () => {
    const at = sideBySide([{ id: "a", from: 60, to: 120 }, { id: "b", from: 90, to: 150 }, { id: "c", from: 120, to: 180 }, { id: "d", from: 200, to: 220 }]);
    expect(at.get("a")).toEqual({ lane: 0, lanes: 2 });
    expect(at.get("b")).toEqual({ lane: 1, lanes: 2 });
    expect(at.get("c")).toEqual({ lane: 0, lanes: 2 }); // "a" is over, its lane is free
    expect(at.get("d")).toEqual({ lane: 0, lanes: 1 });
  });
});

describe("add to your calendar", () => {
  const call = { uid: "ab12", starts: "2027-01-05T15:00:00.000Z", ends: "2027-01-05T15:20:00.000Z", meetUrl: "https://meet.google.com/abc-defg-hij", session: false, address: null };
  it("opens Google Calendar with the call filled in", () => {
    const q = new URL(googleLink(call, "https://app.example.test/book/ab12")).searchParams;
    expect(q.get("dates")).toBe("20270105T150000Z/20270105T152000Z");
    expect(q.get("details")).toContain("https://app.example.test/book/ab12");
  });
  it("makes a file with short lines that Apple Calendar and Outlook open", () => {
    const file = icsFile(call, "https://app.example.test/book/ab12", new Date("2027-01-01T00:00:00Z"));
    expect(file).toContain("DTSTART:20270105T150000Z\r\n");
    expect(file.replace(/\r\n /g, "")).toContain("Change or cancel: https://app.example.test/book/ab12");
    expect(file.split("\r\n").every((line) => line.length <= 75)).toBe(true);
  });
});

describe("GET /api/jobs/calendar", () => {
  afterEach(() => vi.unstubAllEnvs());
  const call = (secret?: string) => job(new Request("https://app.example.test/api/jobs/calendar", { headers: secret ? { authorization: `Bearer ${secret}` } : {} }));
  it("runs only with the secret, and only once Google is set up", async () => {
    vi.stubEnv("CRON_SECRET", "a-long-random-cron-secret-123");
    vi.stubEnv("GOOGLE_CALENDAR_CLIENT_ID", "");
    vi.stubEnv("GOOGLE_CALENDAR_CLIENT_SECRET", "");
    expect((await call()).status).toBe(401);
    expect((await call("wrong")).status).toBe(401);
    expect((await call("a-long-random-cron-secret-123")).status).toBe(503);
    expect(sync).not.toHaveBeenCalled();
    vi.stubEnv("GOOGLE_CALENDAR_CLIENT_ID", "id");
    vi.stubEnv("GOOGLE_CALENDAR_CLIENT_SECRET", "secret");
    const done = await call("a-long-random-cron-secret-123");
    expect([done.status, await done.json()]).toEqual([200, { ok: true, sent: 1, reminders: 2 }]);
  });
});
