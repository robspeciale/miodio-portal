// Database security tests for the pipeline board
// (migration 20261213100000_pipeline_board.sql, on top of the stage 1 CRM
// tables in 20261208000500_leads_crm_capture.sql).
//
// What we check, as each sample account (tests/db/harness.ts):
//   * who sees which cards: admins every deal, a manager only their own
//     (assigned companies and deals they own), clients and leads nothing;
//   * moving a card: allowed only on visible deals, records the move in the
//     deal's log and the audit log, keeps "time in column" and closed_at right,
//     and needs a reason for won or lost;
//   * owners: a manager can only take a deal, an admin can give it to anyone;
//   * editing the columns: settings.manage only, keys are fixed, the two
//     columns the portal relies on cannot be deleted, and moving a column
//     left or right swaps two positions.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails } from "./harness";

const h = createHarness("portal_test_pipeline");
const as = h.as;

// Fixed ids for the sample deals.
const id = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const D = {
  leadByM2: id(1),   // the lead company, owned by manager 2 (who is assigned to nobody)
  aByM1: id(2),      // client A (assigned to manager 1), owned by manager 1
  aUnowned: id(3),   // client A, no owner yet
  bByAdmin: id(4),   // client B, owned by the admin (no manager sees it)
};

// A stage's id, by key, as a SQL expression.
const stage = (key: string) => `(select id from public.pipeline_stages where key = '${key}')`;
const ids = (rows: Record<string, unknown>[]) => rows.map((r) => r.id as string).sort();

