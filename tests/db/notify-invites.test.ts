// Database security tests for invitations and notifications
// (migration 20261208000900). They sign in as each sample account from the
// Build spec's "Tests that must pass" table and check what the DATABASE
// itself lets them see and do. Harness and sample accounts: tests/db/harness.ts.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query, type User } from "./harness";

const h = createHarness("portal_test_notify_invites");
const as = h.as;
type Aal = "aal1" | "aal2";

// Fixed ids for the sample rows.
const id = (n: number) => `f0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const INV = { A: id(1), B: id(2), TEAM: id(3) };
const TOKEN = { A: "token-a", B: "token-b", TEAM: "token-team" };
const N = { ownerA: id(10), memberA: id(11), ownerB: id(12), manager1: id(13) };
const D = { A: id(20), B: id(21), TEAM: id(22) };
// People who do not have an account in any company yet (for accepting).
const NEW = { person: id(30), other: id(31), unconfirmed: id(32) };

const seed = `
  update auth.users set email_confirmed_at = now();
  insert into auth.users (id, email, email_confirmed_at) values
    ('${NEW.person}', 'new.person@example.test', now()),
    ('${NEW.other}', 'someone.else@example.test', now()),
    ('${NEW.unconfirmed}', 'not.confirmed@example.test', null);
  insert into public.invitations (id, org_id, email, client_role, staff_role, full_name, token_hash, invited_by) values
    ('${INV.A}', '${ORG.A}', 'new.person@example.test', 'member', null, null, '${sha(TOKEN.A)}', '${U.ownerA}'),
    ('${INV.B}', '${ORG.B}', 'b.friend@example.test', 'member', null, null, '${sha(TOKEN.B)}', '${U.ownerB}'),
    ('${INV.TEAM}', null, 'new.person@example.test', null, 'manager', 'New Person', '${sha(TOKEN.TEAM)}', '${U.super1}');
  insert into public.notifications (id, user_id, org_id, kind, title, link) values
    ('${N.ownerA}', '${U.ownerA}', '${ORG.A}', 'approvals', 'Home page copy is waiting', '/approvals'),
    ('${N.memberA}', '${U.memberA}', '${ORG.A}', 'messages', 'New message', '/messages'),
    ('${N.ownerB}', '${U.ownerB}', '${ORG.B}', 'billing', 'Invoice ready', '/billing'),
    ('${N.manager1}', '${U.manager1}', null, 'messages', 'Client wrote', '/team');
  insert into public.notification_deliveries (id, notification_id, user_id, org_id, channel, status) values
    ('${D.A}', '${N.ownerA}', '${U.ownerA}', '${ORG.A}', 'email', 'sent'),
    ('${D.B}', '${N.ownerB}', '${U.ownerB}', '${ORG.B}', 'sms', 'not_sent'),
    ('${D.TEAM}', '${N.manager1}', '${U.manager1}', null, 'email', 'sent');
  insert into public.notification_preferences (user_id, kind, sms) values
    ('${U.ownerA}', 'messages', true), ('${U.ownerB}', 'messages', true), ('${U.manager1}', 'messages', true);
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values
    ('${U.ownerA}', 'https://push.example.test/a', 'key-a', 'auth-a'),
    ('${U.ownerB}', 'https://push.example.test/b', 'key-b', 'auth-b');
  insert into public.sms_consents (user_id, phone, event, wording_version, source) values
    ('${U.ownerA}', '+15555550101', 'opt_in', 'v1', 'portal'),
    ('${U.ownerB}', '+15555550102', 'opt_in', 'v1', 'portal');
  insert into public.user_settings (user_id, digest_hour) values ('${U.ownerA}', 7), ('${U.ownerB}', 9);
