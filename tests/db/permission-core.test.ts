// Automated security tests for the permission and audit core.
//
// They sign in as each sample account and check what the DATABASE itself lets
// them see and do. If a test here fails, a client could see something they
// should not. Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, orgIds } from "./harness";

const h = createHarness("portal_test_core");
const as = h.as;

describe.skipIf(!ADMIN_URL)("permission and audit core", () => {
  beforeAll(() => h.setup());

  afterAll(() => h.teardown());

  describe("who sees which organizations", () => {
    const sees = (user: keyof typeof U, aal: "aal1" | "aal2") =>
      as(user, aal, async (q) => orgIds(await q("select id from public.organizations")));

    it("client users see only their own company", async () => {
      expect(await sees("ownerA", "aal1")).toEqual([ORG.A]);
      expect(await sees("memberA", "aal1")).toEqual([ORG.A]);
      expect(await sees("ownerB", "aal1")).toEqual([ORG.B]);
      expect(await sees("lead", "aal1")).toEqual([ORG.L]);
    });

    it("a manager sees only assigned clients, and only after two-factor", async () => {
      expect(await sees("manager1", "aal2")).toEqual([ORG.A]);
      expect(await sees("manager1", "aal1")).toEqual([]);
      expect(await sees("manager2", "aal2")).toEqual([]);
    });

    it("admins and superadmins see every company, but nothing without two-factor", async () => {
      expect(await sees("admin", "aal2")).toEqual([ORG.A, ORG.B, ORG.L].sort());
      expect(await sees("super1", "aal2")).toEqual([ORG.A, ORG.B, ORG.L].sort());
      expect(await sees("admin", "aal1")).toEqual([]);
      expect(await sees("super1", "aal1")).toEqual([]);
    });

    it("signed-out visitors cannot read organizations at all", async () => {
      expect(await as("anon", "aal1", (q) => fails(q("select id from public.organizations")))).toMatch(/permission denied/);
    });

    it("client users never see the team list", async () => {
      expect(await as("ownerA", "aal1", (q) => q("select * from public.staff_members"))).toEqual([]);
    });
  });

  describe("has_permission answers by role", () => {
    const can = (user: keyof typeof U, aal: "aal1" | "aal2", key: string, org: string | null, setup?: string) =>
      as(user, aal, async (q) => (await q("select public.can($1, $2) as ok", [key, org]))[0].ok, setup);

    it("only an Owner pays, signs and accepts quotes", async () => {
      expect(await can("ownerA", "aal1", "billing.pay", ORG.A)).toBe(true);
      expect(await can("ownerA", "aal1", "contracts.sign", ORG.A)).toBe(true);
      expect(await can("memberA", "aal1", "billing.pay", ORG.A)).toBe(false);
      expect(await can("memberA", "aal1", "contracts.sign", ORG.A)).toBe(false);
      expect(await can("super1", "aal2", "billing.pay", ORG.A)).toBe(false);
    });

    it("staff can never approve for a client", async () => {
      expect(await can("memberA", "aal1", "approvals.decide", ORG.A)).toBe(true);
      expect(await can("super1", "aal2", "approvals.decide", ORG.A)).toBe(false);
      expect(await can("manager1", "aal2", "approvals.decide", ORG.A)).toBe(false);
    });

    it("nobody gets rights in another client's company", async () => {
      expect(await can("ownerA", "aal1", "billing.view", ORG.B)).toBe(false);
      expect(await can("ownerB", "aal1", "org.view", ORG.A)).toBe(false);
    });

    it("managers act only on assigned clients, after two-factor", async () => {
      expect(await can("manager1", "aal2", "projects.manage", ORG.A)).toBe(true);
      expect(await can("manager1", "aal2", "projects.manage", ORG.B)).toBe(false);
      expect(await can("manager1", "aal1", "projects.manage", ORG.A)).toBe(false);
      expect(await can("manager2", "aal2", "projects.manage", ORG.A)).toBe(false);
    });

    it("superadmin-only keys stay with superadmins", async () => {
      for (const key of ["roles.manage", "llm.manage", "impersonate.view_as", "offers.manage", "retention.manage"]) {
        expect(await can("super1", "aal2", key, null)).toBe(true);
        expect(await can("admin", "aal2", key, null)).toBe(false);
      }
      expect(await can("super1", "aal1", "roles.manage", null)).toBe(false);
    });

    it("a lead holds only the small lead set", async () => {
      expect(await can("lead", "aal1", "offers.buy", ORG.L)).toBe(true);
      expect(await can("lead", "aal1", "sessions.book", ORG.L)).toBe(true);
      expect(await can("lead", "aal1", "billing.view", ORG.L)).toBe(false);
      expect(await can("lead", "aal1", "files.use", ORG.L)).toBe(false);
    });

    it("a personal denial always wins", async () => {
      const deny = `insert into public.permission_overrides (user_id, org_id, permission_key, effect)
                    values ('${U.memberA}', '${ORG.A}', 'approvals.comment', 'deny')`;
      expect(await can("memberA", "aal1", "approvals.comment", ORG.A, deny)).toBe(false);
    });

    it("a personal grant works only inside the person's own company", async () => {
      const grantInside = `insert into public.permission_overrides (user_id, org_id, permission_key, effect)
                           values ('${U.memberA}', '${ORG.A}', 'billing.pay', 'grant')`;
      const grantOutside = `insert into public.permission_overrides (user_id, org_id, permission_key, effect)
                            values ('${U.ownerB}', '${ORG.A}', 'billing.pay', 'grant')`;
      expect(await can("memberA", "aal1", "billing.pay", ORG.A, grantInside)).toBe(true);
      expect(await can("ownerB", "aal1", "billing.pay", ORG.A, grantOutside)).toBe(false);
    });
  });

  describe("what each person may change", () => {
    const addMember = (org: string) =>
      `insert into public.org_members (org_id, user_id, role) values ('${org}', '${U.lead}', 'member')`;

    it("an Owner adds teammates to their own company only", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q(addMember(ORG.A))))).toBe(false);
      expect(await as("ownerA", "aal1", (q) => fails(q(addMember(ORG.B))))).toMatch(/row-level security/);
    });

    it("a Member cannot manage people", async () => {
      expect(await as("memberA", "aal1", (q) => fails(q(addMember(ORG.A))))).toMatch(/row-level security/);
    });

    it("an unassigned manager cannot edit a client", async () => {
      const rows = await as("manager2", "aal2", (q) =>
        q(`update public.organizations set name = 'x' where id = '${ORG.A}' returning id`));
      expect(rows).toEqual([]);
    });

    it("only a superadmin adds team members", async () => {
      const add = `insert into public.staff_members (user_id, role, email, full_name)
                   values ('${U.lead}', 'manager', 'x@example.test', 'X')`;
      expect(await as("admin", "aal2", (q) => fails(q(add)))).toMatch(/row-level security/);
      expect(await as("super1", "aal2", (q) => fails(q(add)))).toBe(false);
      expect(await as("super1", "aal1", (q) => fails(q(add)))).toMatch(/row-level security/);
    });

    it("the portal always keeps two active superadmins", async () => {
      const demote = `update public.staff_members set active = false where user_id = '${U.super2}'`;
      expect(await as("super1", "aal2", (q) => fails(q(demote)))).toMatch(/two active superadmins/);
    });

    it("a company always keeps an Owner", async () => {
      const demote = `update public.org_members set role = 'member' where user_id = '${U.ownerB}'`;
      expect(await as("super1", "aal2", (q) => fails(q(demote)))).toMatch(/at least one Owner/);
    });
  });

  describe("audit log", () => {
    it("records who changed what, with their role and company", async () => {
      const entry = await as("ownerA", "aal1", async (q) => {
        await q(`insert into public.org_members (org_id, user_id, role) values ('${ORG.A}', '${U.lead}', 'member')`);
        // Read back as the database owner: clients cannot read the log themselves.
        await q("reset role");
        return (await q("select * from public.audit_log order by id desc limit 1"))[0];
      });
      expect(entry).toMatchObject({ action: "org_members.insert", actor_id: U.ownerA, actor_role: "owner", org_id: ORG.A });
    });

    it("only admins and superadmins can read it", async () => {
      const count = (user: keyof typeof U, aal: "aal1" | "aal2") =>
        as(user, aal, async (q) => (await q("select count(*)::int as n from public.audit_log"))[0].n as number);
      expect(await count("ownerA", "aal1")).toBe(0);
      expect(await count("manager1", "aal2")).toBe(0);
      expect(await count("admin", "aal2")).toBeGreaterThan(0);
    });

    it("nobody can change or delete an entry, superadmins and the server included", async () => {
      expect(await as("super1", "aal2", (q) => fails(q("update public.audit_log set summary = 'x'")))).toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q("delete from public.audit_log")))).toMatch(/permission denied/);
      // Even the database owner is stopped by the trigger.
      expect(await fails(h.db.query("delete from public.audit_log"))).toMatch(/never be changed or deleted/);
      expect(await fails(h.db.query("truncate public.audit_log"))).toMatch(/never be changed or deleted/);
    });

    it("only the server can write events such as sign-ins", async () => {
      const call = "select public.log_audit_event('auth.sign_in', null, null, null, 'Signed in')";
      expect(await as("super1", "aal2", (q) => fails(q(call)))).toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q(call)))).toBe(false);
    });
  });

  describe("view as client", () => {
    // Starts a session as super1 in a committed state, so later requests can use it.
    async function startSession(org: string, reason = "Client asked for help with an invoice") {
      return as("super1", "aal2", async (q) => {
        const id = (await q("select public.start_view_as($1, $2) as id", [org, reason]))[0].id as string;
        await q("reset role");
        await q("commit");
        await q("begin");
        return id;
      });
    }
    const viewing = (id: string, aal: "aal1" | "aal2" = "aal2") => ({ setup: undefined, headers: { "x-view-as": id }, aal });

    it("only a superadmin can start one, with a real reason", async () => {
      expect(await as("admin", "aal2", (q) => fails(q(`select public.start_view_as('${ORG.A}', 'Helping with an invoice')`)))).toMatch(/Not allowed/);
      expect(await as("super1", "aal1", (q) => fails(q(`select public.start_view_as('${ORG.A}', 'Helping with an invoice')`)))).toMatch(/Not allowed/);
      expect(await as("super1", "aal2", (q) => fails(q(`select public.start_view_as('${ORG.A}', 'help')`)))).toMatch(/check/);
    });

    it("shows only that client, as its Owner sees it", async () => {
      const id = await startSession(ORG.A);
      const v = viewing(id);
      const seen = await as("super1", v.aal, async (q) => orgIds(await q("select id from public.organizations")), v.setup, v.headers);
      expect(seen).toEqual([ORG.A]);
      const staffRows = await as("super1", v.aal, (q) => q("select * from public.staff_members"), v.setup, v.headers);
      expect(staffRows).toEqual([]); // the client's view has no team list
      const canSeeBilling = await as("super1", v.aal, async (q) => (await q(`select public.can('billing.view', '${ORG.A}') as ok`))[0].ok, v.setup, v.headers);
      expect(canSeeBilling).toBe(true);
    });

    it("cannot change anything while viewing", async () => {
      const id = await startSession(ORG.A);
      const v = viewing(id);
      const update = await as("super1", v.aal, (q) => q(`update public.organizations set name = 'x' where id = '${ORG.A}' returning id`), v.setup, v.headers);
      expect(update).toEqual([]);
      const insert = `insert into public.org_members (org_id, user_id, role) values ('${ORG.A}', '${U.lead}', 'member')`;
      expect(await as("super1", v.aal, (q) => fails(q(insert)), v.setup, v.headers)).toMatch(/row-level security/);
    });

    it("a made-up, borrowed, ended or expired session does nothing", async () => {
      const id = await startSession(ORG.A);
      const asOrgs = (user: keyof typeof U, headers: Record<string, string>, setup?: string) =>
        as(user, "aal2", async (q) => orgIds(await q("select id from public.organizations")), setup, headers);
      // Someone else's session id: super2 still sees as themselves (all companies).
      expect(await asOrgs("super2", { "x-view-as": id })).toEqual([ORG.A, ORG.B, ORG.L].sort());
      // A made-up id: no effect.
      expect(await asOrgs("super1", { "x-view-as": "00000000-0000-4000-8000-000000000000" })).toEqual([ORG.A, ORG.B, ORG.L].sort());
      // Expired: no effect.
      const expire = `update public.impersonation_sessions set expires_at = now() - interval '1 minute' where id = '${id}'`;
      expect(await asOrgs("super1", { "x-view-as": id }, expire)).toEqual([ORG.A, ORG.B, ORG.L].sort());
      // Without two-factor: nothing at all.
      expect(await as("super1", "aal1", async (q) => orgIds(await q("select id from public.organizations")), undefined, { "x-view-as": id })).toEqual([]);
    });

    it("the client's Owner can see that it happened, and it is in the audit log", async () => {
      await startSession(ORG.B, "Checking a billing question for the client");
      const ownerSees = await as("ownerB", "aal1", (q) => q("select superadmin_name, reason from public.impersonation_sessions"));
      expect(ownerSees).toEqual([{ superadmin_name: "Super One", reason: "Checking a billing question for the client" }]);
      expect(await as("ownerA", "aal1", (q) => q(`select * from public.impersonation_sessions where org_id = '${ORG.B}'`))).toEqual([]);
      const logged = (await h.db.query(`select count(*)::int as n from public.audit_log where action = 'view_as.start' and org_id = '${ORG.B}'`)).rows[0].n;
      expect(logged).toBe(1);
    });
  });

  it("every table has both safety locks: two-factor for staff and read-only while viewing as", async () => {
    const { rows } = await h.db.query(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
          and (not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                            and p.policyname like '%staff need two-factor')
               or (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                    and p.policyname like '%read-only while viewing as%') < 3)`);
    expect(rows).toEqual([]);
  });

  it("nobody can write an audit entry directly or reach private helpers while signed out", async () => {
    const forge = "select private.write_audit('fake', null, null, null, 'forged entry', '{}'::jsonb)";
    expect(await as("super1", "aal2", (q) => fails(q(forge)))).toMatch(/permission denied/);
    expect(await as("anon", "aal1", (q) => fails(q("select private.is_staff()")))).toMatch(/permission denied/);
  });

  it("every table in public has row-level security on", async () => {
    const { rows } = await h.db.query(
      `select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`);
    expect(rows).toEqual([]);
  });
});
