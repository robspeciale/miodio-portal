// Database tests for the ops dashboard functions (migration
// 20261213101000_ops_dashboard.sql): who may call each one, that the sums
// only use rows the caller may read, and that the numbers add up.
//
// The clock is fixed at Wednesday 16 December 2026, 12:00 in New York
// (17:00 UTC). So "this week" is Mon 14 Dec to Sun 20 Dec, "this month" is
// December and "last month to date" runs to 16 November, 12:00 New York.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query, type User } from "./harness";

const h = createHarness("portal_test_ops_dashboard");
const as = h.as;
const NOW = "2026-12-16T17:00:00Z";

const id = (n: number) => `e3000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AP = { overdue: id(1), fresh: id(2), pastDue: id(3), approved: id(4) };
const INV = { failed: id(11), recovered: id(12), paid: id(13) };
const QUOTE = { draft: id(21), ai: id(22) };
const SUB = { renews: id(31), later: id(32), trial: id(33), unpriced: id(34) };
const BOOK = { thisWeek: id(41), nextWeek: id(42), cancelled: id(43), unlinked: id(44) };

// Sample rows, written as the database owner.
const seed = `
  insert into public.approval_items (id, org_id, title, status, current_version, due_date, created_at) values
    ('${AP.overdue}',  '${ORG.A}', 'Homepage copy', 'waiting',  1, null,         '2026-12-01T12:00:00Z'),
    ('${AP.fresh}',    '${ORG.A}', 'Logo',          'waiting',  1, null,         '2026-12-01T12:00:00Z'),
    ('${AP.pastDue}',  '${ORG.B}', 'Price sheet',   'waiting',  1, '2026-12-10', '2026-12-01T12:00:00Z'),
    ('${AP.approved}', '${ORG.A}', 'Old banner',    'approved', 1, null,         '2026-11-01T12:00:00Z');
  insert into public.approval_versions (org_id, item_id, version, content, created_at) values
    ('${ORG.A}', '${AP.overdue}',  1, 'v1', '2026-12-08T12:00:00Z'),   -- 8 days: overdue (5-day rule)
    ('${ORG.A}', '${AP.fresh}',    1, 'v1', '2026-12-15T12:00:00Z'),   -- 1 day: not yet
    ('${ORG.B}', '${AP.pastDue}',  1, 'v1', '2026-12-15T12:00:00Z'),   -- 1 day, but its due date passed
    ('${ORG.A}', '${AP.approved}', 1, 'v1', '2026-11-01T12:00:00Z');

  insert into public.invoices (id, org_id, stripe_invoice_id, number, status, total_cents, amount_due_cents) values
    ('${INV.failed}',    '${ORG.A}', 'in_ops1', 'INV-1', 'open', 30000, 30000),
    ('${INV.recovered}', '${ORG.B}', 'in_ops2', 'INV-2', 'open', 20000, 20000),
    ('${INV.paid}',      '${ORG.B}', 'in_ops3', 'INV-3', 'paid', 50000, 0);
  insert into public.payments (org_id, invoice_id, kind, status, method, amount_cents, stripe_payment_intent_id,
                               stripe_refund_id, stripe_dispute_id, stripe_event_id, created_at) values
    -- Needs attention: INV-1's only attempt failed; INV-2 failed, then a newer attempt is on its way.
    ('${ORG.A}', '${INV.failed}',    'payment', 'failed',     'card', 30000, 'pi_1', null, null, 'evt_o1', '2026-12-14T12:00:00Z'),
    ('${ORG.B}', '${INV.recovered}', 'payment', 'failed',     'card', 20000, 'pi_2', null, null, 'evt_o2', '2026-12-10T12:00:00Z'),
    ('${ORG.B}', '${INV.recovered}', 'payment', 'processing', 'us_bank_account', 20000, 'pi_2b', null, null, 'evt_o3', '2026-12-11T12:00:00Z'),
    -- December: 20000 recorded twice for one payment intent (counts once), 5000 offline,
    -- a 3000 refund recorded twice (counts once). A payment after "now" is not counted.
    ('${ORG.B}', '${INV.paid}', 'payment', 'succeeded', 'card', 20000, 'pi_3', null, null, 'evt_o4', '2026-12-12T12:00:00Z'),
    ('${ORG.B}', '${INV.paid}', 'payment', 'succeeded', 'card', 20000, 'pi_3', null, null, 'evt_o5', '2026-12-12T12:00:05Z'),
    ('${ORG.A}', null,          'offline', 'succeeded', 'offline', 5000, null, null, null, 'evt_o6', '2026-12-02T12:00:00Z'),
    ('${ORG.B}', '${INV.paid}', 'refund',  'succeeded', 'card', 3000, 'pi_3', 're_1', null, 'evt_o7', '2026-12-05T12:00:00Z'),
    ('${ORG.B}', '${INV.paid}', 'refund',  'succeeded', 'card', 3000, 'pi_3', 're_1', null, 'evt_o8', '2026-12-05T12:00:09Z'),
    ('${ORG.B}', '${INV.paid}', 'refund',  'pending',   'card', 999,  'pi_3', 're_2', null, 'evt_o9', '2026-12-06T12:00:00Z'),
    ('${ORG.A}', null,          'offline', 'succeeded', 'offline', 777, null, null, null, 'evt_o10', '2026-12-20T12:00:00Z'),
    -- November: 40000 before the 16th, 10000 after; a lost dispute of 2000 on the 12th.
    ('${ORG.B}', '${INV.paid}', 'payment', 'succeeded', 'card', 40000, 'pi_4', null, null, 'evt_o11', '2026-11-10T12:00:00Z'),
    ('${ORG.B}', '${INV.paid}', 'payment', 'succeeded', 'card', 10000, 'pi_5', null, null, 'evt_o12', '2026-11-20T12:00:00Z'),
    ('${ORG.B}', '${INV.paid}', 'dispute', 'lost',      'card', 2000,  'pi_4', null, 'dp_1', 'evt_o13', '2026-11-12T12:00:00Z'),
    -- October: outside both months.
    ('${ORG.B}', '${INV.paid}', 'payment', 'succeeded', 'card', 88800, 'pi_6', null, null, 'evt_o14', '2026-10-31T12:00:00Z');

  insert into public.quotes (id, org_id, status, title, created_at) values
    ('${QUOTE.draft}', '${ORG.A}', 'draft',    'Website build', '2026-12-13T12:00:00Z'),
    ('${QUOTE.ai}',    '${ORG.B}', 'ai_draft', 'AI Fiber',      '2026-12-15T12:00:00Z');

  insert into public.offers (key, name, offer_type, pricing, list_price_cents, billing_interval, active) values
    ('test_care', 'Test care plan', 'care_plan', 'listed', 20000, 'month', true);
  insert into public.subscriptions (id, org_id, offer_id, stripe_subscription_id, status, current_period_end, cancel_at_period_end) values
    ('${SUB.renews}',   '${ORG.A}', (select id from public.offers where key = 'test_care'), 'sub_o1', 'active',   '2026-12-20T12:00:00Z', false),
    ('${SUB.later}',    '${ORG.B}', (select id from public.offers where key = 'test_care'), 'sub_o2', 'past_due', '2027-01-20T12:00:00Z', false),
    ('${SUB.trial}',    '${ORG.B}', (select id from public.offers where key = 'test_care'), 'sub_o3', 'trialing', '2026-12-25T12:00:00Z', true),
    ('${SUB.unpriced}', '${ORG.A}', null,                                                    'sub_o4', 'active',   null,                   false);

  insert into public.deals (org_id, stage_id, kind, title, value_cents, value_kind, source, owner_id, closed_at) values
    ('${ORG.L}', (select id from public.pipeline_stages where key = 'new_lead'),   'lead',   'Lead Co',   150000, 'listed', 'site_chat', '${U.manager1}', null),
    ('${ORG.A}', (select id from public.pipeline_stages where key = 'quote_sent'), 'upsell', 'More bots', null,   null,     'manual',    '${U.manager1}', null),
    ('${ORG.B}', (select id from public.pipeline_stages where key = 'won'),        'upsell', 'Care plan', 100000, 'entered', 'manual',   '${U.admin}',    '2026-12-03T12:00:00Z'),
    ('${ORG.B}', (select id from public.pipeline_stages where key = 'lost'),       'upsell', 'Old idea',  5000,   'entered', 'manual',   '${U.admin}',    '2026-11-03T12:00:00Z');

  insert into public.bookings (id, org_id, booking_type, cal_booking_uid, starts_at, ends_at, attendee_name, attendee_email, host_id, host_name, status) values
    ('${BOOK.thisWeek}',  '${ORG.L}', 'clarity_remote', 'cal_o1', '2026-12-17T15:00:00Z', '2026-12-17T16:30:00Z', 'Lena Lead', 'lena@example.test', '${U.manager1}', null, 'confirmed'),
    ('${BOOK.nextWeek}',  '${ORG.A}', 'kickoff',        'cal_o2', '2026-12-22T15:00:00Z', '2026-12-22T16:00:00Z', 'Ann Owner', 'ann@example.test',  '${U.admin}',    null, 'confirmed'),
    ('${BOOK.cancelled}', '${ORG.A}', 'kickoff',        'cal_o3', '2026-12-15T15:00:00Z', '2026-12-15T16:00:00Z', 'Ann Owner', 'ann@example.test',  '${U.manager1}', null, 'cancelled'),
    ('${BOOK.unlinked}',  null,       'clarity_remote', 'cal_o4', '2026-12-18T15:00:00Z', '2026-12-18T16:30:00Z', 'New Person', 'new@example.test', null, 'Cal Host', 'held');
