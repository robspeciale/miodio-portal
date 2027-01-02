// Database security tests for leads, the CRM pipeline, email capture, the
// toolkit and bookings (migration 20261208000500_leads_crm_capture.sql).
//
// For every new table, each sample account from the plan's "Tests that must
// pass" table reads it, and we check the exact rows the DATABASE hands back.
// Then we check the few things each person may change. Harness and sample
// accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_leads");
const as = h.as;

// Two visitors who started the site chat with Supabase's anonymous sign-in.
// Supabase gives them role "authenticated" and the claim is_anonymous: true.
const ANON1 = "20000000-0000-4000-8000-000000000001";
const ANON2 = "20000000-0000-4000-8000-000000000002";

// Fixed ids for the sample rows, so expected results read easily.
const id = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const R = {
  intakeLead: id(1), intakeOwnerA: id(2), intakeAnon1: id(3), intakeAnon2: id(4),
  planLead: id(11), planA: id(12), planAnon1: id(13),
  briefLead: id(21), briefA: id(22),
  dealLeadByM2: id(31), dealAByM1: id(32), dealAByAdmin: id(33), dealBByAdmin: id(34),
  subscriber: id(41),
  calcLead: id(51), calcOwnerA: id(52), calcSignedOut: id(53),
  toolPublic: id(61), toolLead: id(62), toolClient: id(63), toolDraft: id(64),
  bookingLead: id(71), bookingA: id(72), bookingB: id(73), bookingNoOrg: id(74),
};
const ALL = (...keys: (keyof typeof R)[]) => keys.map((k) => R[k]).sort();

// Every person we test. "viewAs" is super1 viewing the portal as client A.
type Who = keyof typeof U | "anon" | "anon1" | "viewAs";
type Case = { who: Who; aal: "aal1" | "aal2" };

let viewAsSession = "";

// Runs fn as an anonymous-signed-in visitor, in a transaction that is rolled back.
async function asAnonymousVisitor<T>(user: string, fn: (q: Query) => Promise<T>): Promise<T> {
  const db = h.db;
  await db.query("begin");
  try {
    await db.query("set local role authenticated");
    const claims = { sub: user, role: "authenticated", aal: "aal1", is_anonymous: true };
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    await db.query("select set_config('request.headers', '{}', true)");
    return await fn(async (sql, params) => (await db.query(sql, params)).rows);
  } finally {
    await db.query("rollback");
  }
}

// One entry point for every kind of person.
function run<T>(c: Case, fn: (q: Query) => Promise<T>): Promise<T> {
  if (c.who === "anon1") return asAnonymousVisitor(ANON1, fn);
  if (c.who === "viewAs") return as("super1", "aal2", fn, undefined, { "x-view-as": viewAsSession });
  return as(c.who, c.aal, fn);
}

// The ids (or keys) a person gets back from a table, sorted.
const seen = (c: Case, table: string, col = "id") =>
  run(c, async (q) => (await q(`select ${col} as v from public.${table}`)).map((r) => String(r.v)).sort());

// The sample roles, in the plan's order.
const ROLES: Record<string, Case> = {
  "Owner A": { who: "ownerA", aal: "aal1" },
  "Member A": { who: "memberA", aal: "aal1" },
  "Owner B": { who: "ownerB", aal: "aal1" },
  lead: { who: "lead", aal: "aal1" },
  "Manager assigned to A": { who: "manager1", aal: "aal2" },
  "Manager not assigned": { who: "manager2", aal: "aal2" },
  "admin with two-factor": { who: "admin", aal: "aal2" },
  "admin without two-factor": { who: "admin", aal: "aal1" },
  "superadmin with two-factor": { who: "super1", aal: "aal2" },
  "superadmin without two-factor": { who: "super1", aal: "aal1" },
  "anonymous chat visitor": { who: "anon1", aal: "aal1" },
  "view as client A": { who: "viewAs", aal: "aal2" },
};

const STAGES = ["lost", "new_lead", "quote_sent", "session_booked", "session_done", "won"];

