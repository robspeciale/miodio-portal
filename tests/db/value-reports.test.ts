// Database security tests for the monthly value report (migration
// 20261212110000): who reads the saved reports, that only the server writes
// them, the runs-totals function, the team's "send again" audit entry, and
// the company's hourly rate (org.settings, audited). Harness and sample
// accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query, type User } from "./harness";

const h = createHarness("portal_test_value_reports");
const as = h.as;

const id = (n: number) => `f2000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AUTO = { A1: id(1), A2: id(2), B: id(3) };
type Aal = "aal1" | "aal2";

const orgsSeen = (user: User, aal: Aal) =>
  as(user, aal, async (q) => (await q("select distinct org_id::text as o from public.value_reports order by 1")).map((r) => r.o as string));

// November 2026 in New York time.
const NOV = { from: "2026-11-01T04:00:00Z", to: "2026-12-01T05:00:00Z" };
const totals = (q: Query, org: string) =>
  q(`select name, runs::int, tasks_done::int, minutes_saved::text as m
       from public.value_report_totals($1, $2, $3)`, [org, NOV.from, NOV.to]);

const insertReport = (org: string, month = "2026-11-01") =>
  `insert into public.value_reports (org_id, month, time_zone, hourly_rate_cents, runs, tasks_done, minutes_saved, value_cents, by_automation)
   values ('${org}', '${month}', 'America/New_York', 7500, 1, 4, 10, 1250, '[{"name":"Jane''s inbox bot"}]')`;

describe.skipIf(!ADMIN_URL)("value reports", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(`
      insert into public.automations (id, org_id, name, minutes_per_task) values
        ('${AUTO.A1}', '${ORG.A}', 'Invoice bot', 2.5), ('${AUTO.A2}', '${ORG.A}', 'Lead bot', 1),
        ('${AUTO.B}', '${ORG.B}', 'Other bot', 1);
      insert into public.automation_runs (org_id, automation_id, external_id, result, tasks_done, minutes_saved, finished_at) values
        ('${ORG.A}', '${AUTO.A1}', 'r1', 'success', 4, 10, '2026-11-15T12:00:00Z'),
        ('${ORG.A}', '${AUTO.A1}', 'r2', 'success', 2, 5, '2026-11-30T23:00:00Z'),
        ('${ORG.A}', '${AUTO.A2}', 'r3', 'partial', 3, 3, '2026-11-02T12:00:00Z'),
        ('${ORG.A}', '${AUTO.A1}', 'r4', 'success', 9, 22.5, '2026-11-01T03:59:59Z'),   -- Oct 31 in New York
        ('${ORG.A}', '${AUTO.A1}', 'r5', 'success', 9, 22.5, '2026-12-01T05:00:00Z'),   -- Dec 1 in New York
        ('${ORG.B}', '${AUTO.B}', 'r1', 'success', 1, 1, '2026-11-10T12:00:00Z');
      ${insertReport(ORG.A)};
      ${insertReport(ORG.B)};
    `);
  });

  afterAll(() => h.teardown());

  describe("saved reports (Read: results.view. Write: Server.)", () => {
    it("each role sees exactly its own clients", async () => {
      const all = [ORG.A, ORG.B].sort();
      expect(await orgsSeen("ownerA", "aal1")).toEqual([ORG.A]);
      expect(await orgsSeen("memberA", "aal1")).toEqual([ORG.A]);
      expect(await orgsSeen("ownerB", "aal1")).toEqual([ORG.B]);
      expect(await orgsSeen("lead", "aal1")).toEqual([]);
      expect(await orgsSeen("manager1", "aal2")).toEqual([ORG.A]);
      expect(await orgsSeen("manager1", "aal1")).toEqual([]);     // staff need two-factor
      expect(await orgsSeen("manager2", "aal2")).toEqual([]);
      expect(await orgsSeen("admin", "aal1")).toEqual([]);
      expect(await orgsSeen("admin", "aal2")).toEqual(all);
      expect(await orgsSeen("super1", "aal2")).toEqual(all);
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.value_reports")))).toMatch(/permission denied/);
    });

    it("nobody signed in writes a report; the server inserts and updates but never deletes", async () => {
      const attempts = [
        insertReport(ORG.A, "2026-10-01"),
        `update public.value_reports set value_cents = 1`,
        `delete from public.value_reports`,
      ];
      for (const user of ["ownerA", "memberA", "admin", "super1"] as User[]) {
        for (const sql of attempts) expect(await as(user, "aal2", (q) => fails(q(sql)))).toMatch(/permission denied/);
      }
      expect(await as("server", "aal1", (q) => fails(q(insertReport(ORG.A, "2026-10-01"))))).toBe(false);
      expect(await as("server", "aal1", (q) => fails(q(`update public.value_reports set sent_at = now()`)))).toBe(false);
      expect(await as("server", "aal1", (q) => fails(q(`delete from public.value_reports`)))).toMatch(/permission denied/);
    });

    it("one report per company per month, and the month is its first day", async () => {
      expect(await as("server", "aal1", (q) => fails(q(insertReport(ORG.A))))).toMatch(/duplicate key/);
      expect(await as("server", "aal1", (q) => fails(q(insertReport(ORG.A, "2026-10-02"))))).toMatch(/check constraint/);
    });

    it("the audit log records a saved report, with the automation names hidden", async () => {
      const entries = await as("server", "aal1", async (q) => {
        await q(insertReport(ORG.A, "2026-09-01"));
        await q("reset role");
        return q(`select action, details::text as d from public.audit_log where action = 'value_reports.insert' and org_id = $1 and details->'new'->>'month' = '2026-09-01'`, [ORG.A]);
      });
      expect(entries).toHaveLength(1);
      expect(entries[0].d).not.toContain("Jane");
      expect(entries[0].d).toContain("[redacted]");
      expect(entries[0].d).toContain("1250");
    });
  });

  describe("value_report_totals (runs added up per automation)", () => {
    it("counts a month's runs by when they finished, in [from, to)", async () => {
      expect(await as("ownerA", "aal1", (q) => totals(q, ORG.A))).toEqual([
        { name: "Invoice bot", runs: 2, tasks_done: 6, m: "15.00" },
        { name: "Lead bot", runs: 1, tasks_done: 3, m: "3.00" },
      ]);
    });

    it("adds up only runs the caller may read", async () => {
      expect(await as("ownerB", "aal1", (q) => totals(q, ORG.A))).toEqual([]);
      expect(await as("lead", "aal1", (q) => totals(q, ORG.A))).toEqual([]);
      expect(await as("manager2", "aal2", (q) => totals(q, ORG.A))).toEqual([]);
      expect(await as("manager1", "aal1", (q) => totals(q, ORG.A))).toEqual([]);
      expect(await as("manager1", "aal2", (q) => totals(q, ORG.A))).toHaveLength(2);
      expect(await as("server", "aal1", (q) => totals(q, ORG.B))).toEqual([{ name: "Other bot", runs: 1, tasks_done: 1, m: "1.00" }]);
      expect(await as("anon", "aal1", (q) => fails(totals(q, ORG.A)))).toMatch(/permission denied/);
    });
  });

  describe("send again: the audit entry in the staff member's name", () => {
    const resend = (org: string, month = "2026-11-01") => `select public.value_report_record_resend('${org}', '${month}')`;

    it("the assigned manager, admins and superadmins, after two-factor", async () => {
      const entry = await as("manager1", "aal2", async (q) => {
        await q(resend(ORG.A));
        await q("reset role");
        return q(`select action, actor_id::text as a, target_id, details->>'month' as m from public.audit_log where action = 'value_reports.resend'`);
      });
      expect(entry).toEqual([{ action: "value_reports.resend", a: U.manager1, target_id: `${ORG.A}/2026-11`, m: "2026-11" }]);
      expect(await as("admin", "aal2", (q) => fails(q(resend(ORG.B))))).toBe(false);
      expect(await as("super1", "aal2", (q) => fails(q(resend(ORG.A))))).toBe(false);
    });

    it("nobody else: clients, other managers, no two-factor, the server, anon, a bad month", async () => {
      const refused: [User, Aal, string][] = [
        ["ownerA", "aal1", ORG.A], ["memberA", "aal2", ORG.A], ["manager1", "aal1", ORG.A],
        ["manager1", "aal2", ORG.B], ["manager2", "aal2", ORG.A], ["admin", "aal1", ORG.A],
      ];
      for (const [user, aal, org] of refused) {
        expect(await as(user, aal, (q) => fails(q(resend(org))))).toMatch(/Not allowed/);
      }
      expect(await as("server", "aal1", (q) => fails(q(resend(ORG.A))))).toMatch(/permission denied/);
      expect(await as("anon", "aal1", (q) => fails(q(resend(ORG.A))))).toMatch(/permission denied/);
      expect(await as("admin", "aal2", (q) => fails(q(resend(ORG.A, "2026-11-15"))))).toMatch(/Bad report month/);
    });
  });

  describe("the company's hourly rate", () => {
    const setRate = (cents: number, org = ORG.A) =>
      `update public.organizations set hourly_rate_cents = ${cents} where id = '${org}' returning hourly_rate_cents`;
    const changed = async (user: User, aal: Aal, cents: number, org = ORG.A) =>
      (await as(user, aal, (q) => q(setRate(cents, org)))).length;

    it("starts at $75", async () => {
      expect((await h.db.query(`select hourly_rate_cents from public.organizations where id = $1`, [ORG.A])).rows)
        .toEqual([{ hourly_rate_cents: 7500 }]);
    });

    it("org.settings changes it: the client Owner, admins and superadmins", async () => {
      expect(await changed("ownerA", "aal1", 9000)).toBe(1);
      expect(await changed("admin", "aal2", 9000)).toBe(1);
      expect(await changed("super1", "aal2", 9000, ORG.B)).toBe(1);
    });

    it("nobody else: Members, other clients, managers, no two-factor", async () => {
      expect(await changed("memberA", "aal1", 9000)).toBe(0);
      expect(await changed("ownerB", "aal1", 9000)).toBe(0);
      expect(await changed("manager1", "aal2", 9000)).toBe(0);
      expect(await changed("admin", "aal1", 9000)).toBe(0);
      expect(await as("anon", "aal1", (q) => fails(q(setRate(9000))))).toMatch(/permission denied/);
    });

    it("only whole cents from $0 to $10,000", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q(setRate(-1))))).toMatch(/check constraint/);
      expect(await as("ownerA", "aal1", (q) => fails(q(setRate(1_000_001))))).toMatch(/check constraint/);
      expect(await changed("ownerA", "aal1", 0)).toBe(1);
    });

    it("every change is in the audit log with the old and new rate and who made it", async () => {
      const entry = await as("ownerA", "aal1", async (q) => {
        await q(setRate(8250));
        await q("reset role");
        return q(`select actor_id::text as a, details->'old'->>'hourly_rate_cents' as old, details->'new'->>'hourly_rate_cents' as new
                    from public.audit_log where action = 'organizations.update' and org_id = $1`, [ORG.A]);
      });
      expect(entry).toEqual([{ a: U.ownerA, old: "7500", new: "8250" }]);
    });

    it("an Owner still cannot change other company columns", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q(`update public.organizations set stripe_customer_id = 'cus_x' where id = '${ORG.A}'`))))
        .toMatch(/permission denied/);
    });
  });

  describe("view as client: read-only", () => {
    let headers: Record<string, string>;
    beforeAll(async () => {
      const session = await as("super1", "aal2", async (q) => {
        const sid = (await q("select public.start_view_as($1, $2) as id", [ORG.A, "Checking the value report for the client"]))[0].id as string;
        await q("reset role");
        await q("commit");
        await q("begin");
        return sid;
      });
      headers = { "x-view-as": session };
    });
    const viewing = <T>(fn: (q: Query) => Promise<T>) => as("super1", "aal2", fn, undefined, headers);

    it("sees the viewed client's reports only, and changes nothing", async () => {
      expect(await viewing(async (q) => (await q("select distinct org_id::text as o from public.value_reports")).map((r) => r.o))).toEqual([ORG.A]);
      expect(await viewing(async (q) => (await q(`update public.organizations set hourly_rate_cents = 1 where id = '${ORG.A}' returning 1`)).length)).toBe(0);
      expect(await viewing((q) => fails(q(`select public.value_report_record_resend('${ORG.A}', '2026-11-01')`)))).toMatch(/Not allowed/);
    });
  });
});
