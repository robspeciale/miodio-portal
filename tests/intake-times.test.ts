// Unit tests for GET /api/intake/times, the open times for the website's
// booking calendar, with a pretend calendar and database: it answers only our
// own website, counts visits, and never calls a broken calendar "fully booked".
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ review: [] as string[] | null, under: true, prices: null as object | null | "broken" }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: async () => ({ data: state.under, error: null }) }) }));
vi.mock("@/lib/calendar/store", () => ({ calendarStore: () => ({ rules: async () => ({ minutes: 30, remoteMinutes: 90, onsiteMinutes: 180 }) }) }));
vi.mock("@/lib/intake/calendar", () => ({
  reviewCalendar: () => ({
    openTimes: async () => state.review,
    sessionTimes: async () => state.review && { remote: state.review, onsite: [] },
  }),
}));
vi.mock("@/lib/intake/no-chat", () => ({
  sessionPrices: async () => { if (state.prices === "broken") throw new Error("db down"); return state.prices; },
}));

import { GET } from "../src/app/api/intake/times/route";

const T = "2027-01-05T15:00:00.000Z";
const ask = (origin = "https://miodiollc.com") => GET(new Request("https://portal.test/api/intake/times", { headers: { origin } }));

describe("the open times for the website", () => {
  beforeEach(() => { state.review = [T]; state.under = true; state.prices = null; });

  it("gives every open time and how long each call is", async () => {
    const res = await ask();
    expect(res.headers.get("access-control-allow-origin")).toBe("https://miodiollc.com");
    expect(await res.json()).toEqual({
      ok: true, times: { review: [T], remote: [T], onsite: [] }, minutes: { review: 30, remote: 90, onsite: 180 }, session: null,
    });
  });
  it("carries the Strategy Session's prices only when it can be paid for, and a broken price never hides the free call", async () => {
    state.prices = { remoteCents: 150000, onsiteCents: 250000 };
    expect(await (await ask()).json()).toMatchObject({ session: { remoteCents: 150000, onsiteCents: 250000 } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    state.prices = "broken";
    expect(await (await ask()).json()).toMatchObject({ ok: true, times: { review: [T] }, session: null });
  });
  it("refuses other websites and too many visits", async () => {
    expect((await ask("https://elsewhere.test")).status).toBe(403);
    state.under = false;
    expect((await ask()).status).toBe(429);
  });
  it("says so when the calendar can't be read", async () => {
    state.review = null;
    expect((await ask()).status).toBe(500);
  });
});
