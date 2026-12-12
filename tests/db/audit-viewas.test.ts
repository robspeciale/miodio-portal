// Database tests for the audit log screen, view as client, and the client
// Owner's access page (migration 20261208001700 and the tables it relies on).
//
// For every sample role they check what the DATABASE lets each person do:
//   * public.view_as_current()      answers only inside a live view-as session;
//   * public.log_view_as_page()     writes "view_as.page" only while viewing;
//   * public.record_audit_export()  only audit.view holders (admins and
//                                   superadmins after two-factor) can record
//                                   an export, and a typed email is hidden;
//   * the access page's two lists (impersonation_sessions and
//     vault_access_log): the company's Owner sees their own, a Member,
//     another company, a lead, an unassigned manager and a signed-out
//     visitor see nothing; nothing shows while viewing as a client;
//   * the audit log itself: only admins and superadmins after two-factor.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, type User, createHarness, fails } from "./harness";

const h = createHarness("portal_test_audit_viewas");
const as = h.as;

// Fixed ids for the sessions written before the tests.
const LIVE = "e0000000-0000-4000-8000-0000000000a1"; // super1 viewing client A, live
const ENDED = "e0000000-0000-4000-8000-0000000000a2"; // super2 viewed client A, ended
const B_SESSION = "e0000000-0000-4000-8000-0000000000b1"; // super1 viewed client B, ended
const ITEM_A = "f0000000-0000-4000-8000-0000000000a1"; // a saved login of client A (id only)
const ITEM_B = "f0000000-0000-4000-8000-0000000000b1";

const viewingA = { "x-view-as": LIVE };

// Every sample account that is not a superadmin, with the two-factor level
// it normally has (clients never need it; staff are tested after it).
const OTHERS: [User, "aal1" | "aal2"][] = [
  ["ownerA", "aal1"], ["memberA", "aal1"], ["ownerB", "aal1"], ["lead", "aal1"],
  ["manager1", "aal2"], ["manager2", "aal2"], ["admin", "aal2"], ["admin", "aal1"],
];