`;

const OPS_CALLS: Record<string, string> = {
  attention: `select * from public.ops_attention('${NOW}')`,
  money: `select * from public.ops_money('${NOW}')`,
  renewals: `select * from public.ops_renewals('${NOW}')`,
  pipeline: `select * from public.ops_pipeline('${NOW}')`,
  sessions: `select * from public.ops_sessions('${NOW}')`,
};

const attention = (q: Query) =>
  q(`select kind, id::text, org_name, title, amount_cents::int as amount, days from public.ops_attention('${NOW}')`);
const workload = (q: Query) =>
  q(`select name, role, clients, open_deals, open_deal_cents::int as value, waiting_approvals as waiting,
            overdue_approvals as overdue, sessions_this_week as sessions from public.ops_workload('${NOW}')`);

describe.skipIf(!ADMIN_URL)("ops dashboard", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  });
  afterAll(() => h.teardown());

  describe("who may call it (ops.view: admins and superadmins after two-factor)", () => {
    it("admins and superadmins, after two-factor, call every ops function", async () => {
      for (const user of ["admin", "super1"] as User[]) {
        for (const sql of Object.values(OPS_CALLS)) expect(await as(user, "aal2", (q) => fails(q(sql)))).toBe(false);
      }
    });

    it("everyone else is refused, never shown zeros: managers, clients, leads, no two-factor", async () => {
      const refused: [User, "aal1" | "aal2"][] = [
        ["admin", "aal1"], ["super1", "aal1"], ["manager1", "aal2"], ["manager2", "aal2"],
        ["ownerA", "aal1"], ["memberA", "aal2"], ["ownerB", "aal1"], ["lead", "aal1"],
      ];
      for (const [user, aal] of refused) {
        for (const sql of Object.values(OPS_CALLS)) expect(await as(user, aal, (q) => fails(q(sql)))).toMatch(/Not allowed/);
      }
    });

    it("signed-out visitors and the server's secret key cannot run them at all", async () => {
      for (const user of ["anon", "server"] as User[]) {
        for (const sql of [...Object.values(OPS_CALLS), `select * from public.ops_workload('${NOW}')`]) {
          expect(await as(user, "aal1", (q) => fails(q(sql)))).toMatch(/permission denied/);
        }
      }
    });

    it("a superadmin viewing the portal as a client is refused", async () => {
      const session = id(90);
      const setup = `insert into public.impersonation_sessions (id, superadmin_id, superadmin_name, org_id, reason)
                     values ('${session}', '${U.super1}', 'Super One', '${ORG.A}', 'Checking what the client sees')`;
      const err = await as("super1", "aal2", (q) => fails(q(OPS_CALLS.money)), setup, { "x-view-as": session });
      expect(err).toMatch(/Not allowed/);
      expect(await as("super1", "aal2", (q) => fails(q(`select * from public.ops_workload('${NOW}')`)), setup,
        { "x-view-as": session })).toMatch(/Not allowed/);
    });
  });

  describe("manager workload", () => {
    it("an admin sees every manager, plus their own row", async () => {
      expect(await as("admin", "aal2", workload)).toEqual([
        { name: "Admin", role: "admin", clients: 0, open_deals: 0, value: 0, waiting: 0, overdue: 0, sessions: 0 },
        { name: "Manager One", role: "manager", clients: 1, open_deals: 2, value: 150000, waiting: 2, overdue: 1, sessions: 1 },
        { name: "Manager Two", role: "manager", clients: 0, open_deals: 0, value: 0, waiting: 0, overdue: 0, sessions: 0 },
      ]);
    });

    it("a manager sees only their own workload", async () => {
      expect(await as("manager1", "aal2", workload)).toEqual([
        { name: "Manager One", role: "manager", clients: 1, open_deals: 2, value: 150000, waiting: 2, overdue: 1, sessions: 1 },
      ]);
      expect(await as("manager2", "aal2", workload)).toEqual([
        { name: "Manager Two", role: "manager", clients: 0, open_deals: 0, value: 0, waiting: 0, overdue: 0, sessions: 0 },
      ]);
    });

    it("clients, leads and team members without two-factor get nothing", async () => {
      for (const [user, aal] of [["ownerA", "aal2"], ["memberA", "aal1"], ["lead", "aal1"], ["manager1", "aal1"], ["admin", "aal1"]] as [User, "aal1" | "aal2"][]) {
        expect(await as(user, aal, (q) => fails(workload(q)))).toMatch(/Not allowed/);
      }
    });
  });

  describe("the numbers (as an admin)", () => {
    it("needs attention: overdue approvals, failed payments and quotes waiting, oldest first", async () => {
      expect(await as("admin", "aal2", attention)).toEqual([
        { kind: "overdue_approval", id: AP.overdue, org_name: "Client A", title: "Homepage copy", amount: null, days: 8 },
        { kind: "quote_waiting", id: QUOTE.draft, org_name: "Client A", title: "Website build", amount: 0, days: 3 },
        { kind: "failed_payment", id: INV.failed, org_name: "Client A", title: "INV-1", amount: 30000, days: 2 },
        { kind: "overdue_approval", id: AP.pastDue, org_name: "Client B", title: "Price sheet", amount: null, days: 1 },
        { kind: "quote_waiting", id: QUOTE.ai, org_name: "Client B", title: "AI Fiber", amount: 0, days: 1 },
      ]);
    });

    it("the overdue rule follows the approval_reminders setting", async () => {
      const setup = `update public.settings set value = jsonb_set(value, '{manager_task_after_days}', '1') where key = 'approval_reminders'`;
      const rows = await as("admin", "aal2", attention, setup);
      expect(rows.filter((r) => r.kind === "overdue_approval").map((r) => r.id)).toEqual([AP.overdue, AP.fresh, AP.pastDue]);
    });

    it("recurring revenue and money collected", async () => {
      const [money] = await as("admin", "aal2", (q) =>
        q(`select mrr_cents::int as mrr, paying_plans, trialing_plans, unpriced_plans,
                  collected_this_month::int as c_this, returned_this_month::int as r_this,
                  collected_last_month::int as c_last, returned_last_month::int as r_last,
                  collected_last_to_date::int as c_ltd, returned_last_to_date::int as r_ltd
             from public.ops_money('${NOW}')`));
      expect(money).toEqual({
        mrr: 40000, paying_plans: 2, trialing_plans: 1, unpriced_plans: 1,
        c_this: 25000, r_this: 3000, c_last: 50000, r_last: 2000, c_ltd: 40000, r_ltd: 2000,
      });
    });

    it("renewals in the next 14 days, with a cancelled plan marked as ending", async () => {
      const rows = await as("admin", "aal2", (q) =>
        q(`select id::text, org_name, plan_name, amount_cents::int as amount, status, ending from public.ops_renewals('${NOW}')`));
      expect(rows).toEqual([
        { id: SUB.renews, org_name: "Client A", plan_name: "Test care plan", amount: 20000, status: "active", ending: false },
        { id: SUB.trial, org_name: "Client B", plan_name: "Test care plan", amount: 20000, status: "trialing", ending: true },
      ]);
      expect(await as("admin", "aal2", (q) => fails(q(`select * from public.ops_renewals('${NOW}', 0)`)))).toMatch(/between 1 and 90/);
    });

    it("pipeline: every column in order; won and lost count only this month", async () => {
      const rows = await as("admin", "aal2", (q) =>
        q(`select key, deals, value_cents::int as value, unpriced from public.ops_pipeline('${NOW}')`));
      expect(rows).toEqual([
        { key: "new_lead", deals: 1, value: 150000, unpriced: 0 },
        { key: "session_booked", deals: 0, value: 0, unpriced: 0 },
        { key: "session_done", deals: 0, value: 0, unpriced: 0 },
        { key: "quote_sent", deals: 1, value: 0, unpriced: 1 },
        { key: "won", deals: 1, value: 100000, unpriced: 0 },
        { key: "lost", deals: 0, value: 0, unpriced: 0 },
      ]);
    });

    it("this week's sessions and calls: held and confirmed, Monday to Sunday", async () => {
      const rows = await as("admin", "aal2", (q) =>
        q(`select id::text, org_name, attendee_name, host_name, status from public.ops_sessions('${NOW}')`));
      expect(rows).toEqual([
        { id: BOOK.thisWeek, org_name: "Lead Co", attendee_name: "Lena Lead", host_name: "Manager One", status: "confirmed" },
        { id: BOOK.unlinked, org_name: null, attendee_name: "New Person", host_name: "Cal Host", status: "held" },
      ]);
    });
  });

  describe("row-level security still decides what is counted (security invoker)", () => {
    // A per-person grant of ops.view to a manager: the functions now answer,
    // but only with rows that manager may read (client A and their own lead).
    const grant = `insert into public.permission_overrides (user_id, permission_key, effect)
                   values ('${U.manager1}', 'ops.view', 'grant')`;

    it("a manager granted ops.view sees only their own clients' rows", async () => {
      const rows = await as("manager1", "aal2", attention, grant);
      expect(rows.map((r) => r.org_name)).toEqual(["Client A", "Client A", "Client A"]);
      const [money] = await as("manager1", "aal2", (q) =>
        q(`select mrr_cents::int as mrr, collected_this_month::int as c from public.ops_money('${NOW}')`), grant);
      expect(money).toEqual({ mrr: 20000, c: 5000 });
    });

    it("a personal denial of ops.view shuts an admin out", async () => {
      const deny = `insert into public.permission_overrides (user_id, permission_key, effect)
                    values ('${U.admin}', 'ops.view', 'deny')`;
      expect(await as("admin", "aal2", (q) => fails(q(OPS_CALLS.money)), deny)).toMatch(/Not allowed/);
    });
  });
});
