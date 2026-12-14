// Database tests for the public capture routes and the Cal.com webhook
// (migration 20261208001200_capture_public_routes.sql).
//
// That migration adds no table in public: it adds five narrow functions the
// portal's server runs with the secret key (role service_role), plus a
// private rate-limit counter. So these tests check:
//   * who may run the functions: only the server, never a browser, for
//     every sample role (signed out, clients, the lead, managers, admins and
//     superadmins with and without two-factor, and "view as client");
//   * that each function does exactly its job, once.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query, type User } from "./harness";

const h = createHarness("portal_test_capture");
const as = h.as;
const server = <T>(fn: (q: Query) => Promise<T>, setup?: string) => as("server", "aal2", fn, setup);

const one = async (q: Query, sql: string, params?: unknown[]) => (await q(sql, params))[0];
const HASH = (c: string) => c.repeat(64); // a stand-in SHA-256 fingerprint

// Lets one test check several refusals in a row: each query runs inside a
// savepoint, so a refused one does not abort the rest of the transaction.
const safe = (q: Query): Query => async (sql, params) => {
  await q("savepoint attempt");
  try {
    return await q(sql, params);
  } catch (e) {
    await q("rollback to savepoint attempt");
    throw e;
  }
};

// Fixed ids for rows a test arranges.
const SESSION = "40000000-0000-4000-8000-000000000001";
const PLAN = "40000000-0000-4000-8000-000000000002";
const NEW_USER = "40000000-0000-4000-8000-000000000003";

// Calls capture_record_booking with sensible defaults.
type BookingArgs = {
  trigger?: string; uid?: string; previous?: string | null; type?: string;
  starts?: string; ends?: string; name?: string; email?: string; host?: string | null;
};
function booking(q: Query, a: BookingArgs = {}) {
  return one(
    q,
    `select public.capture_record_booking($1, $2, $3, $4, '9001', $5, $6, $7, $8, $9, 'Host Name') as r`,
    [
      a.trigger ?? "BOOKING_REQUESTED", a.uid ?? "cal-uid-1", a.previous ?? null, a.type ?? "clarity_remote",
      a.starts ?? "2026-12-15T15:00:00Z", a.ends ?? "2026-12-15T16:00:00Z", a.name ?? "Lena Lead",
      a.email ?? "lead@example.test", a.host === undefined ? "m1@example.test" : a.host,
    ],
  ).then((row) => row.r as { result: string; booking_id?: string; org_id?: string | null; needs_account: boolean });
}

beforeAll(async () => {
  if (!ADMIN_URL) return;
  await h.setup();
});
afterAll(() => h.teardown());