// Expected rows per table and role. "denied" means the signed-out visitor is
// refused outright (no rights on the table at all).
const EXPECTED: Record<string, { col?: string; rows: Record<keyof typeof ROLES, string[]> }> = {
  intake_sessions: {
    rows: {
      "Owner A": ALL("intakeOwnerA"),
      "Member A": [], // a chat is its visitor's own, not the whole company's
      "Owner B": [],
      lead: ALL("intakeLead"),
      "Manager assigned to A": ALL("intakeOwnerA"),
      "Manager not assigned": ALL("intakeLead"), // owns the lead's deal
      "admin with two-factor": ALL("intakeLead", "intakeOwnerA", "intakeAnon1", "intakeAnon2"),
      "admin without two-factor": [],
      "superadmin with two-factor": ALL("intakeLead", "intakeOwnerA", "intakeAnon1", "intakeAnon2"),
      "superadmin without two-factor": [],
      "anonymous chat visitor": ALL("intakeAnon1"),
      "view as client A": [],
    },
  },
  live_plans: {
    rows: {
      "Owner A": ALL("planA"),
      "Member A": ALL("planA"),
      "Owner B": [],
      lead: ALL("planLead"),
      "Manager assigned to A": ALL("planA"),
      "Manager not assigned": ALL("planLead"),
      "admin with two-factor": ALL("planLead", "planA", "planAnon1"),
      "admin without two-factor": [],
      "superadmin with two-factor": ALL("planLead", "planA", "planAnon1"),
      "superadmin without two-factor": [],
      "anonymous chat visitor": ALL("planAnon1"),
      "view as client A": ALL("planA"),
    },
  },
  lead_briefs: {
    rows: {
      "Owner A": [],
      "Member A": [],
      "Owner B": [],
      lead: [], // never readable by the lead
      "Manager assigned to A": ALL("briefA"),
      "Manager not assigned": ALL("briefLead"),
      "admin with two-factor": ALL("briefLead", "briefA"),
      "admin without two-factor": [],
      "superadmin with two-factor": ALL("briefLead", "briefA"),
      "superadmin without two-factor": [],
      "anonymous chat visitor": [],
      "view as client A": [], // the client's own view has no briefs
    },
  },
  pipeline_stages: {
    col: "key",
    rows: {
      "Owner A": [],
      "Member A": [],
      "Owner B": [],
      lead: [],
      "Manager assigned to A": STAGES,
      "Manager not assigned": STAGES,
      "admin with two-factor": STAGES,
      "admin without two-factor": [],
      "superadmin with two-factor": STAGES,
      "superadmin without two-factor": [],
      "anonymous chat visitor": [],
      "view as client A": [],
    },
  },
  deals: {
    rows: {
      "Owner A": [],
      "Member A": [],
      "Owner B": [],
      lead: [],
      "Manager assigned to A": ALL("dealAByM1", "dealAByAdmin"),
      "Manager not assigned": ALL("dealLeadByM2"), // own deal only, not Client B's though they host B's booking
      "admin with two-factor": ALL("dealLeadByM2", "dealAByM1", "dealAByAdmin", "dealBByAdmin"),
      "admin without two-factor": [],
      "superadmin with two-factor": ALL("dealLeadByM2", "dealAByM1", "dealAByAdmin", "dealBByAdmin"),
      "superadmin without two-factor": [],
      "anonymous chat visitor": [],
      "view as client A": [],
    },
  },
  crm_activities: {
    col: "deal_id",
    rows: {
      "Owner A": [],
      "Member A": [],
      "Owner B": [],
      lead: [],
      "Manager assigned to A": ALL("dealAByM1", "dealAByAdmin"),
      "Manager not assigned": ALL("dealLeadByM2"),
      "admin with two-factor": ALL("dealLeadByM2", "dealAByM1", "dealAByAdmin", "dealBByAdmin"),
      "admin without two-factor": [],
      "superadmin with two-factor": ALL("dealLeadByM2", "dealAByM1", "dealAByAdmin", "dealBByAdmin"),
      "superadmin without two-factor": [],
      "anonymous chat visitor": [],
      "view as client A": [],
    },
  },
  subscribers: {
    rows: {
      "Owner A": [],
      "Member A": [],
      "Owner B": [],
      lead: [],
      "Manager assigned to A": [], // content.manage is admins and superadmins
      "Manager not assigned": [],
      "admin with two-factor": ALL("subscriber"),
      "admin without two-factor": [],
      "superadmin with two-factor": ALL("subscriber"),
      "superadmin without two-factor": [],
      "anonymous chat visitor": [],
      "view as client A": [],
    },
  },
  calculator_results: {
    rows: {
      "Owner A": ALL("calcOwnerA"),
      "Member A": [],
      "Owner B": [],
      lead: ALL("calcLead"),
      "Manager assigned to A": ALL("calcOwnerA"),
      "Manager not assigned": ALL("calcLead"),
      "admin with two-factor": ALL("calcLead", "calcOwnerA", "calcSignedOut"),
      "admin without two-factor": [],
      "superadmin with two-factor": ALL("calcLead", "calcOwnerA", "calcSignedOut"),
      "superadmin without two-factor": [],
      "anonymous chat visitor": [],
      "view as client A": [],
    },
  },
  toolkit_items: {
    rows: {
      "Owner A": ALL("toolPublic", "toolLead", "toolClient"),
      "Member A": ALL("toolPublic", "toolLead", "toolClient"),
      "Owner B": ALL("toolPublic", "toolLead", "toolClient"),
      lead: ALL("toolPublic", "toolLead"),
      "Manager assigned to A": ALL("toolPublic", "toolLead", "toolClient", "toolDraft"),
      "Manager not assigned": ALL("toolPublic", "toolLead", "toolClient", "toolDraft"),
      "admin with two-factor": ALL("toolPublic", "toolLead", "toolClient", "toolDraft"),
      "admin without two-factor": [],
      "superadmin with two-factor": ALL("toolPublic", "toolLead", "toolClient", "toolDraft"),
      "superadmin without two-factor": [],
      "anonymous chat visitor": ALL("toolPublic"),
      "view as client A": ALL("toolPublic", "toolLead", "toolClient"),
    },
  },
  toolkit_clicks: {
    col: "page",
    rows: {
      "Owner A": [],
      "Member A": [],
      "Owner B": [],
      lead: [],
      "Manager assigned to A": ["click-a"],
      "Manager not assigned": [],
      "admin with two-factor": ["click-a", "click-signed-out"],
      "admin without two-factor": [],
      "superadmin with two-factor": ["click-a", "click-signed-out"],
      "superadmin without two-factor": [],
      "anonymous chat visitor": [],
      "view as client A": [],
    },
  },
  bookings: {
    rows: {
      "Owner A": ALL("bookingA"),
      "Member A": ALL("bookingA"),
      "Owner B": ALL("bookingB"),
      lead: ALL("bookingLead"),
      "Manager assigned to A": ALL("bookingA"),
      "Manager not assigned": ALL("bookingLead", "bookingB"), // owns L's deal; hosts B's session
      "admin with two-factor": ALL("bookingLead", "bookingA", "bookingB", "bookingNoOrg"),
      "admin without two-factor": [],
      "superadmin with two-factor": ALL("bookingLead", "bookingA", "bookingB", "bookingNoOrg"),
      "superadmin without two-factor": [],
      "anonymous chat visitor": [], // anonymous visitors touch only their chat and plan
      "view as client A": ALL("bookingA"),
    },
  },
  settings: {
    col: "key",
    rows: {
      "Owner A": [],
      "Member A": [],
      "Owner B": [],
      lead: [],
      "Manager assigned to A": ["approval_reminders", "billing", "booking_calendar", "newsletter", "orders", "referrals", "retention", "sales_tax_enabled"],
      "Manager not assigned": ["approval_reminders", "billing", "booking_calendar", "newsletter", "orders", "referrals", "retention", "sales_tax_enabled"],
      "admin with two-factor": ["approval_reminders", "billing", "booking_calendar", "newsletter", "orders", "referrals", "retention", "sales_tax_enabled"],
      "admin without two-factor": [],
      "superadmin with two-factor": ["approval_reminders", "billing", "booking_calendar", "newsletter", "orders", "referrals", "retention", "sales_tax_enabled"],
      "superadmin without two-factor": [],
      "anonymous chat visitor": [],
      "view as client A": [],
    },
  },
};

