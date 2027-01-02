// Database tests for our own booking calendar (20261224200000_booking_calendar.sql):
// no double bookings, moving and cancelling, and who may touch what.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_booking_calendar");
const server = <T>(fn: (q: Query) => Promise<T>, setup?: string) => h.as("server", "aal2", fn, setup);
const T = (time: string) => `2027-01-05T${time}:00Z`;

// Books one free Clarity Call the way the booking page does.
const book = (q: Query, uid: string, from: string, to: string, host = "m1@example.test") =>
  q(`select public.capture_record_booking('BOOKING_CREATED', $1, null, 'plan_review', 'portal', $2, $3,
       'New Person', 'new.person@example.test', $4, 'Host') as r`, [uid, T(from), T(to), host])
    .then((rows) => (rows[0].r as { booking_id: string }).booking_id);
const change = (q: Query, id: string, from: string, to: [string, string] | null, inGoogle = false) =>
  q("select public.calendar_change_booking($1, $2, $3, $4, 'the visitor', null, $5) as ok",
    [id, T(from), to && T(to[0]), to && T(to[1]), inGoogle]).then((rows) => rows[0].ok);
const row = async (q: Query, id: string) =>
  (await q("select status, starts_at, google_synced_at, reminded_day_at from public.bookings where id = $1", [id]))[0];

beforeAll(async () => { if (ADMIN_URL) await h.setup(); });
afterAll(() => h.teardown());

describe.skipIf(!ADMIN_URL)("the booking calendar", () => {
  it("one host can never have two calls at the same time", async () => {
    const error = await server(async (q) => {
      await book(q, "a".repeat(32), "15:00", "15:20");
      return fails(book(q, "b".repeat(32), "15:10", "15:30"));
    });
    expect(error).toMatch(/bookings_no_double_booking/);
  });

  it("back to back is fine, another host is fine, and a cancelled call frees its time", async () => {
    await server(async (q) => {
      const first = await book(q, "a".repeat(32), "15:00", "15:20");
      await book(q, "b".repeat(32), "15:20", "15:40");
      await book(q, "c".repeat(32), "15:00", "15:20", "m2@example.test");
      expect(await change(q, first, "15:00", null)).toBe(true);
      await book(q, "d".repeat(32), "15:00", "15:20");
    });
  });

  it("a move needs the time the person saw, starts the reminders over, and has Google told", async () => {
    await server(async (q) => {
      const id = await book(q, "a".repeat(32), "15:00", "15:20");
      await q("update public.bookings set google_synced_at = now(), reminded_day_at = now() where id = $1", [id]);
      expect(await change(q, id, "14:00", ["16:00", "16:20"])).toBe(false); // it was not at 14:00
      expect(await change(q, id, "15:00", ["16:00", "16:20"])).toBe(true);
      expect(await row(q, id)).toMatchObject({ status: "confirmed", starts_at: new Date(T("16:00")), google_synced_at: null, reminded_day_at: null });
    });
  });

  it("a change that came from Google is not sent back to Google; a cancelled call stays cancelled", async () => {
    await server(async (q) => {
      const id = await book(q, "a".repeat(32), "15:00", "15:20");
      expect(await change(q, id, "15:00", null, true)).toBe(true);
      expect(await row(q, id)).toMatchObject({ status: "cancelled", google_synced_at: expect.any(Date) });
      expect(await change(q, id, "15:00", ["16:00", "16:20"])).toBe(false);
    });
  });

  it("writes who did it on the lead's deal", async () => {
    const notes = await server(async (q) => {
      const id = await book(q, "a".repeat(32), "15:00", "15:20");
      await q("update public.bookings set org_id = $2 where id = $1", [id, ORG.L]);
      await change(q, id, "15:00", ["16:00", "16:20"]);
      return q("select body from public.crm_activities where org_id = $1 and body like 'Call on%'", [ORG.L]);
    }, `insert into public.deals (org_id, stage_id, kind, title, source)
          select '${ORG.L}', id, 'lead', 'Lead', 'manual' from public.pipeline_stages where key = 'new_lead'`);
    expect(notes).toEqual([{ body: "Call on 2027-01-05 10:00 AM moved to 2027-01-05 11:00 AM (Eastern Time) by the visitor." }]);
  });

  it("only the server reads connections and changes calls; only admins change the open hours", async () => {
    for (const who of ["anon", "ownerA", "manager1", "super1"] as const) {
      expect(await h.as(who, "aal2", (q) => fails(q("select * from public.calendar_connections")))).toMatch(/permission denied/);
      expect(await h.as(who, "aal2", (q) => fails(change(q, U.lead, "15:00", null)))).toMatch(/permission denied/);
    }
    const save = (who: "manager1" | "admin") => h.as(who, "aal2", (q) =>
      q("update public.settings set value = value || '{\"gap\": 15}' where key = 'booking_calendar' returning key"));
    expect(await save("manager1")).toEqual([]);
    expect(await save("admin")).toHaveLength(1);
  });
});