`;

// The values of one column this user can read in one table, sorted ("null" for empty).
const seen = (user: User, aal: Aal, table: string, column: string) =>
  as(user, aal, async (q) =>
    (await q(`select coalesce(${column}::text, 'null') as v from ${table} order by 1`)).map((r) => r.v as string));
const count = async (p: Promise<Record<string, unknown>[]>) => (await p).length;

// Calls create_invitation with sensible defaults.
const invite = (q: Query, org: string | null, email: string, opts: { client?: string; staff?: string; name?: string; token?: string } = {}) =>
  q("select public.create_invitation($1, $2, $3, $4, $5, $6) as id",
    [org, email, opts.client ?? (org ? "member" : null), opts.staff ?? (org ? null : "manager"), opts.name ?? null,
     sha(opts.token ?? `t-${Math.random()}`)]);

describe.skipIf(!ADMIN_URL)("invitations and notifications", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  });
  afterAll(() => h.teardown());

  // ------------------------------------------------------------------
  // Invitations
  // ------------------------------------------------------------------
  describe("invitations", () => {
    it("each role reads exactly the invites of its own companies; team invites only with roles.manage", async () => {
      const orgs = (user: User, aal: Aal) => seen(user, aal, "public.invitations", "org_id");
      expect(await orgs("ownerA", "aal1")).toEqual([ORG.A]);
      expect(await orgs("memberA", "aal1")).toEqual([ORG.A]);
      expect(await orgs("ownerB", "aal1")).toEqual([ORG.B]);
      expect(await orgs("lead", "aal1")).toEqual([]);
      expect(await orgs("manager1", "aal2")).toEqual([ORG.A]);
      expect(await orgs("manager1", "aal1")).toEqual([]);
      expect(await orgs("manager2", "aal2")).toEqual([]);
      expect(await orgs("admin", "aal1")).toEqual([]);
      expect(await orgs("super1", "aal1")).toEqual([]);
      expect(await orgs("admin", "aal2")).toEqual([ORG.A, ORG.B].sort()); // no team invites: admins lack roles.manage
      expect(await orgs("super1", "aal2")).toEqual([ORG.A, ORG.B, "null"].sort());
      expect(await as("anon", "aal1", (q) => fails(q("select id from public.invitations")))).toMatch(/permission denied/);
    });

    it("the link's fingerprint can be read by nobody signed in, superadmins included", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q("select token_hash from public.invitations")))).toMatch(/permission denied/);
      expect(await as("super1", "aal2", (q) => fails(q("select token_hash from public.invitations")))).toMatch(/permission denied/);
    });

    it("nobody writes invites directly; only through the invite functions", async () => {
      for (const [user, aal] of [["ownerA", "aal1"], ["super1", "aal2"]] as const) {
        expect(await as(user, aal, (q) => fails(q(
          `insert into public.invitations (org_id, email, client_role, token_hash) values ('${ORG.A}', 'x@example.test', 'member', '${sha("x")}')`))))
          .toMatch(/permission denied/);
        expect(await as(user, aal, (q) => fails(q(`update public.invitations set expires_at = now() + interval '1 year'`))))
          .toMatch(/permission denied/);
        expect(await as(user, aal, (q) => fails(q("delete from public.invitations")))).toMatch(/permission denied/);
      }
    });

    it("an Owner invites into their own company, as Member or as a second Owner", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(invite(q, ORG.A, "Second.Owner@Example.test", { client: "owner" })))).toBe(false);
      // The address is stored in lower case and the inviter is recorded.
      const row = await as("ownerA", "aal1", async (q) => {
        await invite(q, ORG.A, "Second.Owner@Example.test", { client: "owner" });
        return (await q("select email, client_role, invited_by, expires_at > now() + interval '6 days' as week from public.invitations where email like 'second%'"))[0];
      });
      expect(row).toEqual({ email: "second.owner@example.test", client_role: "owner", invited_by: U.ownerA, week: true });
    });

    it("Members, other clients, leads and unassigned or unverified staff cannot invite", async () => {
      const refused = (user: User, aal: Aal, org: string | null, opts = {}) =>
        as(user, aal, (q) => fails(invite(q, org, "x@example.test", opts)));
      expect(await refused("memberA", "aal1", ORG.A)).toMatch(/Not allowed/);
      expect(await refused("ownerB", "aal1", ORG.A)).toMatch(/Not allowed/);
      expect(await refused("lead", "aal1", ORG.L)).toMatch(/Not allowed/);
      expect(await refused("manager2", "aal2", ORG.A)).toMatch(/Not allowed/);
      expect(await refused("manager1", "aal1", ORG.A)).toMatch(/Not allowed/);
      expect(await refused("admin", "aal1", ORG.B)).toMatch(/Not allowed/);
      expect(await refused("anon", "aal1", ORG.A)).toMatch(/permission denied/);
      // Staff who reach the client can.
      expect(await refused("manager1", "aal2", ORG.A)).toBe(false);
      expect(await refused("admin", "aal2", ORG.B)).toBe(false);
    });

    it("only a superadmin, after two-factor, invites onto the team, and must give a name", async () => {
      const team = (user: User, aal: Aal, name: string | null = "Pat Lee") =>
        as(user, aal, (q) => fails(invite(q, null, "pat@example.test", { staff: "admin", name: name ?? undefined })));
      expect(await team("ownerA", "aal1")).toMatch(/Not allowed/);
      expect(await team("admin", "aal2")).toMatch(/Not allowed/);
      expect(await team("manager1", "aal2")).toMatch(/Not allowed/);
      expect(await team("super1", "aal1")).toMatch(/Not allowed/);
      expect(await team("super1", "aal2")).toBe(false);
      expect(await team("super1", "aal2", null)).toMatch(/check constraint/);
    });

    it("refuses someone already in, and inviting again replaces the open invite", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(invite(q, ORG.A, "memberA@example.test")))).toMatch(/already in the company/);
      expect(await as("super1", "aal2", (q) => fails(invite(q, null, "M1@example.test", { name: "M" })))).toMatch(/already on the team/);
      const rows = await as("ownerA", "aal1", async (q) => {
        await invite(q, ORG.A, "new.person@example.test", { client: "owner" });
        return q("select client_role, revoked_at is not null as closed from public.invitations where email = 'new.person@example.test' and org_id is not null order by created_at, closed desc");
      });
      expect(rows).toEqual([{ client_role: "member", closed: true }, { client_role: "owner", closed: false }]);
    });

    it("withdrawing: the same people who may invite", async () => {
      const revoke = (user: User, aal: Aal, inv = INV.A) => as(user, aal, (q) => fails(q("select public.revoke_invitation($1)", [inv])));
      expect(await revoke("memberA", "aal1")).toMatch(/Not allowed/);
      expect(await revoke("ownerB", "aal1")).toMatch(/Not allowed/);
      expect(await revoke("manager2", "aal2")).toMatch(/Not allowed/);
      expect(await revoke("ownerA", "aal1")).toBe(false);
      expect(await revoke("manager1", "aal2")).toBe(false);
      expect(await revoke("admin", "aal2", INV.TEAM)).toMatch(/Not allowed/);
      expect(await revoke("super1", "aal2", INV.TEAM)).toBe(false);
    });

    describe("accepting", () => {
      // Accepts as `user` (a signed-in person), then reads back what changed
      // as the database owner, then tries the same link a second time.
      // Everything is rolled back afterwards. Savepoints keep the transaction
      // usable after an expected error.
      const accept = async (user: string, token: string, setup?: string) => {
        const db = h.db;
        const asUser = async () => {
          await db.query("set local role authenticated");
          await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, aal: "aal1", role: "authenticated" })]);
        };
        const attempt = async () => {
          await db.query("savepoint try");
          await asUser();
          const error = await fails(db.query("select public.accept_invitation($1)", [sha(token)]));
          if (error) await db.query("rollback to savepoint try");
          await db.query("reset role");
          return error;
        };
        await db.query("begin");
        try {
          if (setup) await db.query(setup);
          const error = await attempt();
          const member = (await db.query(`select role, status from public.org_members where user_id = '${user}'`)).rows;
          const staff = (await db.query(`select role, full_name from public.staff_members where user_id = '${user}'`)).rows;
          const inv = (await db.query(`select accepted_by from public.invitations where token_hash = '${sha(token)}'`)).rows[0];
          const again = await attempt();
          return { error, member, staff, acceptedBy: inv?.accepted_by, again };
        } finally {
          await db.query("rollback");
        }
      };

      it("the invited person joins the company with the role, once", async () => {
        const r = await accept(NEW.person, TOKEN.A);
        expect(r.error).toBe(false);
        expect(r.member).toEqual([{ role: "member", status: "active" }]);
        expect(r.acceptedBy).toBe(NEW.person);
        expect(r.again).toMatch(/no longer valid/); // the link works once
      });

      it("a team invite makes the person a team member with the name given", async () => {
        const r = await accept(NEW.person, TOKEN.TEAM);
        expect(r.error).toBe(false);
        expect(r.staff).toEqual([{ role: "manager", full_name: "New Person" }]);
      });

      it("refused for another address, an unconfirmed address, after 7 days, or once withdrawn", async () => {
        expect((await accept(NEW.other, TOKEN.A)).error).toMatch(/different email/);
        expect((await accept(U.ownerB, TOKEN.A)).error).toMatch(/different email/);
        const unconfirmed = `update public.invitations set email = 'not.confirmed@example.test' where id = '${INV.A}'`;
        expect((await accept(NEW.unconfirmed, TOKEN.A, unconfirmed)).error).toMatch(/different email/);
        const expired = `update public.invitations set expires_at = now() - interval '1 second' where id = '${INV.A}'`;
        expect((await accept(NEW.person, TOKEN.A, expired)).error).toMatch(/no longer valid/);
        const withdrawn = `update public.invitations set revoked_at = now() where id = '${INV.A}'`;
        expect((await accept(NEW.person, TOKEN.A, withdrawn)).error).toMatch(/no longer valid/);
        expect((await accept(NEW.person, "made-up-token")).error).toMatch(/no longer valid/);
      });

      it("an Owner invited again as Member stays an Owner", async () => {
        const setup = `insert into public.org_members (org_id, user_id, role) values ('${ORG.A}', '${NEW.person}', 'owner')`;
        const r = await accept(NEW.person, TOKEN.A, setup);
        expect(r.member).toEqual([{ role: "owner", status: "active" }]);
      });

      it("signed-out visitors cannot accept", async () => {
        expect(await as("anon", "aal1", (q) => fails(q("select public.accept_invitation($1)", [sha(TOKEN.A)])))).toMatch(/permission denied/);
      });
    });

    it("invites and their acceptance are in the audit log, without the address or the fingerprint", async () => {
      const entry = await as("ownerA", "aal1", async (q) => {
        await invite(q, ORG.A, "audit.me@example.test");
        await q("reset role");
        return (await q("select action, actor_id, org_id, details from public.audit_log where action = 'invitations.insert' order by id desc limit 1"))[0];
      });
      expect(entry).toMatchObject({ action: "invitations.insert", actor_id: U.ownerA, org_id: ORG.A });
      const details = JSON.stringify(entry.details);
      expect(details).not.toContain("audit.me");
      expect((entry.details as { new: Record<string, unknown> }).new.token_hash).toBe("[redacted]");
    });

    it("the server key records how the email went out, and nothing else", async () => {
      expect(await as("server", "aal1", (q) => fails(q(`update public.invitations set sent_via = 'resend', last_sent_at = now() where id = '${INV.B}'`)))).toBe(false);
      expect(await as("server", "aal1", (q) => fails(q(`update public.invitations set expires_at = now() + interval '1 year'`)))).toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q(`select public.accept_invitation('${sha(TOKEN.B)}')`)))).toMatch(/permission denied/);
    });
  });

  // ------------------------------------------------------------------
  // Notifications and the tables around them
  // ------------------------------------------------------------------
  describe("notifications", () => {
    it("everyone reads only their own alerts", async () => {
      const users = (user: User, aal: Aal) => seen(user, aal, "public.notifications", "user_id");
      expect(await users("ownerA", "aal1")).toEqual([U.ownerA]);
      expect(await users("memberA", "aal1")).toEqual([U.memberA]);
      expect(await users("ownerB", "aal1")).toEqual([U.ownerB]);
      expect(await users("lead", "aal1")).toEqual([]);
      expect(await users("manager1", "aal2")).toEqual([U.manager1]);
      expect(await users("manager1", "aal1")).toEqual([]); // staff: nothing before two-factor
      expect(await users("manager2", "aal2")).toEqual([]);
      expect(await users("admin", "aal2")).toEqual([]);   // not even admins read other people's alerts
      expect(await users("super1", "aal2")).toEqual([]);
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.notifications")))).toMatch(/permission denied/);
    });

    it("a person archives and brings back their own notification; \"unread\" follows read_at by itself", async () => {
      const mine = `where id = '${N.ownerA}' returning unread, archived_at is not null as archived`;
      await as("ownerA", "aal1", async (q) => {
        expect(await q(`update public.notifications set archived_at = now() ${mine}`)).toEqual([{ unread: true, archived: true }]);
        expect(await q(`update public.notifications set read_at = now(), archived_at = null ${mine}`)).toEqual([{ unread: false, archived: false }]);
        expect(await q(`update public.notifications set read_at = null ${mine}`)).toEqual([{ unread: true, archived: false }]);
      });
      expect(await as("memberA", "aal1", (q) => count(q(`update public.notifications set archived_at = now() ${mine}`)))).toBe(0);
      expect(await as("ownerA", "aal1", (q) => fails(q("update public.notifications set unread = false")))).toMatch(/can only be updated to DEFAULT/);
    });

    it("a person marks their own alert read, and changes nothing else", async () => {
      expect(await as("ownerA", "aal1", (q) => count(q(`update public.notifications set read_at = now() where id = '${N.ownerA}' returning 1`)))).toBe(1);
      expect(await as("memberA", "aal1", (q) => count(q(`update public.notifications set read_at = now() where id = '${N.ownerA}' returning 1`)))).toBe(0);
      expect(await as("ownerA", "aal1", (q) => fails(q(`update public.notifications set title = 'x' where id = '${N.ownerA}'`)))).toMatch(/permission denied/);
    });

    it("only the server creates alerts, and only links inside the portal", async () => {
      const add = (link: string) =>
        `insert into public.notifications (user_id, kind, title, link) values ('${U.ownerA}', 'messages', 'Hi', '${link}')`;
      expect(await as("ownerA", "aal1", (q) => fails(q(add("/messages"))))).toMatch(/permission denied/);
      expect(await as("super1", "aal2", (q) => fails(q(add("/messages"))))).toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q(add("/messages"))))).toBe(false);
      expect(await as("server", "aal1", (q) => fails(q(add("https://evil.example"))))).toMatch(/check constraint/);
      expect(await as("server", "aal1", (q) => fails(q(add("//evil.example"))))).toMatch(/check constraint/);
      const badKind = `insert into public.notifications (user_id, kind, title) values ('${U.ownerA}', 'gossip', 'Hi')`;
      expect(await as("server", "aal1", (q) => fails(q(badKind)))).toMatch(/notification_kind/);
    });

    it("preferences: yours only; security alerts stay on; approvals and security never wait for the digest", async () => {
      const users = (user: User, aal: Aal) => seen(user, aal, "public.notification_preferences", "user_id");
      expect(await users("ownerA", "aal1")).toEqual([U.ownerA]);
      expect(await users("memberA", "aal1")).toEqual([]);
      expect(await users("ownerB", "aal1")).toEqual([U.ownerB]);
      expect(await users("manager1", "aal2")).toEqual([U.manager1]);
      expect(await users("manager1", "aal1")).toEqual([]);
      expect(await users("super1", "aal2")).toEqual([]);
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.notification_preferences")))).toMatch(/permission denied/);

      const pref = (kind: string, cols: string) => `insert into public.notification_preferences (kind, ${cols.split("=")[0]}) values ('${kind}', ${cols.split("=")[1]})`;
      expect(await as("memberA", "aal1", (q) => fails(q(pref("projects", "push=true"))))).toBe(false);
      expect(await as("memberA", "aal1", (q) => fails(q(pref("security", "email=false"))))).toMatch(/check constraint/);
      expect(await as("memberA", "aal1", (q) => fails(q(pref("approvals", "digest=true"))))).toMatch(/check constraint/);
      expect(await as("memberA", "aal1", (q) => fails(q(pref("results", "digest=true"))))).toBe(false);
      // Nobody writes someone else's choices.
      expect(await as("memberA", "aal1", (q) => fails(q(
        `insert into public.notification_preferences (user_id, kind) values ('${U.ownerA}', 'billing')`)))).toMatch(/row-level security/);
      expect(await as("memberA", "aal1", (q) => count(q(`update public.notification_preferences set sms = false where user_id = '${U.ownerA}' returning 1`)))).toBe(0);
      expect(await as("super1", "aal2", (q) => count(q(`delete from public.notification_preferences where user_id = '${U.ownerA}' returning 1`)))).toBe(0);
    });

    it("delivery records: staff who reach the client read them; clients never do", async () => {
      const ids = (user: User, aal: Aal) => seen(user, aal, "public.notification_deliveries", "id");
      expect(await ids("ownerA", "aal1")).toEqual([]);
      expect(await ids("memberA", "aal1")).toEqual([]);
      expect(await ids("ownerB", "aal1")).toEqual([]);
      expect(await ids("lead", "aal1")).toEqual([]);
      expect(await ids("manager1", "aal2")).toEqual([D.A]);
      expect(await ids("manager1", "aal1")).toEqual([]);
      expect(await ids("manager2", "aal2")).toEqual([]);
      expect(await ids("admin", "aal1")).toEqual([]);
      expect(await ids("super1", "aal1")).toEqual([]);
      expect(await ids("admin", "aal2")).toEqual([D.A, D.B, D.TEAM].sort());
      expect(await ids("super1", "aal2")).toEqual([D.A, D.B, D.TEAM].sort());
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.notification_deliveries")))).toMatch(/permission denied/);
    });

    it("delivery records: only the server writes them, and only the result columns change", async () => {
      const add = `insert into public.notification_deliveries (notification_id, user_id, org_id, channel) values ('${N.ownerA}', '${U.ownerA}', '${ORG.A}', 'push')`;
      expect(await as("super1", "aal2", (q) => fails(q(add)))).toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q(add)))).toBe(false);
      expect(await as("super1", "aal2", (q) => fails(q(`update public.notification_deliveries set status = 'delivered'`)))).toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q(`update public.notification_deliveries set status = 'delivered', provider = 'resend' where id = '${D.A}'`)))).toBe(false);
      expect(await as("server", "aal1", (q) => fails(q(`update public.notification_deliveries set channel = 'sms'`)))).toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q(`delete from public.notification_deliveries`)))).toMatch(/permission denied/);
    });

    it("push addresses: yours only", async () => {
      const users = (user: User, aal: Aal) => seen(user, aal, "public.push_subscriptions", "user_id");
      expect(await users("ownerA", "aal1")).toEqual([U.ownerA]);
      expect(await users("memberA", "aal1")).toEqual([]);
      expect(await users("ownerB", "aal1")).toEqual([U.ownerB]);
      expect(await users("manager1", "aal2")).toEqual([]);
      expect(await users("admin", "aal2")).toEqual([]);
      expect(await users("super1", "aal2")).toEqual([]);
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.push_subscriptions")))).toMatch(/permission denied/);
      const add = (user: string) => `insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values ('${user}', 'https://push.example.test/m', 'k', 'a')`;
      expect(await as("memberA", "aal1", (q) => fails(q(add(U.memberA))))).toBe(false);
      expect(await as("memberA", "aal1", (q) => fails(q(add(U.ownerA))))).toMatch(/row-level security/);
      expect(await as("memberA", "aal1", (q) => count(q(`delete from public.push_subscriptions where user_id = '${U.ownerA}' returning 1`)))).toBe(0);
      expect(await as("ownerA", "aal1", (q) => count(q(`delete from public.push_subscriptions where user_id = '${U.ownerA}' returning 1`)))).toBe(1);
    });

    it("text consent: you read your own; only the server adds; nobody edits or deletes, ever", async () => {
      const users = (user: User, aal: Aal) => seen(user, aal, "public.sms_consents", "user_id");
      expect(await users("ownerA", "aal1")).toEqual([U.ownerA]);
      expect(await users("memberA", "aal1")).toEqual([]);
      expect(await users("ownerB", "aal1")).toEqual([U.ownerB]);
      expect(await users("manager1", "aal2")).toEqual([]);
      expect(await users("admin", "aal2")).toEqual([]);
      expect(await users("super1", "aal2")).toEqual([]);
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.sms_consents")))).toMatch(/permission denied/);

      const optOut = `insert into public.sms_consents (user_id, phone, event, source) values ('${U.ownerA}', '+15555550101', 'opt_out', 'stop_reply')`;
      expect(await as("ownerA", "aal1", (q) => fails(q(optOut)))).toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q(optOut)))).toBe(false);
      // An opt-in must name the wording the person agreed to.
      expect(await as("server", "aal1", (q) => fails(q(
        `insert into public.sms_consents (user_id, phone, event, source) values ('${U.ownerA}', '+15555550101', 'opt_in', 'portal')`)))).toMatch(/check constraint/);
      expect(await as("ownerA", "aal1", (q) => fails(q("update public.sms_consents set phone = '+15555550199'")))).toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q("update public.sms_consents set phone = '+15555550199'")))).toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q("delete from public.sms_consents")))).toMatch(/permission denied/);
      // Even the database owner is stopped by the trigger.
      expect(await fails(h.db.query("update public.sms_consents set phone = '+15555550199'"))).toMatch(/never be changed or deleted/);
      expect(await fails(h.db.query("delete from public.sms_consents"))).toMatch(/never be changed or deleted/);
      expect(await fails(h.db.query("truncate public.sms_consents"))).toMatch(/never be changed or deleted/);
    });

    it("settings: yours only", async () => {
      const users = (user: User, aal: Aal) => seen(user, aal, "public.user_settings", "user_id");
      expect(await users("ownerA", "aal1")).toEqual([U.ownerA]);
      expect(await users("memberA", "aal1")).toEqual([]);
      expect(await users("ownerB", "aal1")).toEqual([U.ownerB]);
      expect(await users("manager1", "aal2")).toEqual([]);
      expect(await users("admin", "aal2")).toEqual([]);
      expect(await users("super1", "aal2")).toEqual([]);
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.user_settings")))).toMatch(/permission denied/);
      expect(await as("memberA", "aal1", (q) => fails(q("insert into public.user_settings (digest_hour) values (6)")))).toBe(false);
      expect(await as("memberA", "aal1", (q) => fails(q(`insert into public.user_settings (user_id) values ('${U.ownerA}')`)))).toMatch(/row-level security/);
      expect(await as("memberA", "aal1", (q) => count(q(`update public.user_settings set digest_hour = 1 where user_id = '${U.ownerA}' returning 1`)))).toBe(0);
      expect(await as("ownerA", "aal1", (q) => fails(q("update public.user_settings set digest_hour = 24")))).toMatch(/check constraint/);
    });
  });

  // ------------------------------------------------------------------
  // Viewing as a client: read-only everywhere.
  // ------------------------------------------------------------------
  describe("view as client", () => {
    let headers: Record<string, string>;
    beforeAll(async () => {
      const session = await as("super1", "aal2", async (q) => {
        const sid = (await q("select public.start_view_as($1, $2) as id", [ORG.A, "Helping the client with their team list"]))[0].id as string;
        await q("reset role");
        await q("commit");
        await q("begin");
        return sid;
      });
      headers = { "x-view-as": session };
    });
    const viewing = <T>(fn: (q: Query) => Promise<T>) => as("super1", "aal2", fn, undefined, headers);

    it("sees A's invites only, and cannot invite, withdraw or accept", async () => {
      expect(await viewing(async (q) => (await q("select distinct org_id::text as o from public.invitations")).map((r) => r.o))).toEqual([ORG.A]);
      expect(await viewing((q) => fails(invite(q, ORG.A, "x@example.test")))).toMatch(/Not allowed/);
      expect(await viewing((q) => fails(q("select public.revoke_invitation($1)", [INV.A])))).toMatch(/Not allowed/);
      expect(await viewing((q) => fails(q("select public.accept_invitation($1)", [sha(TOKEN.A)])))).toMatch(/no longer valid/);
    });

    it("cannot change their own alerts, preferences, push addresses or settings", async () => {
      expect(await viewing((q) => fails(q("insert into public.notification_preferences (kind) values ('projects')")))).toMatch(/row-level security/);
      expect(await viewing((q) => fails(q("insert into public.user_settings (digest_hour) values (6)")))).toMatch(/row-level security/);
      expect(await viewing((q) => fails(q(
        "insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://push.example.test/s', 'k', 'a')")))).toMatch(/row-level security/);
      expect(await viewing((q) => count(q("update public.notifications set read_at = now() returning 1")))).toBe(0);
    });
  });
});