describe.skipIf(!ADMIN_URL)("capture: public routes and Cal.com webhook", () => {
  describe("who may run the capture functions", () => {
    const calls = [
      "select public.capture_rate_limit('subscribe', repeat('a', 64), 5, 600)",
      "select public.capture_subscribe('x@example.test', 'site_footer', 'v1', null)",
      `select public.capture_attach_plan_email('${SESSION}', null, 'x@example.test')`,
      `select public.capture_finish_lead_signup('${U.lead}')`,
      `select public.capture_record_booking('BOOKING_CREATED', 'u', null, 'kickoff', '1',
         now(), now() + interval '1 hour', 'X', 'x@example.test', null, null)`,
    ];
    // Every sample role from the plan's "Tests that must pass" table.
    const people: [string, User, "aal1" | "aal2", Record<string, string>?][] = [
      ["signed-out visitor", "anon", "aal1"],
      ["Owner A", "ownerA", "aal1"],
      ["Member A", "memberA", "aal1"],
      ["Owner B", "ownerB", "aal1"],
      ["lead", "lead", "aal1"],
      ["Manager assigned to A", "manager1", "aal2"],
      ["Manager not assigned", "manager2", "aal2"],
      ["admin with two-factor", "admin", "aal2"],
      ["admin without two-factor", "admin", "aal1"],
      ["superadmin with two-factor", "super1", "aal2"],
      ["superadmin without two-factor", "super1", "aal1"],
    ];
    for (const [label, user, aal] of people) {
      it(`${label} cannot run any of them`, async () => {
        for (const sql of calls) {
          expect(await as(user, aal, (q) => fails(q(sql)))).toMatch(/permission denied/);
        }
      });
    }
    it("view as client cannot run them either (and changes nothing)", async () => {
      // Whatever the view-as header says, the role is still "authenticated".
      for (const sql of calls) {
        expect(await as("super1", "aal2", (q) => fails(q(sql)), undefined, { "x-view-as": SESSION })).toMatch(
          /permission denied/,
        );
      }
    });
    it("the server can run every one", async () => {
      for (const sql of calls) {
        expect(await server((q) => fails(q(sql)))).toBe(false);
      }
    });
    it("nobody reads or edits the rate-limit counter directly, the server included", async () => {
      for (const user of ["anon", "ownerA", "super1", "server"] as const) {
        expect(await as(user, "aal2", (q) => fails(q("select * from private.rate_limit_hits")))).toMatch(
          /permission denied/,
        );
      }
    });
  });

  describe("rate limit", () => {
    it("allows up to the limit, then refuses, per route and per visitor", () =>
      server(async (q) => {
        const hit = async (bucket: string, key: string) =>
          (await one(q, "select public.capture_rate_limit($1, $2, 2, 600) as ok", [bucket, HASH(key)])).ok;
        expect([await hit("subscribe", "a"), await hit("subscribe", "a"), await hit("subscribe", "a")]).toEqual([
          true, true, false,
        ]);
        expect(await hit("subscribe", "b")).toBe(true); // another visitor
        expect(await hit("calculator", "a")).toBe(true); // another route
      }));
    it("starts counting again in a new window, and clears old windows", () =>
      server(
        async (q) => {
          expect((await one(q, "select public.capture_rate_limit('plan', $1, 1, 600) as ok", [HASH("c")])).ok).toBe(true);
          await q("reset role"); // the counter is readable by the database owner only
          const left = await q("select 1 from private.rate_limit_hits where window_start < now() - interval '1 day'");
          expect(left).toEqual([]);
        },
        // A visitor who used up the limit two days ago.
        `insert into private.rate_limit_hits values ('plan', '${HASH("c")}', now() - interval '2 days', 99)`,
      ));
    it("refuses bad settings and a raw IP instead of a fingerprint", () =>
      server(async (raw) => {
        const q = safe(raw);
        expect(await fails(q("select public.capture_rate_limit('plan', $1, 0, 600)", [HASH("d")]))).toBeTruthy();
        expect(await fails(q("select public.capture_rate_limit('plan', $1, 5, 0)", [HASH("d")]))).toBeTruthy();
        expect(await fails(q("select public.capture_rate_limit('plan', '203.0.113.7', 5, 600)"))).toMatch(/check/);
      }));
  });

  describe("newsletter signup", () => {
    const sub = (q: Query, email = "ana@example.test", version = "v1") =>
      q("select public.capture_subscribe($1, 'site_footer', $2, '203.0.113.7')", [email, version]);
    const row = (q: Query, email = "ana@example.test") =>
      one(q, "select status, source, consent_version, consent_ip::text as ip, consented_at from public.subscribers where email = $1", [email]);

    it("saves a new contact with the consent record (wording, time, IP)", () =>
      server(async (q) => {
        await sub(q);
        expect(await row(q)).toMatchObject({ status: "subscribed", source: "site_footer", consent_version: "v1", ip: "203.0.113.7/32" });
        expect((await row(q)).consented_at).toBeInstanceOf(Date);
        // Written to the audit log, with the address hidden.
        const audit = await one(q, "select details::text as d from public.audit_log where action = 'subscribers.insert'");
        expect(audit.d).not.toContain("ana@example.test");
      }));
    it("a second signup changes nothing (and does not fail)", () =>
      server(async (q) => {
        await sub(q);
        const first = await row(q);
        await sub(q, "ana@example.test", "v2");
        expect(await row(q)).toEqual(first);
      }));
    it("subscribes again after an unsubscribe, with the new consent", () =>
      server(
        async (q) => {
          await sub(q, "ana@example.test", "v2");
          expect(await row(q)).toMatchObject({ status: "subscribed", consent_version: "v2" });
        },
        `insert into public.subscribers (email, source, status, unsubscribed_at)
           values ('ana@example.test', 'site_footer', 'unsubscribed', now())`,
      ));
    it("never re-subscribes a bounced or complaining address", () =>
      server(
        async (q) => {
          await sub(q, "bad@example.test");
          expect((await row(q, "bad@example.test")).status).toBe("complained");
        },
        `insert into public.subscribers (email, source, status) values ('bad@example.test', 'site_footer', 'complained')`,
      ));
    it("refuses a malformed address or consent version", () =>
      server(async (raw) => {
        const q = safe(raw);
        expect(await fails(sub(q, "Ana@Example.test"))).toMatch(/Bad email/);
        expect(await fails(sub(q, "not-an-email"))).toMatch(/Bad email/);
        expect(await fails(sub(q, "ana@example.test", "has spaces"))).toMatch(/Bad consent/);
      }));
  });

  describe("email me my plan", () => {
    const setup = `
      insert into public.intake_sessions (id) values ('${SESSION}');
      insert into public.live_plans (id, intake_session_id) values ('${PLAN}', '${SESSION}');`;
    const attach = (q: Query, session: string | null, plan: string | null, email = "new@example.test") =>
      one(q, "select public.capture_attach_plan_email($1, $2, $3) as r", [session, plan, email]).then((r) => r.r);

    it("saves the email on the chat, found by the plan, and marks the chat finished", () =>
      server(async (q) => {
        expect(await attach(q, null, PLAN)).toBe("pending");
        expect(await one(q, "select email, status, org_id from public.intake_sessions where id = $1", [SESSION])).toEqual({
          email: "new@example.test", status: "finished", org_id: null,
        });
        expect(await q("select 1 from public.audit_log where action = 'intake_sessions.email_given'")).toHaveLength(1);
      }, setup));
    it("finds the chat by its own id too", () =>
      server(async (q) => expect(await attach(q, SESSION, null)).toBe("pending"), setup));
    it("refuses unknown ids and a plan that belongs to another chat", () =>
      server(async (q) => {
        expect(await attach(q, NEW_USER, null)).toBe("not_found");
        expect(await attach(q, null, NEW_USER)).toBe("not_found");
        expect(await attach(q, NEW_USER, PLAN)).toBe("not_found");
        expect(await one(q, "select email from public.intake_sessions where id = $1", [SESSION])).toEqual({ email: null });
      }, setup));
    it("leaves a chat that already belongs to an account alone", () =>
      server(async (q) => {
        expect(await attach(q, SESSION, null)).toBe("already_linked");
        expect(await one(q, "select email from public.intake_sessions where id = $1", [SESSION])).toEqual({ email: null });
      }, `${setup} update public.intake_sessions set org_id = '${ORG.L}' where id = '${SESSION}';`));
  });

  describe("the free lead account, after the email is confirmed", () => {
    const waiting = `
      insert into auth.users (id, email) values ('${NEW_USER}', 'new@example.test');
      insert into public.intake_sessions (id, email, status) values ('${SESSION}', 'new@example.test', 'finished');
      insert into public.live_plans (id, intake_session_id) values ('${PLAN}', '${SESSION}');
      insert into public.calculator_results (email, inputs, annual_cost_cents) values ('new@example.test', '{}', 100);`;
    const finish = (q: Query, user = NEW_USER) =>
      one(q, "select public.capture_finish_lead_signup($1) as org", [user]).then((r) => r.org as string | null);

    it("creates a lead company with the person as Owner and links the chat, plan and calculator result", () =>
      server(async (q) => {
        const org = await finish(q);
        expect(org).toBeTruthy();
        expect(await one(q, "select name, status from public.organizations where id = $1", [org])).toEqual({
          name: "new@example.test", status: "lead",
        });
        expect(await q("select user_id, role from public.org_members where org_id = $1", [org])).toEqual([
          { user_id: NEW_USER, role: "owner" },
        ]);
        const s = await one(q, "select org_id, user_id, email_confirmed_at from public.intake_sessions where id = $1", [SESSION]);
        expect(s).toMatchObject({ org_id: org, user_id: NEW_USER });
        expect(s.email_confirmed_at).toBeInstanceOf(Date);
        expect(await one(q, "select org_id, user_id from public.live_plans where id = $1", [PLAN])).toEqual({ org_id: org, user_id: NEW_USER });
        expect(await one(q, "select org_id, user_id from public.calculator_results")).toEqual({ org_id: org, user_id: NEW_USER });
        // A deal in the first CRM column, from the site chat, with a note.
        const deal = await one(q,
          `select s.key, d.source, d.owner_id, d.intake_session_id from public.deals d
             join public.pipeline_stages s on s.id = d.stage_id where d.org_id = $1`, [org]);
        expect(deal).toEqual({ key: "new_lead", source: "site_chat", owner_id: null, intake_session_id: SESSION });
        expect(await q("select kind from public.crm_activities where org_id = $1", [org])).toEqual([{ kind: "note" }]);
        expect(await q("select 1 from public.audit_log where action = 'capture.lead_account' and org_id = $1", [org])).toHaveLength(1);
      }, waiting));

    it("with a held Strategy Session: deal in 'Session booked', owned by the host, with the held alert", () =>
      server(async (q) => {
        const org = await finish(q);
        expect(await one(q, "select org_id, status from public.bookings")).toEqual({ org_id: org, status: "held" });
        const deal = await one(q,
          `select s.key, d.owner_id from public.deals d join public.pipeline_stages s on s.id = d.stage_id where d.org_id = $1`, [org]);
        expect(deal).toEqual({ key: "session_booked", owner_id: U.manager1 });
        const notes = (await q("select body from public.crm_activities where org_id = $1", [org])).map((r) => r.body);
        expect(notes.some((b) => /held\. Send the payment link by hand/.test(String(b)))).toBe(true);
        // The organization is named after the person who booked.
        expect((await one(q, "select name from public.organizations where id = $1", [org])).name).toBe("Nina New");
      },
      `${waiting}
       insert into public.bookings (booking_type, cal_booking_uid, starts_at, ends_at, attendee_name, attendee_email, host_id)
       values ('clarity_remote', 'held-1', '2026-12-15T15:00Z', '2026-12-15T16:00Z', 'Nina New', 'new@example.test', '${U.manager1}');`));

    it("runs once: a second call does nothing", () =>
      server(async (q) => {
        expect(await finish(q)).toBeTruthy();
        expect(await finish(q)).toBeNull();
        expect(await q("select 1 from public.organizations where status = 'lead'")).toHaveLength(2); // Lead Co + this one
      }, waiting));

    it("does nothing for team members, people already in a company, or when nothing is waiting", () =>
      server(async (q) => {
        expect(await finish(q, U.manager1)).toBeNull();
        expect(await finish(q, U.ownerA)).toBeNull();
        expect(await finish(q, NEW_USER)).toBeNull();
        expect(await q("select 1 from public.deals")).toEqual([]);
      },
      // Waiting chats for a manager's and Owner A's addresses, and a new person with nothing waiting.
      `insert into auth.users (id, email) values ('${NEW_USER}', 'nothing@example.test');
       insert into public.intake_sessions (email) values ('manager1@example.test'), ('ownera@example.test');`));
  });

  describe("Cal.com bookings", () => {
    it("a new Strategy Session from a lead is held, linked, and alerts the deal's owner", () =>
      server(async (q) => {
        const r = await booking(q);
        expect(r).toMatchObject({ result: "created", org_id: ORG.L, needs_account: false });
        expect(await one(q, "select status, host_id, attendee_email from public.bookings where id = $1", [r.booking_id])).toEqual({
          status: "held", host_id: U.manager1, attendee_email: "lead@example.test",
        });
        // Lead Co had no deal: one is opened in "Session booked", owned by the host.
        const deal = await one(q,
          `select d.id, s.key, d.owner_id from public.deals d join public.pipeline_stages s on s.id = d.stage_id where d.org_id = $1`, [ORG.L]);
        expect(deal).toMatchObject({ key: "session_booked", owner_id: U.manager1 });
        const note = await one(q, "select kind, body, author_id from public.crm_activities where deal_id = $1", [deal.id]);
        expect(note).toEqual({
          kind: "note", author_id: null,
          body: "Strategy Session requested for 2026-12-15 15:00 UTC and held. Send the payment link by hand, then confirm or decline the booking in the leads list.",
        });
      }));

    it("moves an existing deal from 'New lead' to 'Session booked' (the move is logged)", () =>
      server(async (q) => {
        await booking(q);
        const kinds = (await q("select kind from public.crm_activities where org_id = $1 order by created_at, kind", [ORG.L])).map((r) => r.kind);
        expect(kinds.sort()).toEqual(["note", "stage_change"]);
        expect((await one(q,
          "select s.key from public.deals d join public.pipeline_stages s on s.id = d.stage_id where d.org_id = $1", [ORG.L])).key,
        ).toBe("session_booked");
      },
      `insert into public.deals (org_id, stage_id, title, source, owner_id)
         select '${ORG.L}', id, 'Lead Co', 'site_chat', '${U.manager2}' from public.pipeline_stages where key = 'new_lead';`));

    it("the same event delivered twice changes nothing", () =>
      server(async (q) => {
        await booking(q);
        expect((await booking(q)).result).toBe("duplicate");
        expect(await q("select 1 from public.bookings")).toHaveLength(1);
        expect(await q("select 1 from public.crm_activities")).toHaveLength(1);
      }));

    it("a reschedule moves the booking to its new uid and times, once", () =>
      server(async (q) => {
        const created = await booking(q);
        const moved = { trigger: "BOOKING_RESCHEDULED", uid: "cal-uid-2", previous: "cal-uid-1",
          starts: "2026-12-16T15:00:00Z", ends: "2026-12-16T16:00:00Z" };
        expect(await booking(q, moved)).toMatchObject({ result: "rescheduled", booking_id: created.booking_id });
        expect((await booking(q, moved)).result).toBe("duplicate");
        const row = await one(q, "select cal_booking_uid, starts_at, status from public.bookings");
        expect(row).toEqual({ cal_booking_uid: "cal-uid-2", starts_at: new Date("2026-12-16T15:00:00Z"), status: "held" });
        expect(await q("select 1 from public.crm_activities where body like 'Cal.com booking moved to 2026-12-16 15:00 UTC%'")).toHaveLength(1);
      }));

    it("a cancelled hold is released; a cancelled confirmed session is cancelled; repeats and unknown uids do nothing", () =>
      server(async (q) => {
        await booking(q);
        expect((await booking(q, { trigger: "BOOKING_CANCELLED" })).result).toBe("cancelled");
        expect((await one(q, "select status from public.bookings")).status).toBe("released");
        expect((await booking(q, { trigger: "BOOKING_CANCELLED" })).result).toBe("duplicate");
        expect((await booking(q, { trigger: "BOOKING_REJECTED", uid: "nope" })).result).toBe("ignored");

        await booking(q, { trigger: "BOOKING_CREATED", uid: "kick-1", type: "kickoff", email: "ownera@example.test" });
        expect((await one(q, "select status from public.bookings where cal_booking_uid = 'kick-1'")).status).toBe("confirmed");
        await booking(q, { trigger: "BOOKING_CANCELLED", uid: "kick-1" });
        expect((await one(q, "select status from public.bookings where cal_booking_uid = 'kick-1'")).status).toBe("cancelled");
      }));

    it("a Strategy Session from someone with no account waits for one (needs_account)", () =>
      server(async (q) => {
        const r = await booking(q, { email: "stranger@example.test", host: null });
        expect(r).toMatchObject({ result: "created", org_id: null, needs_account: true });
        expect(await q("select 1 from public.deals")).toEqual([]);
      }));

    it("a kickoff for a client is confirmed at once and opens no deal", () =>
      server(async (q) => {
        const r = await booking(q, { trigger: "BOOKING_CREATED", uid: "kick-2", type: "kickoff", email: "ownera@example.test" });
        expect(r).toMatchObject({ org_id: ORG.A, needs_account: false });
        expect(await q("select 1 from public.deals")).toEqual([]);
      }));

    it("refuses an unknown event, bad times, an unknown type or a bad email", () =>
      server(async (raw) => {
        const q = safe(raw);
        expect(await fails(booking(q, { trigger: "MEETING_ENDED" }))).toMatch(/Unknown booking event/);
        expect(await fails(booking(q, { ends: "2026-12-15T14:00:00Z" }))).toMatch(/Bad booking/);
        expect(await fails(booking(q, { type: "check_in" }))).toMatch(/Bad booking/);
        expect(await fails(booking(q, { email: "not an email" }))).toMatch(/Bad booking/);
      }));

    it("the lead sees their booking through the existing rules; another client does not", async () => {
      const setup = `select public.capture_record_booking('BOOKING_REQUESTED', 'rls-1', null, 'clarity_remote', '9001',
        '2026-12-15T15:00Z', '2026-12-15T16:00Z', 'Lena', 'lead@example.test', null, null)`;
      expect(await as("lead", "aal1", (q) => q("select cal_booking_uid from public.bookings"), setup)).toEqual([
        { cal_booking_uid: "rls-1" },
      ]);
      expect(await as("ownerB", "aal1", (q) => q("select 1 from public.bookings"), setup)).toEqual([]);
    });
  });
});
