// Automated security tests for the permission and audit core.
//
// They build a fresh database from our migrations, add the sample accounts
// from the plan (two clients, a lead, two managers, an admin and two
// superadmins), then sign in as each one and check what the DATABASE itself
// lets them see and do. If a test here fails, a client could see something
// they should not.
//
// Needs TEST_DATABASE_URL (a Postgres admin connection). Skipped without it.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ADMIN_URL = process.env.TEST_DATABASE_URL;
const DB_NAME = "portal_test";

// Fixed ids make the expected results easy to read.
const ORG = {
  A: "a0000000-0000-4000-8000-00000000000a", // sample client A
  B: "b0000000-0000-4000-8000-00000000000b", // sample client B
  L: "c0000000-0000-4000-8000-00000000000c", // a lead company
};
const U = {
  ownerA: "10000000-0000-4000-8000-000000000001",
  memberA: "10000000-0000-4000-8000-000000000002",
  ownerB: "10000000-0000-4000-8000-000000000003",
  lead: "10000000-0000-4000-8000-000000000004",
  manager1: "10000000-0000-4000-8000-000000000005", // assigned to client A
  manager2: "10000000-0000-4000-8000-000000000006", // assigned to nobody
  admin: "10000000-0000-4000-8000-000000000007",
  super1: "10000000-0000-4000-8000-000000000008",
  super2: "10000000-0000-4000-8000-000000000009",
};

let db: Client;

// Runs fn as one signed-in user inside a transaction that is always rolled
// back, so every test starts from the same sample data.
// aal "aal2" means the session passed two-factor.
// "setup" runs first with full rights, to arrange something for the test.
async function as<T>(
  user: keyof typeof U | "anon" | "server",
  aal: "aal1" | "aal2",
  fn: (q: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>,
  setup?: string,
  headers?: Record<string, string>,
): Promise<T> {
  await db.query("begin");
  try {
    if (setup) await db.query(setup);
    const role = user === "anon" ? "anon" : user === "server" ? "service_role" : "authenticated";
    await db.query(`set local role ${role}`);
    const claims = user in U ? { sub: U[user as keyof typeof U], aal, role } : { role };
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    // Request headers, as Supabase's API passes them to the database.
    await db.query("select set_config('request.headers', $1, true)", [JSON.stringify(headers ?? {})]);
    return await fn(async (sql, params) => (await db.query(sql, params)).rows);
  } finally {
    await db.query("rollback");
  }
}

// Turns "the query failed" into a value we can check.
async function fails(p: Promise<unknown>): Promise<string | false> {
  try {
    await p;
    return false;
  } catch (e) {
    return (e as Error).message;
  }
}

const orgIds = (rows: Record<string, unknown>[]) => rows.map((r) => r.id).sort();

describe.skipIf(!ADMIN_URL)("permission and audit core", () => {
  beforeAll(async () => {
    // Fresh database: stub of Supabase's auth parts, then every migration in order.
    const admin = new Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`drop database if exists ${DB_NAME} with (force)`);
    await admin.query(`create database ${DB_NAME}`);
    await admin.end();
    // Roles are shared by the whole server; create them once.
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${DB_NAME}`;
    db = new Client({ connectionString: url.toString() });
    await db.connect();
    const stub = readFileSync(join(__dirname, "supabase-stub.sql"), "utf8");
    const { rows } = await db.query("select count(*)::int as n from pg_roles where rolname = 'authenticated'");
    await db.query(rows[0].n ? stub.replace(/^create role .*$/gm, "") : stub);
    const dir = join(__dirname, "../../supabase/migrations");
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      await db.query(readFileSync(join(dir, f), "utf8"));
    }
    // Sample accounts from the plan's "Sample accounts on staging" table.
    await db.query(`
      insert into auth.users (id, email) select id::uuid, name || '@example.test'
        from (values ${Object.entries(U).map(([n, id]) => `('${id}', '${n}')`).join(",")}) v(id, name);
      insert into public.organizations (id, name, status) values
        ('${ORG.A}', 'Client A', 'client'), ('${ORG.B}', 'Client B', 'client'), ('${ORG.L}', 'Lead Co', 'lead');
      insert into public.org_members (org_id, user_id, role) values
        ('${ORG.A}', '${U.ownerA}', 'owner'), ('${ORG.A}', '${U.memberA}', 'member'),
        ('${ORG.B}', '${U.ownerB}', 'owner'), ('${ORG.L}', '${U.lead}', 'owner');
      insert into public.staff_members (user_id, role, email, full_name) values
        ('${U.manager1}', 'manager', 'm1@example.test', 'Manager One'),
        ('${U.manager2}', 'manager', 'm2@example.test', 'Manager Two'),
        ('${U.admin}', 'admin', 'admin@example.test', 'Admin'),
        ('${U.super1}', 'superadmin', 's1@example.test', 'Super One'),
        ('${U.super2}', 'superadmin', 's2@example.test', 'Super Two');
      insert into public.org_assignments (org_id, staff_user_id) values ('${ORG.A}', '${U.manager1}');
    `);
  });

  afterAll(async () => {
    await db?.end();
  });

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
      expect(await fails(db.query("delete from public.audit_log"))).toMatch(/never be changed or deleted/);
      expect(await fails(db.query("truncate public.audit_log"))).toMatch(/never be changed or deleted/);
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
      const logged = (await db.query(`select count(*)::int as n from public.audit_log where action = 'view_as.start' and org_id = '${ORG.B}'`)).rows[0].n;
      expect(logged).toBe(1);
    });
  });

  it("every table has both safety locks: two-factor for staff and read-only while viewing as", async () => {
    const { rows } = await db.query(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
          and (not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                            and p.policyname like '%staff need two-factor')
               or (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                    and p.policyname like '%read-only while viewing as%') < 3)`);
    expect(rows).toEqual([]);
  });

  it("every table in public has row-level security on", async () => {
    const { rows } = await db.query(
      `select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`);
    expect(rows).toEqual([]);
  });
});
