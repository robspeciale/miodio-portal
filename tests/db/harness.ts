// Shared test harness for the database security tests.
//
// Each test file calls createHarness() with its own database name. The harness
// builds a fresh database from our migrations, adds the plan's sample accounts
// (two clients, a lead, two managers, an admin and two superadmins), and lets a
// test act as any of them. Needs TEST_DATABASE_URL (a Postgres admin connection).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

export const ADMIN_URL = process.env.TEST_DATABASE_URL;


// Fixed ids make the expected results easy to read.
export const ORG = {
  A: "a0000000-0000-4000-8000-00000000000a", // sample client A
  B: "b0000000-0000-4000-8000-00000000000b", // sample client B
  L: "c0000000-0000-4000-8000-00000000000c", // a lead company
};
export const U = {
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


// Runs fn as one signed-in user inside a transaction that is always rolled
// back, so every test starts from the same sample data.
// aal "aal2" means the session passed two-factor.
// "setup" runs first with full rights, to arrange something for the test.
async function asUser<T>(
  db: Client,
  user: User,
  aal: "aal1" | "aal2",
  fn: (q: Query) => Promise<T>,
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
export async function fails(p: Promise<unknown>): Promise<string | false> {
  try {
    await p;
    return false;
  } catch (e) {
    return (e as Error).message;
  }
}

export const orgIds = (rows: Record<string, unknown>[]) => rows.map((r) => r.id).sort();

export type Query = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
export type User = keyof typeof U | "anon" | "server";

// Builds the database and returns helpers bound to it.
export function createHarness(dbName: string) {
  let db: Client;
  return {
    get db() {
      return db;
    },
    as: <T>(user: User, aal: "aal1" | "aal2", fn: (q: Query) => Promise<T>, setup?: string, headers?: Record<string, string>) =>
      asUser(db, user, aal, fn, setup, headers),
    async setup() {
    // Fresh database: stub of Supabase's auth parts, then every migration in order.
      const admin = new Client({ connectionString: ADMIN_URL });
      await admin.connect();
      await admin.query(`drop database if exists ${dbName} with (force)`);
      await admin.query(`create database ${dbName}`);
      await admin.end();
      // Roles are shared by the whole server; create them once.
      const url = new URL(ADMIN_URL!);
      url.pathname = `/${dbName}`;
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
        -- Made-up newsletter checkbox wordings (an unknown version is refused).
        insert into private.newsletter_wordings (version, wording) values ('v1', 'Words 1'), ('v2', 'Words 2'), ('v3', 'Words 3');
      `);
    },
    async teardown() {
      await db?.end();
    },
  };
}
