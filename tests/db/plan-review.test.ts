// Database tests for the free Clarity Call (20261223190000_plan_review.sql):
// who may save one, and what it does to the booking, the chat and the deal.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_plan_review");
const SESSION = "51000000-0000-4000-8000-000000000001";
const VISITOR = "51000000-0000-4000-8000-000000000002";
const server = <T>(fn: (q: Query) => Promise<T>, setup?: string) => h.as("server", "aal2", fn, setup);
const one = async (q: Query, sql: string, params?: unknown[]) => (await q(sql, params))[0];

// A signed-out visitor's chat (an anonymous account), or a lead company's.
const chat = (org: string | null = null) => `
  insert into auth.users (id, email) values ('${VISITOR}', null);
  insert into public.intake_sessions (id, user_id, org_id) values ('${SESSION}', '${VISITOR}', ${org ? `'${org}'` : "null"});`;

const save = (q: Query, { user = VISITOR, email = "new.person@example.test", uid = "cal-pr-1" } = {}) =>
  one(q, `select public.intake_plan_review_save($1, $2, $3, '77', '2027-01-05T15:00:00Z', '2027-01-05T15:20:00Z',
            'New Person', $4, 'm1@example.test', 'Host') as r`, [SESSION, user, uid, email])
    .then((row) => row.r as { booking_id: string; org_id: string | null; needs_account: boolean });

beforeAll(async () => { if (ADMIN_URL) await h.setup(); });
afterAll(() => h.teardown());

describe.skipIf(!ADMIN_URL)("the free Clarity Call", () => {
  it("only the server may save one", async () => {
    for (const who of ["anon", "lead", "ownerA", "manager1", "admin", "super1"] as const) {
      expect(await h.as(who, "aal2", (q) => fails(save(q)))).toMatch(/permission denied/);
    }
  });

  it("a new visitor: confirmed at once, tied to the chat and to a new lead, and the chat remembers the email", async () => {
    const out = await server(async (q) => {
      const r = await save(q);
      return {
        r,
        booking: await one(q, "select booking_type, status, intake_session_id, org_id, host_id from public.bookings where id = $1", [r.booking_id]),
        chat: await one(q, "select email, status from public.intake_sessions where id = $1", [SESSION]),
      };
    }, chat());
    expect(out.r).toMatchObject({ org_id: expect.any(String), needs_account: false });
    expect(out.booking).toEqual({ booking_type: "plan_review", status: "confirmed", intake_session_id: SESSION, org_id: out.r.org_id, host_id: U.manager1 });
    expect(out.chat).toEqual({ email: "new.person@example.test", status: "finished" });
  });

  it("a chat that belongs to a lead: the booking and a note go to that company", async () => {
    const out = await server(async (q) => {
      const r = await save(q);
      return {
        r,
        booking: await one(q, "select org_id from public.bookings where id = $1", [r.booking_id]),
        notes: await q("select body from public.crm_activities where org_id = $1 and body like 'Free Clarity Call%'", [ORG.L]),
      };
    }, chat(ORG.L));
    expect(out.r).toMatchObject({ org_id: ORG.L, needs_account: false });
    expect(out.booking.org_id).toBe(ORG.L);
    expect(out.notes).toEqual([{ body: "Free Clarity Call booked for 2027-01-05 15:00 UTC." }]);
  });

  it("Cal.com's own message about the same booking changes nothing, before or after", async () => {
    const hook = (q: Query) => q(`select public.capture_record_booking('BOOKING_CREATED', 'cal-pr-1', null, 'plan_review', '77',
      '2027-01-05T15:00:00Z', '2027-01-05T15:20:00Z', 'New Person', 'new.person@example.test', 'm1@example.test', 'Host')`);
    for (const order of [[hook, save], [save, hook]]) {
      const out = await server(async (q) => {
        for (const step of order) await step(q);
        return {
          bookings: await q("select intake_session_id from public.bookings where booking_type = 'plan_review'"),
          notes: await q("select 1 from public.crm_activities where org_id = $1 and body like 'Free Clarity Call%'", [ORG.L]),
        };
      }, chat(ORG.L));
      expect(out.bookings).toEqual([{ intake_session_id: SESSION }]);
      expect(out.notes).toHaveLength(1);
    }
  });

  it("one booking attempt per chat at a time, and none once a review is booked", async () => {
    const claim = async (q: Query, user = VISITOR) => (await one(q, "select public.intake_review_claim($1, $2) as c", [SESSION, user])).c;
    const release = (q: Query) => q("select public.intake_review_release($1, $2)", [SESSION, VISITOR]);
    const out = await server(async (q) => {
      const tries = [await claim(q, U.ownerB), await claim(q), await claim(q)];
      await release(q);
      tries.push(await claim(q));
      await release(q);
      await q("select public.intake_plan_review_save($1, $2, 'cal-pr-2', '77', now() + interval '1 day', now() + interval '25 hours', 'N', 'n@example.test', null, null)", [SESSION, VISITOR]);
      return [...tries, await claim(q)];
    }, chat());
    expect(out).toEqual([false, true, false, true, false]);
    expect(await h.as("lead", "aal2", (q) => fails(claim(q)))).toMatch(/permission denied/);
  });

  it("refuses to tie a booking to someone else's chat", async () => {
    expect(await server((q) => fails(save(q, { user: U.ownerB })), chat())).toMatch(/Not this visitor/);
  });
});