describe.skipIf(!ADMIN_URL)("audit log screen, view as client and the access page", () => {
  beforeAll(async () => {
    await h.setup();
    // Sessions and saved-login events, written as the database owner.
    await h.db.query(
      `insert into public.impersonation_sessions (id, superadmin_id, superadmin_name, org_id, reason, ended_at) values
         ($1, $4, 'Super One', $6, 'Checking how the new invoice displays', null),
         ($2, $5, 'Super Two', $6, 'Looking at the approval inbox layout', now()),
         ($3, $4, 'Super One', $7, 'Client B asked about a missing file', now())`,
      [LIVE, ENDED, B_SESSION, U.super1, U.super2, ORG.A, ORG.B],
    );
    await h.db.query(
      `insert into public.vault_access_log (org_id, item_id, system_name, action, actor_id, actor_name, actor_is_staff, reason) values
         ($1, $3, 'Google Workspace admin', 'reveal', $5, 'Manager One', true, 'Reconnect the calendar after a password change'),
         ($1, $3, 'Google Workspace admin', 'add', $6, 'Owner A', false, null),
         ($2, $4, 'Stripe dashboard', 'reveal', $7, 'Admin', true, 'Check the payout settings for the client')`,
      [ORG.A, ORG.B, ITEM_A, ITEM_B, U.manager1, U.ownerA, U.admin],
    );
  }, 60_000);
  afterAll(() => h.teardown());

  // -------------------------------------------------------------------------
  describe("view_as_current", () => {
    const current = (user: User, aal: "aal1" | "aal2", headers?: Record<string, string>) =>
      as(user, aal, (q) => q("select session_id, org_id, org_name, reason from public.view_as_current()"), undefined, headers);

    it("answers the superadmin inside their own live session", async () => {
      expect(await current("super1", "aal2", viewingA)).toEqual([
        { session_id: LIVE, org_id: ORG.A, org_name: "Client A", reason: "Checking how the new invoice displays" },
      ]);
    });

    it("answers nothing without the header, without two-factor, or for an ended or borrowed session", async () => {
      expect(await current("super1", "aal2")).toEqual([]);
      expect(await current("super1", "aal1", viewingA)).toEqual([]);
      expect(await current("super2", "aal2", { "x-view-as": ENDED })).toEqual([]);
      expect(await current("super2", "aal2", viewingA)).toEqual([]); // super1's session
      expect(await current("super1", "aal2", { "x-view-as": "not-a-uuid" })).toEqual([]);
      const expire = `update public.impersonation_sessions set expires_at = now() - interval '1 second' where id = '${LIVE}'`;
      expect(await as("super1", "aal2", (q) => q("select * from public.view_as_current()"), expire, viewingA)).toEqual([]);
    });

    it("answers nothing for every other role, even with the header", async () => {
      for (const [user, aal] of OTHERS) expect(await current(user, aal, viewingA), `${user} ${aal}`).toEqual([]);
    });

    it("cannot be called signed out", async () => {
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.view_as_current()")))).toMatch(/permission denied/);
    });
  });

  // -------------------------------------------------------------------------
  describe("log_view_as_page", () => {
    it("records the page in the audit log while viewing", async () => {
      const rows = await as("super1", "aal2", async (q) => {
        await q("select public.log_view_as_page('/projects/a0000000-0000-4000-8000-00000000000a')");
        await q("reset role");
        return q("select actor_id, actor_role, org_id, action, target_id, details from public.audit_log where action = 'view_as.page'");
      }, undefined, viewingA);
      expect(rows).toEqual([{
        actor_id: U.super1, actor_role: "superadmin", org_id: ORG.A, action: "view_as.page", target_id: LIVE,
        details: { path: "/projects/a0000000-0000-4000-8000-00000000000a" },
      }]);
    });

    it("refuses anyone who is not viewing, and odd addresses", async () => {
      for (const [user, aal] of [...OTHERS, ["super1", "aal2"], ["super1", "aal1"]] as [User, "aal1" | "aal2"][]) {
        expect(await as(user, aal, (q) => fails(q("select public.log_view_as_page('/home')"))), `${user} ${aal}`).toMatch(/Not viewing/);
      }
      expect(await as("super1", "aal2", (q) => fails(q("select public.log_view_as_page('/home?x=<script>')")), undefined, viewingA))
        .toMatch(/Not a page address/);
      expect(await as("anon", "aal1", (q) => fails(q("select public.log_view_as_page('/home')")))).toMatch(/permission denied/);
    });
  });

  // -------------------------------------------------------------------------
  describe("record_audit_export", () => {
    const exportAs = (user: User, aal: "aal1" | "aal2", headers?: Record<string, string>) =>
      as(user, aal, async (q) => {
        await q(`select public.record_audit_export('{"org": null, "person_email": "dana@client.test", "action": "vault"}'::jsonb, 12)`);
        await q("reset role");
        return q("select actor_id, action, summary, details from public.audit_log where action = 'audit.export'");
      }, undefined, headers);

    it("admins and superadmins after two-factor record an export, with the typed email hidden", async () => {
      for (const user of ["admin", "super1"] as const) {
        expect(await exportAs(user, "aal2")).toEqual([{
          actor_id: U[user], action: "audit.export", summary: "Exported 12 audit log entries to CSV",
          details: { filters: { org: null, person_email: "[redacted]", action: "vault" }, rows: 12 },
        }]);
      }
    });

    it("everyone else is refused, including a superadmin viewing as a client", async () => {
      const refused: [User, "aal1" | "aal2", Record<string, string>?][] = [
        ["ownerA", "aal1"], ["memberA", "aal1"], ["ownerB", "aal1"], ["lead", "aal1"],
        ["manager1", "aal2"], ["manager2", "aal2"], ["admin", "aal1"], ["super1", "aal1"], ["super1", "aal2", viewingA],
      ];
      for (const [user, aal, headers] of refused) {
        expect(await exportAs(user, aal, headers).catch((e: Error) => e.message), `${user} ${aal}`).toMatch(/Not allowed/);
      }
      expect(await as("anon", "aal1", (q) => fails(q("select public.record_audit_export('{}'::jsonb, 1)")))).toMatch(/permission denied/);
    });
  });

  // -------------------------------------------------------------------------
  describe("the Owner's access page", () => {
    const sessions = (user: User, aal: "aal1" | "aal2", headers?: Record<string, string>) =>
      as(user, aal, async (q) => (await q("select id from public.impersonation_sessions order by id")).map((r) => r.id), undefined, headers);
    const vault = (user: User, aal: "aal1" | "aal2", headers?: Record<string, string>) =>
      as(user, aal, async (q) => (await q("select org_id, system_name, action, actor_name, reason from public.vault_access_log order by id")), undefined, headers);

    it("client A's Owner sees every view-as session of A, with the name and reason", async () => {
      expect(await sessions("ownerA", "aal1")).toEqual([LIVE, ENDED]);
      const named = await as("ownerA", "aal1", (q) => q("select superadmin_name, reason from public.impersonation_sessions order by started_at, id"));
      expect(named).toContainEqual({ superadmin_name: "Super One", reason: "Checking how the new invoice displays" });
    });

    it("client A's Owner sees who opened A's saved logins, and why", async () => {
      expect(await vault("ownerA", "aal1")).toEqual([
        { org_id: ORG.A, system_name: "Google Workspace admin", action: "reveal", actor_name: "Manager One", reason: "Reconnect the calendar after a password change" },
        { org_id: ORG.A, system_name: "Google Workspace admin", action: "add", actor_name: "Owner A", reason: null },
      ]);
    });

    it("a Member, another company, a lead and an unassigned manager see none of A's", async () => {
      expect(await sessions("memberA", "aal1")).toEqual([]);
      expect(await vault("memberA", "aal1")).toEqual([]);
      expect(await sessions("ownerB", "aal1")).toEqual([B_SESSION]);
      expect((await vault("ownerB", "aal1")).map((r) => r.org_id)).toEqual([ORG.B]);
      expect(await sessions("lead", "aal1")).toEqual([]);
      expect(await vault("lead", "aal1")).toEqual([]);
      expect(await sessions("manager2", "aal2")).toEqual([]);
      expect(await vault("manager2", "aal2")).toEqual([]);
    });

    it("the team: the assigned manager sees A's saved-login log but not view-as sessions; admins see all after two-factor", async () => {
      expect(await sessions("manager1", "aal2")).toEqual([]);
      expect((await vault("manager1", "aal2")).map((r) => r.org_id)).toEqual([ORG.A, ORG.A]);
      expect(await vault("manager1", "aal1")).toEqual([]);
      expect(await sessions("admin", "aal2")).toEqual([LIVE, ENDED, B_SESSION].sort());
      expect(await sessions("admin", "aal1")).toEqual([]);
      expect(await sessions("super1", "aal2")).toEqual([LIVE, ENDED, B_SESSION].sort());
      expect(await sessions("super1", "aal1")).toEqual([]);
    });

    it("nothing shows while viewing as a client, and nothing for signed-out visitors", async () => {
      expect(await sessions("super1", "aal2", viewingA)).toEqual([]);
      expect(await vault("super1", "aal2", viewingA)).toEqual([]);
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.impersonation_sessions")))).toMatch(/permission denied/);
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.vault_access_log")))).toMatch(/permission denied/);
    });

    it("nobody can change or remove those records, the Owner and superadmins included", async () => {
      for (const [user, aal] of [["ownerA", "aal1"], ["super1", "aal2"]] as [User, "aal1" | "aal2"][]) {
        expect(await as(user, aal, (q) => fails(q(`update public.impersonation_sessions set reason = 'changed afterwards' where id = '${LIVE}'`))))
          .toMatch(/permission denied/);
        expect(await as(user, aal, (q) => fails(q("delete from public.vault_access_log")))).toMatch(/permission denied/);
      }
    });
  });

  // -------------------------------------------------------------------------
  describe("writes while viewing", () => {
    // The portal turns this refusal (Postgres code 42501) into the friendly
    // "read only while viewing" message (src/lib/view-as/session.ts).
    it("a reply in the client's conversation is refused with code 42501", async () => {
      const thread = "d0000000-0000-4000-8000-0000000000a1";
      const setup = `insert into public.threads (id, org_id, subject, created_by) values ('${thread}', '${ORG.A}', 'Invoice', '${U.ownerA}')`;
      const code = await as("super1", "aal2", async (q) => {
        try {
          await q(`insert into public.messages (org_id, thread_id, body) values ('${ORG.A}', '${thread}', 'should not be stored')`);
          return "stored";
        } catch (e) {
          return (e as { code?: string }).code;
        }
      }, setup, viewingA);
      expect(code).toBe("42501");
      // The client's Owner can post there (the refusal is about viewing, not the thread).
      expect(await as("ownerA", "aal1", (q) => q(`insert into public.messages (org_id, thread_id, body) values ('${ORG.A}', '${thread}', 'hello') returning id`), setup)).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  describe("the audit log screen", () => {
    const count = (user: User, aal: "aal1" | "aal2", headers?: Record<string, string>) =>
      as(user, aal, async (q) => (await q("select count(*)::int as n from public.audit_log"))[0].n as number, undefined, headers);

    it("only admins and superadmins after two-factor read entries", async () => {
      expect(await count("admin", "aal2")).toBeGreaterThan(0);
      expect(await count("super1", "aal2")).toBeGreaterThan(0);
      for (const [user, aal] of [...OTHERS.filter(([u, a]) => !(u === "admin" && a === "aal2")), ["super1", "aal1"]] as [User, "aal1" | "aal2"][]) {
        expect(await count(user, aal), `${user} ${aal}`).toBe(0);
      }
      expect(await count("super1", "aal2", viewingA)).toBe(0); // the client's view has no audit log
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.audit_log")))).toMatch(/permission denied/);
    });
  });
});