describe.skipIf(!ADMIN_URL)("pipeline board", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(`
      insert into public.deals (id, org_id, stage_id, kind, title, source, owner_id, value_cents, value_kind) values
        ('${D.leadByM2}', '${ORG.L}', ${stage("new_lead")}, 'lead', 'Lead Co', 'site_chat', '${U.manager2}', null, null),
        ('${D.aByM1}', '${ORG.A}', ${stage("session_booked")}, 'upsell', 'A care plan', 'manual', '${U.manager1}', 49900, 'listed'),
        ('${D.aUnowned}', '${ORG.A}', ${stage("new_lead")}, 'upsell', 'A new fiber', 'referral', null, null, null),
        ('${D.bByAdmin}', '${ORG.B}', ${stage("quote_sent")}, 'upsell', 'B fiber', 'signup', '${U.admin}', 1200000, 'entered');
    `);
  });
  afterAll(() => h.teardown());

  describe("who sees which cards", () => {
    const all = "select id from public.deals";

    it("admins and superadmins see every deal", async () => {
      expect(ids(await as("admin", "aal2", (q) => q(all)))).toEqual(Object.values(D).sort());
      expect(ids(await as("super1", "aal2", (q) => q(all)))).toEqual(Object.values(D).sort());
    });

    it("a manager sees only their own leads", async () => {
      // Manager 1: the deals of client A (assigned to them).
      expect(ids(await as("manager1", "aal2", (q) => q(all)))).toEqual([D.aByM1, D.aUnowned].sort());
      // Manager 2: assigned to nobody, sees only the deal they own.
      expect(ids(await as("manager2", "aal2", (q) => q(all)))).toEqual([D.leadByM2]);
    });

    it("nobody on the team sees a card before two-factor", async () => {
      expect(await as("admin", "aal1", (q) => q(all))).toEqual([]);
    });

    it("clients and leads see no card, no column and no log", async () => {
      for (const user of ["ownerA", "memberA", "ownerB", "lead"] as const) {
        expect(await as(user, "aal1", (q) => q(all))).toEqual([]);
        expect(await as(user, "aal1", (q) => q("select id from public.pipeline_stages"))).toEqual([]);
        expect(await as(user, "aal1", (q) => q("select id from public.crm_activities"))).toEqual([]);
      }
      expect(await as("anon", "aal1", (q) => fails(q(all)))).toMatch(/permission denied/);
    });
  });

  describe("moving a card", () => {
    it("moves a visible deal, logs it and resets the time in the column", async () => {
      const rows = await as("manager1", "aal2", async (q) => {
        await q(`update public.deals set stage_entered_at = now() - interval '9 days' where id = '${D.aByM1}'`);
        const moved = await q(`update public.deals set stage_id = ${stage("session_done")}
                               where id = '${D.aByM1}' returning stage_entered_at > now() - interval '1 minute' as fresh`);
        const log = await q(`select kind, author_id, body, from_stage_id = ${stage("session_booked")} as from_ok,
                               to_stage_id = ${stage("session_done")} as to_ok
                             from public.crm_activities where deal_id = '${D.aByM1}'`);
        return { moved, log };
      });
      expect(rows.moved).toEqual([{ fresh: true }]);
      expect(rows.log).toEqual([{ kind: "stage_change", author_id: U.manager1, body: null, from_ok: true, to_ok: true }]);
    });

    it("every move lands in the audit log, without the reason's words", async () => {
      const entries = await as("admin", "aal2", async (q) => {
        await q(`update public.deals set stage_id = ${stage("lost")}, close_reason = 'Went with a cheaper vendor'
                 where id = '${D.bByAdmin}'`);
        return q(`select actor_id, details::text as details from public.audit_log
                  where target_table = 'deals' and target_id = '${D.bByAdmin}' and actor_id is not null`);
      });
      expect(entries.length).toBe(1);
      expect(entries[0].actor_id).toBe(U.admin);
      expect(entries[0].details).not.toContain("cheaper vendor");
    });

    it("cannot move a deal the person cannot see", async () => {
      const sql = `update public.deals set stage_id = ${stage("session_done")} where id = '${D.bByAdmin}' returning id`;
      expect(await as("manager1", "aal2", (q) => q(sql))).toEqual([]);
      expect(await as("manager2", "aal2", (q) => q(sql))).toEqual([]);
      expect(await as("ownerB", "aal1", (q) => q(sql))).toEqual([]);
    });

    it("won or lost needs a reason from a person; the reason goes on the log", async () => {
      const noReason = `update public.deals set stage_id = ${stage("won")} where id = '${D.aByM1}'`;
      expect(await as("manager1", "aal2", (q) => fails(q(noReason)))).toMatch(/reason is needed/);
      const blank = `update public.deals set stage_id = ${stage("won")}, close_reason = '   ' where id = '${D.aByM1}'`;
      expect(await as("manager1", "aal2", (q) => fails(q(blank)))).toMatch(/reason is needed/);

      const result = await as("manager1", "aal2", async (q) => {
        const deal = await q(`update public.deals set stage_id = ${stage("won")}, close_reason = 'Signed the care plan'
                              where id = '${D.aByM1}' returning closed_at is not null as closed, close_reason`);
        const log = await q(`select body from public.crm_activities where deal_id = '${D.aByM1}' and kind = 'stage_change'`);
        // Moved back to an open column: open again, reason cleared.
        const reopened = await q(`update public.deals set stage_id = ${stage("quote_sent")}
                                  where id = '${D.aByM1}' returning closed_at, close_reason`);
        return { deal, log, reopened };
      });
      expect(result.deal).toEqual([{ closed: true, close_reason: "Signed the care plan" }]);
      expect(result.log).toEqual([{ body: "Signed the care plan" }]);
      expect(result.reopened).toEqual([{ closed_at: null, close_reason: null }]);
    });

    it("the server (no signed-in person) may close a deal without a reason", async () => {
      expect(await as("server", "aal1", (q) => fails(q(
        `update public.deals set stage_id = ${stage("won")} where id = '${D.aByM1}'`)))).toBe(false);
    });
  });

  describe("owners", () => {
    it("a manager can take a deal, but not give it to someone else", async () => {
      expect(await as("manager1", "aal2", (q) => q(
        `update public.deals set owner_id = '${U.manager1}' where id = '${D.aUnowned}' returning id`))).toEqual([{ id: D.aUnowned }]);
      expect(await as("manager1", "aal2", (q) => fails(q(
        `update public.deals set owner_id = '${U.manager2}' where id = '${D.aUnowned}'`)))).toMatch(/Only an admin/);
    });

    it("an admin gives a deal to anyone", async () => {
      expect(await as("admin", "aal2", (q) => q(
        `update public.deals set owner_id = '${U.manager2}' where id = '${D.aUnowned}' returning id`))).toEqual([{ id: D.aUnowned }]);
    });
  });

  describe("editing the columns", () => {
    const add = `insert into public.pipeline_stages (key, name, position, outcome) values ('demo_given', 'Demo given', 50, 'open') returning key`;

    it("only settings.manage adds a column", async () => {
      expect(await as("admin", "aal2", (q) => q(add))).toEqual([{ key: "demo_given" }]);
      expect(await as("manager1", "aal2", (q) => fails(q(add)))).toMatch(/row-level security/);
      expect(await as("ownerA", "aal1", (q) => fails(q(add)))).toMatch(/row-level security/);
    });

    it("a key never changes, and the portal's own columns stay", async () => {
      expect(await as("admin", "aal2", (q) => fails(q(
        "update public.pipeline_stages set key = 'fresh' where key = 'session_done'")))).toMatch(/key cannot change/);
      expect(await as("admin", "aal2", (q) => fails(q(
        "delete from public.pipeline_stages where key = 'new_lead'")))).toMatch(/cannot be deleted/);
      expect(await as("admin", "aal2", (q) => fails(q(
        "update public.pipeline_stages set outcome = 'won' where key = 'session_booked'")))).toMatch(/must stay open/);
      // A column with deals in it cannot be deleted either (the deals point at it).
      expect(await as("admin", "aal2", (q) => fails(q(
        "delete from public.pipeline_stages where key = 'quote_sent'")))).toMatch(/foreign key/);
      // An empty column can go.
      expect(await as("admin", "aal2", (q) => q(
        "delete from public.pipeline_stages where key = 'session_done' returning key"))).toEqual([{ key: "session_done" }]);
    });

    it("moving a column swaps it with its neighbour", async () => {
      const order = await as("admin", "aal2", async (q) => {
        const moved = await q(`select public.move_pipeline_stage(${stage("quote_sent")}, 'left') as moved`);
        const atStart = await q(`select public.move_pipeline_stage(${stage("new_lead")}, 'left') as moved`);
        const keys = await q("select key from public.pipeline_stages order by position");
        return { moved, atStart, keys: keys.map((r) => r.key) };
      });
      expect(order.moved).toEqual([{ moved: true }]);
      expect(order.atStart).toEqual([{ moved: false }]);
      expect(order.keys).toEqual(["new_lead", "session_booked", "quote_sent", "session_done", "won", "lost"]);
    });

    it("a manager cannot move columns; a bad direction is refused", async () => {
      const keys = await as("manager1", "aal2", async (q) => {
        await q(`select public.move_pipeline_stage(${stage("quote_sent")}, 'left')`);
        return (await q("select key from public.pipeline_stages order by position")).map((r) => r.key);
      });
      expect(keys).toEqual(["new_lead", "session_booked", "session_done", "quote_sent", "won", "lost"]);
      expect(await as("admin", "aal2", (q) => fails(q(
        `select public.move_pipeline_stage(${stage("quote_sent")}, 'up')`)))).toMatch(/left or right/);
      expect(await as("anon", "aal1", (q) => fails(q(
        `select public.move_pipeline_stage(${stage("quote_sent")}, 'left')`)))).toMatch(/permission denied/);
    });
  });
});