describe.skipIf(!ADMIN_URL)("leads, CRM, email capture, toolkit and bookings", () => {
  beforeAll(async () => {
    await h.setup();
    // Sample rows, written as the database owner.
    await h.db.query(`
      insert into auth.users (id, email) values ('${ANON1}', null), ('${ANON2}', null);

      insert into public.intake_sessions (id, user_id, org_id, status, email, email_confirmed_at, budget_range) values
        ('${R.intakeLead}', '${U.lead}', '${ORG.L}', 'finished', 'lead@example.test', now(), '[300000,600000]'),
        ('${R.intakeOwnerA}', '${U.ownerA}', '${ORG.A}', 'finished', 'ownera@example.test', now(), null),
        ('${R.intakeAnon1}', '${ANON1}', null, 'in_progress', null, null, null),
        ('${R.intakeAnon2}', '${ANON2}', null, 'in_progress', null, null, null);

      insert into public.live_plans (id, user_id, org_id, intake_session_id, recommendations, alternatives) values
        ('${R.planLead}', '${U.lead}', '${ORG.L}', '${R.intakeLead}',
         '[{"offer": "ai_fibers", "reason": "Built for you"}]',
         '[{"offer": "mcc_starter", "reason": "Costs less"}, {"offer": "custom_software", "reason": "Later"}]'),
        ('${R.planA}', '${U.ownerA}', '${ORG.A}', '${R.intakeOwnerA}', '[{"offer": "mcc_full", "reason": "x"}]', '[]'),
        ('${R.planAnon1}', '${ANON1}', null, '${R.intakeAnon1}', '[{"offer": "ai_fibers", "reason": "x"}]', '[]');

      insert into public.lead_briefs (id, org_id, intake_session_id, version, brief, model, prompt_version) values
        ('${R.briefLead}', '${ORG.L}', '${R.intakeLead}', 1, '{"ai_read": "Price-sensitive"}', 'test-model', 'v1'),
        ('${R.briefA}', '${ORG.A}', '${R.intakeOwnerA}', 1, '{"ai_read": "Wants speed"}', 'test-model', 'v1');

      insert into public.deals (id, org_id, stage_id, kind, title, source, owner_id) values
        ('${R.dealLeadByM2}', '${ORG.L}', (select id from public.pipeline_stages where key = 'new_lead'),
         'lead', 'Lead Co', 'site_chat', '${U.manager2}'),
        ('${R.dealAByM1}', '${ORG.A}', (select id from public.pipeline_stages where key = 'new_lead'),
         'upsell', 'Client A care plan', 'manual', '${U.manager1}'),
        ('${R.dealAByAdmin}', '${ORG.A}', (select id from public.pipeline_stages where key = 'quote_sent'),
         'upsell', 'Client A AI Fiber', 'new_work_request', '${U.admin}'),
        ('${R.dealBByAdmin}', '${ORG.B}', (select id from public.pipeline_stages where key = 'quote_sent'),
         'upsell', 'Client B AI Fiber', 'new_work_request', '${U.admin}');
      insert into public.crm_activities (deal_id, org_id, kind, body, author_id)
        select id, org_id, 'note', 'First note', null from public.deals;

      insert into public.subscribers (id, email, source, consent_version, consented_at, consent_ip) values
        ('${R.subscriber}', 'reader@example.test', 'live_plan', 'newsletter-v1', now(), '203.0.113.7');

      insert into public.calculator_results (id, user_id, org_id, email, inputs, annual_cost_cents) values
        ('${R.calcLead}', '${U.lead}', '${ORG.L}', 'lead@example.test', '{"hours_per_week": 10}', 3900000),
        ('${R.calcOwnerA}', '${U.ownerA}', '${ORG.A}', 'ownera@example.test', '{"hours_per_week": 5}', 1950000),
        ('${R.calcSignedOut}', null, null, 'visitor@example.test', '{"hours_per_week": 2}', 780000);

      insert into public.toolkit_items (id, slug, title, kind, audience, published) values
        ('${R.toolPublic}', 'lead-reply-templates', 'Lead reply templates', 'template', 'public', true),
        ('${R.toolLead}', 'missed-call-text-back', 'Missed-call text-back', 'automation', 'lead', true),
        ('${R.toolClient}', 'client-playbook', 'Client playbook', 'template', 'client', true),
        ('${R.toolDraft}', 'draft-item', 'Not ready yet', 'tool_link', 'public', false);
      insert into public.toolkit_clicks (toolkit_item_id, user_id, org_id, page) values
        ('${R.toolPublic}', '${U.ownerA}', '${ORG.A}', 'click-a'),
        ('${R.toolPublic}', null, null, 'click-signed-out');

      insert into public.bookings (id, org_id, intake_session_id, booking_type, cal_booking_uid,
                                   starts_at, ends_at, attendee_name, attendee_email, host_id, status) values
        ('${R.bookingLead}', '${ORG.L}', '${R.intakeLead}', 'clarity_remote', 'cal-lead',
         now() + interval '2 days', now() + interval '2 days 1 hour', 'Lead Person', 'lead@example.test', '${U.super2}', 'held'),
        ('${R.bookingA}', '${ORG.A}', null, 'kickoff', 'cal-a',
         now() + interval '3 days', now() + interval '3 days 1 hour', 'Owner A', 'ownera@example.test', '${U.manager1}', 'confirmed'),
        ('${R.bookingB}', '${ORG.B}', null, 'clarity_onsite', 'cal-b',
         now() + interval '4 days', now() + interval '4 days 2 hours', 'Owner B', 'ownerb@example.test', '${U.manager2}', 'held'),
        ('${R.bookingNoOrg}', null, '${R.intakeAnon1}', 'clarity_remote', 'cal-no-org',
         now() + interval '5 days', now() + interval '5 days 1 hour', 'Visitor', 'visitor@example.test', '${U.super2}', 'held');
    `);
    // A committed view-as session: super1 viewing as client A.
    const { rows } = await h.db.query(
      `insert into public.impersonation_sessions (superadmin_id, superadmin_name, org_id, reason)
       values ('${U.super1}', 'Super One', '${ORG.A}', 'Checking the lead view for the client') returning id`,
    );
    viewAsSession = rows[0].id;
  });

  afterAll(() => h.teardown());

  describe("who reads what", () => {
    for (const [table, spec] of Object.entries(EXPECTED)) {
      describe(table, () => {
        for (const [label, c] of Object.entries(ROLES)) {
          it(`${label}`, async () => {
            expect(await seen(c, table, spec.col)).toEqual(spec.rows[label]);
          });
        }
        if (table !== "toolkit_items") {
          it("signed-out visitor gets nothing (refused outright)", async () => {
            expect(await as("anon", "aal1", (q) => fails(q(`select * from public.${table}`)))).toMatch(/permission denied/);
          });
        }
      });
    }

    it("a signed-out visitor reads only published public toolkit items", async () => {
      expect(await seen({ who: "anon", aal: "aal1" }, "toolkit_items")).toEqual(ALL("toolPublic"));
    });

    it("the other anonymous visitor sees only their own chat", async () => {
      const rows = await asAnonymousVisitor(ANON2, async (q) =>
        (await q("select id from public.intake_sessions")).map((r) => r.id));
      expect(rows).toEqual([R.intakeAnon2]);
    });
  });

  describe("server-only writes", () => {
    it("browsers cannot write chats, plans, briefs, bookings, calculator results, clicks or subscribers", async () => {
      const attempts = [
        `insert into public.intake_sessions (user_id) values ('${U.lead}')`,
        `update public.intake_sessions set status = 'finished'`,
        `update public.live_plans set picks = '["ai_fibers"]'`,
        `insert into public.lead_briefs (org_id, version, brief, model, prompt_version) values ('${ORG.L}', 2, '{}', 'm', 'v')`,
        `update public.bookings set status = 'confirmed'`,
        `insert into public.calculator_results (inputs, annual_cost_cents) values ('{}', 1)`,
        `insert into public.toolkit_clicks (toolkit_item_id) values ('${R.toolPublic}')`,
        `insert into public.subscribers (email, source, consent_version, consented_at) values ('x@example.test', 'portal', 'v1', now())`,
      ];
      for (const sql of attempts) {
        expect(await as("lead", "aal1", (q) => fails(q(sql)))).toMatch(/permission denied/);
        expect(await as("super1", "aal2", (q) => fails(q(sql)))).toMatch(/permission denied/);
      }
    });

    it("the server can save a chat answer, place a booking and write a brief", async () => {
      const ok = await as("server", "aal1", async (q) => {
        await q(`update public.intake_sessions set answers = '{"tools": "Gmail"}' where id = '${R.intakeAnon1}'`);
        await q(`insert into public.bookings (booking_type, cal_booking_uid, starts_at, ends_at, attendee_name, attendee_email)
                 values ('clarity_remote', 'cal-new', now() + interval '1 day', now() + interval '1 day 1 hour', 'V', 'v@example.test')`);
        await q(`insert into public.lead_briefs (org_id, version, brief, model, prompt_version)
                 values ('${ORG.L}', 2, '{}', 'test-model', 'v2')`);
        return true;
      });
      expect(ok).toBe(true);
    });
  });

  describe("a visitor's own plan picks", () => {
    const save = (plan: string, picks: unknown) =>
      `select public.save_plan_picks('${plan}', '${JSON.stringify(picks)}'::jsonb)`;

    it("the lead saves their own picks", async () => {
      const picks = await as("lead", "aal1", async (q) => {
        await q(save(R.planLead, ["ai_fibers", "mcc_starter"]));
        return (await q(`select picks from public.live_plans where id = '${R.planLead}'`))[0].picks;
      });
      expect(picks).toEqual(["ai_fibers", "mcc_starter"]);
    });

    it("an anonymous visitor saves picks on their own plan", async () => {
      expect(await asAnonymousVisitor(ANON1, (q) => fails(q(save(R.planAnon1, ["ai_fibers"]))))).toBe(false);
    });

    it("nobody can save picks on someone else's plan", async () => {
      expect(await as("lead", "aal1", (q) => fails(q(save(R.planA, ["mcc_full"]))))).toMatch(/Not allowed/);
      expect(await as("memberA", "aal1", (q) => fails(q(save(R.planA, ["mcc_full"]))))).toMatch(/Not allowed/);
      expect(await asAnonymousVisitor(ANON2, (q) => fails(q(save(R.planAnon1, ["ai_fibers"]))))).toMatch(/Not allowed/);
      expect(await as("super1", "aal2", (q) => fails(q(save(R.planLead, ["ai_fibers"]))))).toMatch(/Not allowed/);
    });

    it("picks must be a list of different offers from the plan", async () => {
      const bad = [{ offer: "ai_fibers" }, ["not_in_plan"], ["ai_fibers", "ai_fibers"], [1], "ai_fibers"];
      for (const picks of bad) {
        expect(await as("lead", "aal1", (q) => fails(q(save(R.planLead, picks))))).toMatch(/Picks must be|only pick offers/);
      }
    });

    it("signed-out visitors cannot call it at all", async () => {
      expect(await as("anon", "aal1", (q) => fails(q(save(R.planLead, []))))).toMatch(/permission denied/);
    });

    it("saving picks writes an audit entry", async () => {
      const entry = await as("lead", "aal1", async (q) => {
        await q(save(R.planLead, ["ai_fibers"]));
        await q("reset role");
        return (await q("select action, actor_id, org_id from public.audit_log order by id desc limit 1"))[0];
      });
      expect(entry).toEqual({ action: "live_plans.update", actor_id: U.lead, org_id: ORG.L });
    });
  });

  describe("confirming or declining a held booking by hand", () => {
    const decide = (booking: string, decision: string) =>
      `select public.decide_held_booking('${booking}', '${decision}')`;

    it("the deal's owner confirms it, and that writes an audit entry", async () => {
      const result = await as("manager2", "aal2", async (q) => {
        await q(decide(R.bookingLead, "confirm"));
        const row = (await q(`select status, decided_by from public.bookings where id = '${R.bookingLead}'`))[0];
        await q("reset role");
        const log = (await q("select action, actor_id, org_id, target_id from public.audit_log where action like 'bookings.%' order by id desc limit 1"))[0];
        return { row, log };
      });
      expect(result.row).toEqual({ status: "confirmed", decided_by: U.manager2 });
      expect(result.log).toEqual({ action: "bookings.confirm", actor_id: U.manager2, org_id: ORG.L, target_id: R.bookingLead });
    });

    it("an admin declines it, which releases the time", async () => {
      const status = await as("admin", "aal2", async (q) => {
        await q(decide(R.bookingB, "decline"));
        return (await q(`select status from public.bookings where id = '${R.bookingB}'`))[0].status;
      });
      expect(status).toBe("released");
    });

    it("only admins decide a booking that has no organization yet", async () => {
      expect(await as("admin", "aal2", (q) => fails(q(decide(R.bookingNoOrg, "confirm"))))).toBe(false);
      expect(await as("manager1", "aal2", (q) => fails(q(decide(R.bookingNoOrg, "confirm"))))).toMatch(/Not allowed/);
    });

    it("nobody without crm.manage for that lead can decide it", async () => {
      const refused: Case[] = [
        { who: "lead", aal: "aal1" }, // their own booking
        { who: "ownerB", aal: "aal1" },
        { who: "manager1", aal: "aal2" }, // not assigned to the lead, no deal
        { who: "admin", aal: "aal1" }, // no two-factor
        { who: "super1", aal: "aal1" },
        { who: "viewAs", aal: "aal2" },
        { who: "anon1", aal: "aal1" },
      ];
      for (const c of refused) {
        expect(await run(c, (q) => fails(q(decide(R.bookingLead, "confirm"))))).toMatch(/Not allowed|Read-only/);
      }
      expect(await as("anon", "aal1", (q) => fails(q(decide(R.bookingLead, "confirm"))))).toMatch(/permission denied/);
    });

    it("a personal denial of crm.manage wins", async () => {
      const deny = `insert into public.permission_overrides (user_id, permission_key, effect)
                    values ('${U.manager2}', 'crm.manage', 'deny')`;
      expect(await as("manager2", "aal2", (q) => fails(q(decide(R.bookingLead, "confirm"))), deny)).toMatch(/Not allowed/);
    });

    it("a booking that is not held cannot be decided", async () => {
      expect(await as("admin", "aal2", (q) => fails(q(decide(R.bookingA, "decline"))))).toMatch(/Only a held booking/);
      expect(await as("admin", "aal2", (q) => fails(q(decide(R.bookingLead, "maybe"))))).toMatch(/confirm or decline/);
    });
  });

  describe("working the pipeline", () => {
    const newDeal = (org: string, owner: string) =>
      `insert into public.deals (org_id, stage_id, title, source, owner_id)
       values ('${org}', (select id from public.pipeline_stages where key = 'new_lead'), 'New', 'manual', '${owner}')`;

    it("a manager adds deals only for clients assigned to them", async () => {
      expect(await as("manager1", "aal2", (q) => fails(q(newDeal(ORG.A, U.manager1))))).toBe(false);
      expect(await as("manager2", "aal2", (q) => fails(q(newDeal(ORG.B, U.manager2))))).toMatch(/row-level security/);
      expect(await as("manager1", "aal1", (q) => fails(q(newDeal(ORG.A, U.manager1))))).toMatch(/row-level security/);
    });

    it("clients and leads cannot add or change deals", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q(newDeal(ORG.A, U.manager1))))).toMatch(/row-level security|another team member/);
      expect(await as("lead", "aal1", (q) => q(`update public.deals set title = 'x' returning id`))).toEqual([]);
    });

    it("only an admin gives a deal to someone else", async () => {
      expect(await as("manager1", "aal2", (q) => fails(q(newDeal(ORG.A, U.manager2))))).toMatch(/another team member/);
      expect(await as("admin", "aal2", (q) => fails(q(newDeal(ORG.A, U.manager2))))).toBe(false);
    });

    it("an unassigned manager cannot change a deal owned by someone else", async () => {
      const rows = await as("manager2", "aal2", (q) =>
        q(`update public.deals set title = 'x' where id = '${R.dealBByAdmin}' returning id`));
      expect(rows).toEqual([]);
    });

    it("the owner moves their deal, and the move is logged as an activity", async () => {
      const log = await as("manager2", "aal2", async (q) => {
        await q(`update public.deals set stage_id = (select id from public.pipeline_stages where key = 'session_booked')
                  where id = '${R.dealLeadByM2}'`);
        return q(`select kind, author_id from public.crm_activities where deal_id = '${R.dealLeadByM2}' and kind = 'stage_change'`);
      });
      expect(log).toEqual([{ kind: "stage_change", author_id: U.manager2 }]);
    });

    it("a deal never moves to another company", async () => {
      expect(await as("manager2", "aal2", (q) =>
        fails(q(`update public.deals set org_id = '${ORG.B}' where id = '${R.dealLeadByM2}'`)))).toMatch(/another organization/);
    });

    it("notes go on visible deals only, under the writer's own name", async () => {
      const note = (deal: string, org: string, author: string, kind = "note") =>
        `insert into public.crm_activities (deal_id, org_id, kind, body, author_id)
         values ('${deal}', '${org}', '${kind}', 'Called them', '${author}')`;
      expect(await as("manager2", "aal2", (q) => fails(q(note(R.dealLeadByM2, ORG.L, U.manager2))))).toBe(false);
      expect(await as("manager2", "aal2", (q) => fails(q(note(R.dealBByAdmin, ORG.B, U.manager2))))).toMatch(/row-level security/);
      expect(await as("manager2", "aal2", (q) => fails(q(note(R.dealLeadByM2, ORG.L, U.admin))))).toMatch(/row-level security/);
      expect(await as("manager2", "aal2", (q) => fails(q(note(R.dealLeadByM2, ORG.L, U.manager2, "stage_change"))))).toMatch(/row-level security/);
      // The org on a note must match its deal.
      expect(await as("manager2", "aal2", (q) => fails(q(note(R.dealLeadByM2, ORG.B, U.manager2))))).toMatch(/foreign key/);
    });

    it("only settings.manage changes the columns and the settings", async () => {
      const rename = "update public.pipeline_stages set name = 'Fresh lead' where key = 'new_lead' returning key";
      const timing = `update public.settings set value = '{"email_after_days": 2, "text_after_days": 3, "manager_task_after_days": 5}'
                      where key = 'approval_reminders' returning key`;
      for (const sql of [rename, timing]) {
        expect(await as("manager1", "aal2", (q) => q(sql))).toEqual([]);
        expect(await as("admin", "aal1", (q) => q(sql))).toEqual([]);
        expect((await as("admin", "aal2", (q) => q(sql))).length).toBe(1);
      }
    });

    it("the default columns and reminder timing are in place", async () => {
      const { rows } = await h.db.query("select key, outcome from public.pipeline_stages order by position");
      expect(rows.map((r) => r.key)).toEqual(["new_lead", "session_booked", "session_done", "quote_sent", "won", "lost"]);
      expect(rows.filter((r) => r.outcome !== "open")).toEqual([{ key: "won", outcome: "won" }, { key: "lost", outcome: "lost" }]);
      const s = (await h.db.query("select value from public.settings where key = 'approval_reminders'")).rows[0].value;
      expect(s).toEqual({ email_after_days: 1, text_after_days: 3, manager_task_after_days: 5 });
    });
  });

  describe("content", () => {
    const addItem = `insert into public.toolkit_items (slug, title, kind) values ('new-item', 'New', 'template')`;

    it("only content.manage adds toolkit items", async () => {
      expect(await as("admin", "aal2", (q) => fails(q(addItem)))).toBe(false);
      expect(await as("manager1", "aal2", (q) => fails(q(addItem)))).toMatch(/row-level security/);
      expect(await as("ownerA", "aal1", (q) => fails(q(addItem)))).toMatch(/row-level security/);
      expect(await as("anon", "aal1", (q) => fails(q(addItem)))).toMatch(/permission denied/);
    });

    it("content.manage marks an unsubscribe; nobody else can", async () => {
      const unsub = `update public.subscribers set status = 'unsubscribed', unsubscribed_at = now() returning id`;
      expect(await as("manager1", "aal2", (q) => q(unsub))).toEqual([]);
      expect(await as("super1", "aal2", (q) => q(unsub))).toEqual([{ id: R.subscriber }]);
    });
  });

  describe("view as client is read-only here too", () => {
    it("refuses every change while viewing", async () => {
      const v: Case = { who: "viewAs", aal: "aal2" };
      expect(await run(v, (q) => fails(q(`select public.save_plan_picks('${R.planA}', '[]')`)))).toMatch(/Read-only/);
      expect(await run(v, (q) => fails(q(`insert into public.toolkit_items (slug, title, kind) values ('x', 'x', 'template')`)))).toMatch(/row-level security/);
      expect(await run(v, (q) => q(`update public.settings set value = '{}' returning key`))).toEqual([]);
    });
  });
});
