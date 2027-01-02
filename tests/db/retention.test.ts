// Database tests for data retention (migration 20261213104000): who reads
// and changes what, the warnings (once, 30 days ahead, cancelled when the
// clock moves or a hold is set), the deletions (past their limit: gone;
// within it or on hold: kept), the records that stay 7 years, the
// clean-up of rows that belong to no company, the company export, and the
// fix that lets a user be deleted while never-edited rows name them.
// Harness and sample accounts: tests/db/harness.ts.
//
// The clock: the database never lets a caller move "now" forward, so the
// tests move the DATA back in time instead (work ended 3 years ago, a
// warning written 31 days ago, ...).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query, type User } from "./harness";

const h = createHarness("portal_test_retention");
const as = h.as;

const id = (n: number) => `e7000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// Sign-in claims with an authenticator code entered `age` seconds ago
// (the "fresh two-factor check" every retention action asks for).
const fresh = (q: Query, user: keyof typeof U, age = 10) => {
  const now = Math.floor(Date.now() / 1000);
  return q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({
    sub: U[user], aal: "aal2", role: "authenticated",
    amr: [{ method: "password", timestamp: now - 3600 }, { method: "totp", timestamp: now - age }],
  })]);
};

// Company A's project data: a project, a thread with a message, an
// approval with a decision by Owner A, a file, an automation with runs.
const PROJECT_DATA = `
  insert into public.projects (id, org_id, name, status) values ('${id(1)}', '${ORG.A}', 'Site', 'done');
  insert into public.threads (id, org_id, subject) values ('${id(2)}', '${ORG.A}', 'Hello');
  insert into public.messages (org_id, thread_id, author_id, kind, body) values ('${ORG.A}', '${id(2)}', '${U.ownerA}', 'client', 'Hi');
  insert into public.approval_items (id, org_id, title) values ('${id(3)}', '${ORG.A}', 'Copy');
  insert into public.approval_versions (id, org_id, item_id, version, content) values ('${id(4)}', '${ORG.A}', '${id(3)}', 1, 'v1');
  insert into public.approval_decisions (org_id, item_id, version_id, decision, decided_by) values
    ('${ORG.A}', '${id(3)}', '${id(4)}', 'approved', '${U.ownerA}');
  insert into public.files (id, org_id, name, size_bytes, mime_type, sha256, storage_path) values
    ('${id(5)}', '${ORG.A}', 'a.pdf', 10, 'application/pdf', repeat('a', 64), '${ORG.A}/x/a.pdf');
  insert into public.automations (id, org_id, name) values ('${id(6)}', '${ORG.A}', 'Bot');
  insert into public.automation_runs (org_id, automation_id, external_id, result, tasks_done, minutes_saved, finished_at)
    select '${ORG.A}', '${id(6)}', 'r' || g, 'success', 1, 1, now() from generate_series(1, 5) g;
`;
// Company A's work ended 3 years ago (2 years is the project-data limit).
const A_ENDED_LONG_AGO = `update public.organizations set status = 'past', work_ended_at = now() - interval '3 years' where id = '${ORG.A}';`;
// Its warning went out 31 days ago (the full 30 days have run).
const NOTICE_RAN = `update public.retention_notices set noticed_at = now() - interval '31 days',
  delete_after = now() - interval '1 day', sent_at = now() - interval '31 days' where org_id = '${ORG.A}' and status = 'pending';`;

const due = (q: Query) => q(`select org_id::text as org, class, action from public.retention_due() order by 1, 2`);
// Runs one statement as the database owner (a test's own arrangement),
// then goes back to the server's role.
const asOwner = async (q: Query, sql: string) => {
  await q("reset role");
  await q(sql);
  await q("set local role service_role");
};
// What retention_delete and retention_purge answer.
type Res = { deleted?: boolean; done?: boolean; reason?: string; more?: boolean; counts: Record<string, number> };
const res0 = (rows: Record<string, unknown>[]) => rows[0].r as Res;
const count = async (q: Query, sql: string) => Number((await q(sql))[0].n);

describe.skipIf(!ADMIN_URL)("data retention", () => {
  beforeAll(() => h.setup());
  afterAll(() => h.teardown());

  describe("who reads the retention tables", () => {
    it("only superadmins (retention.manage, after two-factor) read periods, holds, warnings and runs", async () => {
      for (const table of ["retention_settings", "retention_holds", "retention_notices", "retention_runs"]) {
        const setup = `insert into public.retention_holds (org_id, reason) values ('${ORG.B}', 'Dispute open');
          insert into public.retention_notices (org_id, class, due_at, delete_after) values ('${ORG.B}', 'records', now(), now());
          insert into public.retention_runs (trigger) values ('cron');`;
        const super1 = await as("super1", "aal2", async (q) => count(q, `select count(*) as n from public.${table}`), setup);
        expect(super1).toBeGreaterThan(0);
        for (const [user, aal] of [["super1", "aal1"], ["admin", "aal2"], ["manager1", "aal2"], ["ownerA", "aal1"], ["lead", "aal1"]] as const) {
          expect(await as(user, aal, async (q) => count(q, `select count(*) as n from public.${table}`), setup)).toBe(0);
        }
      }
      expect(await as("anon", "aal1", (q) => fails(q("select * from public.retention_settings")))).toMatch(/permission denied/);
    });

    it("nobody signed in writes them directly, superadmins included", async () => {
      for (const sql of [
        `insert into public.retention_settings (class, days, effective_from) values ('records', 1, now())`,
        `update public.retention_settings set days = 1`,
        `delete from public.retention_settings`,
        `insert into public.retention_holds (org_id, reason) values ('${ORG.A}', 'reason here')`,
        `update public.retention_notices set status = 'done'`,
        `insert into public.retention_runs (trigger) values ('manual')`,
        `insert into public.data_exports (org_id) values ('${ORG.A}')`,
      ]) {
        expect(await as("super1", "aal2", (q) => fails(q(sql)))).toMatch(/permission denied/);
      }
    });

    it("exports: the company's Owner, admins and superadmins read them; Members and other companies do not", async () => {
      const setup = `insert into public.data_exports (org_id) values ('${ORG.A}');`;
      const n = (user: User) => as(user, "aal2", async (q) => count(q, "select count(*) as n from public.data_exports"), setup);
      expect(await n("ownerA")).toBe(1);
      expect(await n("admin")).toBe(1);
      expect(await n("super1")).toBe(1);
      expect(await n("memberA")).toBe(0);
      expect(await n("ownerB")).toBe(0);
      expect(await n("manager1")).toBe(0);   // managers do not hold data.export
    });

    it("the server's functions are refused to signed-in people", async () => {
      for (const sql of [
        "select * from public.retention_due()",
        `select public.retention_delete('${ORG.A}', 'project_data')`,
        "select public.retention_purge()",
        `select * from public.retention_assets('${ORG.A}', 'project_data')`,
      ]) {
        expect(await as("super1", "aal2", (q) => fails(q(sql)))).toMatch(/permission denied/);
      }
    });
  });

  describe("superadmin actions (retention.manage, fresh two-factor, audited)", () => {
    it("need a superadmin with an authenticator code from the last 5 minutes", async () => {
      const act = `select public.retention_set_hold('${ORG.A}', 'Dispute open')`;
      expect(await as("admin", "aal2", async (q) => { await fresh(q, "admin"); return fails(q(act)); })).toMatch(/Not allowed/);
      expect(await as("ownerA", "aal1", (q) => fails(q(act)))).toMatch(/Not allowed/);
      expect(await as("super1", "aal2", (q) => fails(q(act)))).toMatch(/fresh two-factor/);       // no code at all
      expect(await as("super1", "aal2", async (q) => { await fresh(q, "super1", 600); return fails(q(act)); })).toMatch(/fresh two-factor/);
      expect(await as("super1", "aal2", async (q) => { await fresh(q, "super1"); return fails(q(act)); })).toBe(false);
    });

    it("a longer period starts now; a shorter one 30 days later; both are audited", async () => {
      const r = await as("super1", "aal2", async (q) => {
        await fresh(q, "super1");
        const longer = (await q(`select public.retention_set_period('project_data', 1000) - now() as d`))[0].d;
        const shorter = (await q(`select extract(day from public.retention_set_period('clicks', 100) - now())::int as d`))[0].d;
        const audit = await count(q, `select count(*) as n from public.audit_log where action = 'retention.period'`);
        const rows = await count(q, `select count(*) as n from public.retention_settings`);
        return { longer, shorter, audit, rows };
      });
      expect(r.longer).toEqual({});          // zero interval: in force at once
      expect(r.shorter).toBe(30);            // 30 days from now
      expect(r.audit).toBe(2);
      expect(r.rows).toBe(16);               // 14 starting rows + 2 changes: never edited
    });

    it("pause and hold are audited; only retention.manage changes the retention settings row", async () => {
      const r = await as("super1", "aal2", async (q) => {
        await fresh(q, "super1");
        await q(`select public.retention_set_paused(true)`);
        await q(`select public.retention_set_hold('${ORG.A}', 'Dispute open')`);
        await q(`select public.retention_lift_hold('${ORG.A}')`);
        return {
          paused: (await q(`select value ->> 'paused' as p from public.settings where key = 'retention'`))[0].p,
          actions: (await q(`select action from public.audit_log where action like 'retention.%' order by id`)).map((x) => x.action),
        };
      });
      expect(r.paused).toBe("true");
      expect(r.actions).toEqual(["retention.paused", "retention.hold", "retention.hold_lifted"]);
      // An admin holds settings.manage but not retention.manage.
      expect(await as("admin", "aal2", (q) => fails(q(
        `update public.settings set value = '{"paused": true, "batch_size": 1000}' where key = 'retention'`)))).toMatch(/superadmin/);
    });

    it("early deletion: past clients and leads only, within 30 days", async () => {
      const early = (org: string, days: number) => as("super1", "aal2", async (q) => {
        await fresh(q, "super1");
        return fails(q(`select public.retention_request_early('${org}', current_date + ${days})`));
      }, `update public.organizations set status = 'past', work_ended_at = now() where id = '${ORG.B}'`);
      expect(await early(ORG.A, 5)).toMatch(/past client or a lead/);   // A is a current client
      expect(await early(ORG.B, 45)).toMatch(/30 days/);
      expect(await early(ORG.B, 5)).toBe(false);
      expect(await early(ORG.L, 0)).toBe(false);
    });
  });

  describe("warnings", () => {
    it("go out 30 days ahead, once, and only for data near its limit", async () => {
      const r = await as("server", "aal1", async (q) => {
        const first = await due(q);
        const second = await due(q);
        const notices = await count(q, `select count(*) as n from public.retention_notices`);
        return { first, second, notices };
      }, `${PROJECT_DATA}
          update public.organizations set status = 'past', work_ended_at = now() - interval '2 years' + interval '10 days' where id = '${ORG.A}';
          update public.organizations set status = 'past', work_ended_at = now() - interval '1 year' where id = '${ORG.B}';`);
      // A is due in 10 days: warned. B is a year away: nothing. The lead was active today: nothing.
      expect(r.first).toEqual([{ org: ORG.A, class: "project_data", action: "notice" }]);
      expect(r.second).toEqual(r.first);   // still to send, but no second warning row
      expect(r.notices).toBe(1);
    });

    it("once sent, the warning is not sent again, and nothing is deleted before its 30 days", async () => {
      const r = await as("server", "aal1", async (q) => {
        await due(q);
        await q(`select public.retention_notice_sent(id) from public.retention_notices`);
        const after = await due(q);
        const early = await q(`select public.retention_delete('${ORG.A}', 'project_data') as r`);
        return { after, early: early[0].r, projects: await count(q, `select count(*) as n from public.projects`) };
      }, `${PROJECT_DATA} ${A_ENDED_LONG_AGO}`);
      expect(r.after).toEqual([]);
      expect(r.early).toEqual({ deleted: false, reason: "notice_running" });
      expect(r.projects).toBe(1);
    });

    it("a lead's sign-in cancels the warning", async () => {
      const r = await as("server", "aal1", async (q) => {
        const before = await due(q);
        await asOwner(q, `update auth.users set last_sign_in_at = now() where id = '${U.lead}'`);
        const after = await due(q);
        return { before, after, status: (await q(`select status from public.retention_notices`))[0].status };
      }, `update public.organizations set last_activity_at = now() - interval '2 years' where id = '${ORG.L}'`);
      expect(r.before).toEqual([{ org: ORG.L, class: "lead_data", action: "notice" }]);
      expect(r.after).toEqual([]);
      expect(r.status).toBe("cancelled");
    });

    it("a client on hold gets no warning, and a hold cancels an open one", async () => {
      const r = await as("server", "aal1", async (q) => {
        const first = await due(q);
        await asOwner(q, `insert into public.retention_holds (org_id, reason) values ('${ORG.A}', 'Dispute open')`);
        const held = await due(q);
        return { first, held, status: (await q(`select status from public.retention_notices`))[0].status };
      }, `${PROJECT_DATA} ${A_ENDED_LONG_AGO}`);
      expect(r.first).toEqual([{ org: ORG.A, class: "project_data", action: "notice" }]);
      expect(r.held).toEqual([]);
      expect(r.status).toBe("cancelled");
    });

    it("saved logins are warned the day work ends", async () => {
      const r = await as("server", "aal1", (q) => due(q),
        `insert into public.vault_items (org_id, system_name) values ('${ORG.B}', 'WordPress');
         update public.organizations set status = 'past', work_ended_at = now() where id = '${ORG.B}';`);
      expect(r).toContainEqual({ org: ORG.B, class: "saved_logins", action: "notice" });
    });
  });

  describe("deletions", () => {
    it("project data past its limit goes, with files listed for storage and the company's accounts", async () => {
      const r = await as("server", "aal1", async (q) => {
        await due(q);
        await q(NOTICE_RAN);
        const action = await due(q);
        const assets = await q(`select bucket, path from public.retention_assets('${ORG.A}', 'project_data') where path is not null`);
        // Batches of 2: the automation runs need three calls.
        const calls: Res[] = [];
        for (let i = 0; i < 6; i++) {
          const res = res0(await q(`select public.retention_delete('${ORG.A}', 'project_data', now(), 2) as r`));
          calls.push(res);
          if (res.done) break;
        }
        const last = calls[calls.length - 1];
        const left = await count(q, `select (select count(*) from public.projects) + (select count(*) from public.messages)
          + (select count(*) from public.approval_items) + (select count(*) from public.files)
          + (select count(*) from public.automation_runs) + (select count(*) from public.org_members where org_id = '${ORG.A}') as n`);
        const org = await count(q, `select count(*) as n from public.organizations where id = '${ORG.A}'`);
        const notice = (await q(`select status, pending_user_ids::text[] as users, counts from public.retention_notices`))[0] as
          { status: string; users: string[]; counts: Record<string, number> };
        const audit = await q(`select action, details from public.audit_log where action like 'retention.%' or action like '%.delete'`);
        const usersAction = await due(q);
        return { action, assets, calls: calls.length, last, left, org, notice, audit, usersAction };
      }, `${PROJECT_DATA} ${A_ENDED_LONG_AGO}`);
      expect(r.action).toEqual([{ org: ORG.A, class: "project_data", action: "delete" }]);
      expect(r.assets).toEqual([{ bucket: "org-files", path: `${ORG.A}/x/a.pdf` }]);
      expect(r.calls).toBe(3);   // runs 2, 2, then 1 with the messages and the rest
      expect(r.last.done).toBe(true);
      expect(r.left).toBe(0);
      expect(r.org).toBe(0);     // no records: the company row goes too
      expect(r.notice.status).toBe("done");
      expect(r.notice.users.sort()).toEqual([U.ownerA, U.memberA].sort());
      expect(r.notice.counts.automation_runs).toBe(5);
      // One summary entry; no per-row copies of the deleted data.
      expect(r.audit.map((a) => a.action)).toEqual(["retention.delete"]);
      expect(r.usersAction).toEqual([{ org: ORG.A, class: "project_data", action: "users" }]);
    });

    it("the accounts can then be deleted, decisions and audit entries and all (the stage 1 gap)", async () => {
      const r = await as("server", "aal1", async (q) => {
        await due(q);
        await q(NOTICE_RAN);
        await q(`select public.retention_delete('${ORG.A}', 'project_data')`);
        await q(`reset role`);
        await q(`delete from auth.users where id in ('${U.ownerA}', '${U.memberA}')`);
        await q(`set local role service_role`);
        await q(`select public.retention_users_removed(id, array['${U.ownerA}', '${U.memberA}']::uuid[]) from public.retention_notices`);
        return { action: await due(q), sms: (await q(`select user_id from public.sms_consents`))[0].user_id };
      }, `${PROJECT_DATA} ${A_ENDED_LONG_AGO}
          insert into public.sms_consents (user_id, phone, event, wording_version, source) values ('${U.ownerA}', '+15550000000', 'opt_in', 'v1', 'portal');`);
      expect(r.action).toEqual([]);
      expect(r.sms).toBeNull();
    });

    it("deleting a user works on its own too, and never-edited rows still refuse any other change", async () => {
      await as("server", "aal1", async (q) => {
        await q("reset role");
        // Member A has an approval decision, a consent record and audit entries.
        await q(`delete from auth.users where id = '${U.memberA}'`);
        expect((await q(`select decided_by from public.approval_decisions`))[0].decided_by).toBeNull();
        expect(await count(q, `select count(*) as n from public.audit_log where actor_id is null and action = 'test'`)).toBe(1);
        // A real edit is still refused (each try inside its own savepoint).
        const refused = async (sql: string) => {
          await q("savepoint s");
          const out = await fails(q(sql));
          await q("rollback to savepoint s");
          return out;
        };
        expect(await refused(`update public.approval_decisions set decision = 'changes_requested'`)).toMatch(/never be changed/);
        expect(await refused(`update public.approval_decisions set decided_by = null, note = 'x'`)).toMatch(/never be changed/);
        expect(await refused(`update public.audit_log set actor_id = null`)).toMatch(/never be changed/);
      }, `insert into public.approval_items (id, org_id, title) values ('${id(30)}', '${ORG.A}', 'Copy');
          insert into public.approval_versions (id, org_id, item_id, version, content) values ('${id(31)}', '${ORG.A}', '${id(30)}', 1, 'v1');
          insert into public.approval_decisions (org_id, item_id, version_id, decision, decided_by) values
            ('${ORG.A}', '${id(30)}', '${id(31)}', 'approved', '${U.memberA}');
          insert into public.sms_consents (user_id, phone, event, wording_version, source) values ('${U.memberA}', '+15550000001', 'opt_in', 'v1', 'portal');
          insert into public.audit_log (actor_id, action, summary) values ('${U.memberA}', 'test', 'x');
          insert into public.audit_log (actor_id, action, summary) values ('${U.super1}', 'test2', 'x');`);
      // Emptying a user link while that user still exists is refused.
      expect(await as("server", "aal1", async (q) => { await q("reset role"); return fails(q(`update public.audit_log set actor_id = null`)); },
        `insert into public.audit_log (actor_id, action, summary) values ('${U.super1}', 'test', 'x')`)).toMatch(/never be changed/);
    });

    it("records stay when project data goes, and the company is not warned again", async () => {
      const r = await as("server", "aal1", async (q) => {
        await due(q);
        await q(NOTICE_RAN);
        await q(`select public.retention_delete('${ORG.A}', 'project_data')`);
        return {
          org: await count(q, `select count(*) as n from public.organizations where id = '${ORG.A}'`),
          invoices: await count(q, `select count(*) as n from public.invoices`),
          projects: await count(q, `select count(*) as n from public.projects`),
          again: (await due(q)).filter((x) => x.action !== "users"),
        };
      }, `${PROJECT_DATA} ${A_ENDED_LONG_AGO}
          insert into public.invoices (org_id, stripe_invoice_id, status, total_cents) values ('${ORG.A}', 'in_1', 'paid', 100);`);
      expect(r).toEqual({ org: 1, invoices: 1, projects: 0, again: [] });
    });

    it("records go after 7 years, the company row last of all", async () => {
      const r = await as("server", "aal1", async (q) => {
        await due(q);
        const first = (await q(`select sent_at is not null as sent from public.retention_notices where class = 'records'`))[0];
        await q(`update public.retention_notices set delete_after = now() - interval '1 day' where class = 'records'`);
        const ready = await due(q);
        const res = res0(await q(`select public.retention_delete('${ORG.B}', 'records') as r`));
        return { first, ready, res, org: await count(q, `select count(*) as n from public.organizations where id = '${ORG.B}'`),
          invoices: await count(q, `select count(*) as n from public.invoices`) };
      }, `update public.organizations set status = 'past', work_ended_at = now() - interval '8 years' where id = '${ORG.B}';
          insert into public.invoices (org_id, stripe_invoice_id, status, total_cents) values ('${ORG.B}', 'in_2', 'paid', 100);
          insert into public.retention_notices (org_id, class, status, due_at, delete_after, done_at)
            values ('${ORG.B}', 'project_data', 'done', now(), now(), now());`);
      // Records need no client warning: they are ready at once (counted as sent).
      expect(r.first).toEqual({ sent: true });
      expect(r.ready).toContainEqual({ org: ORG.B, class: "records", action: "delete" });
      expect(r.res.done).toBe(true);
      expect(r.org).toBe(0);
      expect(r.invoices).toBe(0);
    });

    it("within the limit, on hold, or paused: nothing is deleted", async () => {
      const tryDelete = (setup: string) => as("server", "aal1", async (q) => {
        await due(q);
        await q(NOTICE_RAN);
        await asOwner(q, setup);
        const res = res0(await q(`select public.retention_delete('${ORG.A}', 'project_data') as r`));
        return { reason: res.reason, projects: await count(q, `select count(*) as n from public.projects`),
          files: await q(`select * from public.retention_assets('${ORG.A}', 'project_data')`) };
      }, `${PROJECT_DATA} ${A_ENDED_LONG_AGO}`);
      // New work: the clock moved back (work ended a year ago now).
      expect(await tryDelete(`update public.organizations set work_ended_at = now() - interval '1 year' where id = '${ORG.A}'`))
        .toEqual({ reason: "not_due", projects: 1, files: [] });
      expect(await tryDelete(`insert into public.retention_holds (org_id, reason) values ('${ORG.A}', 'Dispute open')`))
        .toEqual({ reason: "hold", projects: 1, files: [] });
      expect(await tryDelete(`update public.settings set value = '{"paused": true, "batch_size": 1000}' where key = 'retention'`))
        .toEqual({ reason: "paused", projects: 1, files: [] });
      // No warning at all for company B.
      expect(await as("server", "aal1", async (q) => (await q(`select public.retention_delete('${ORG.B}', 'project_data') as r`))[0].r))
        .toEqual({ deleted: false, reason: "no_notice" });
    });

    it("an early deletion goes on its day, after the warning is sent", async () => {
      const r = await as("super1", "aal2", async (q) => {
        await fresh(q, "super1");
        await q(`select public.retention_request_early('${ORG.A}', current_date)`);
        await q("reset role");
        await q("set local role service_role");
        const before = (await q(`select public.retention_delete('${ORG.A}', 'project_data') as r`))[0].r;
        await q(`select public.retention_notice_sent(id) from public.retention_notices`);
        await q(`update public.retention_notices set delete_after = now() - interval '1 minute'`);
        const after = res0(await q(`select public.retention_delete('${ORG.A}', 'project_data') as r`));
        return { before, after: after.done };
      }, `${PROJECT_DATA} update public.organizations set status = 'past', work_ended_at = now() where id = '${ORG.A}';`);
      expect(r.before).toEqual({ deleted: false, reason: "notice_not_sent" });
      expect(r.after).toBe(true);
    });

    it("the vault's 30-day rule skips a client on hold", async () => {
      const left = (setup: string) => as("server", "aal1", async (q) => {
        await q("reset role");
        await q("select public.vault_purge_expired()");
        return count(q, "select count(*) as n from public.vault_items");
      }, `insert into public.vault_items (org_id, system_name) values ('${ORG.B}', 'WordPress');
          update public.organizations set status = 'past', work_ended_at = now() - interval '31 days' where id = '${ORG.B}'; ${setup}`);
      expect(await left("")).toBe(0);
      expect(await left(`insert into public.retention_holds (org_id, reason) values ('${ORG.B}', 'Dispute open');`)).toBe(1);
    });
  });

  describe("rows that belong to no company", () => {
    it("are removed past their period and kept within it", async () => {
      const r = await as("server", "aal1", async (q) => {
        const res = res0(await q(`select public.retention_purge() as r`));
        await q("reset role");   // to read the private Stripe table
        return {
          res,
          audit: (await q(`select action from public.audit_log where action in ('old', 'young') order by 1`)).map((x) => x.action),
          chats: (await q(`select email from public.intake_sessions order by 1`)).map((x) => x.email),
          stripe: await count(q, `select count(*) as n from private.stripe_events`),
          sms: await count(q, `select count(*) as n from public.sms_consents`),
          log: await count(q, `select count(*) as n from public.audit_log where action = 'retention.purge'`),
        };
      }, `
        insert into public.audit_log (at, action, summary) values (now() - interval '8 years', 'old', 'x'), (now() - interval '6 years', 'young', 'x');
        insert into public.intake_sessions (email, email_confirmed_at, last_activity_at) values
          ('typed@example.test', null, now() - interval '100 days'), ('kept@example.test', now(), now() - interval '100 days');
        insert into public.live_plans (updated_at) values (now() - interval '100 days'), (now() - interval '10 days');
        insert into private.stripe_events (id, type, received_at) values ('evt_old', 'x', now() - interval '100 days'), ('evt_new', 'x', now());
        insert into public.sms_consents (phone, event, wording_version, source, created_at) values
          ('+15550000009', 'opt_in', 'v1', 'portal', now() - interval '9 years'),
          ('+15550000009', 'opt_out', null, 'portal', now() - interval '8 years'),
          ('+15550000008', 'opt_out', null, 'portal', now() - interval '1 year');`);
      expect(r.audit).toEqual(["young"]);
      // An email someone typed is a contact detail, confirmed or not.
      expect(r.chats).toEqual(["kept@example.test", "typed@example.test"]);
      expect(r.stripe).toBe(1);
      expect(r.sms).toBe(1);
      expect(r.log).toBe(1);
      expect(r.res.counts).toMatchObject({ audit_log: 1, live_plans: 1, stripe_events: 1, sms_consents: 2 });
      // Twice is safe: nothing left to do.
      expect(await as("server", "aal1", async (q) => res0(await q(`select public.retention_purge() as r`)).counts)).toEqual({});
    });
  });

  // Answer A4 of the legal review (migration 20270102102000).
  describe("website chats with no account", () => {
    const said = (text: string, role = "user") => JSON.stringify([{ role, text, at: "2026-09-01T10:00:00Z" }]).replaceAll("'", "''");
    // Each chat is named by its referral code. The visitor is anonymous: a user with no email.
    const ANON = id(70);
    const chat = (name: string, transcript: string, extra: Record<string, string> = {}, days = 91) => {
      const cols = { referral_code: `'${name}'`, transcript: `'${transcript}'`, user_id: `'${ANON}'`, last_activity_at: `now() - interval '${days} days'`, ...extra };
      return `insert into public.intake_sessions (${Object.keys(cols).join(", ")}) values (${Object.values(cols).join(", ")});`;
    };
    const ON = `update public.settings set value = value || '{"chat_cleanup": true}' where key = 'retention';`;
    const CHATS = `insert into auth.users (id) values ('${ANON}');` + [
      chat("gone", said("We lose 200 calls a year, budget 3000-6000, since 2026-01-15")),
      chat("gone-no-user", said("hello"), { user_id: "null" }),
      chat("gone-ai-gave-our-address", said("Write to sales@miodiollc.com", "assistant")),
      chat("recent", said("hello"), {}, 89),
      chat("typed-email", said("I am at pat@shop.example")),
      chat("typed-phone", said("Call me at (407) 555-0100")),
      chat("typed-short-phone", said("Call 555-0100")),
      chat("typed-foreign-phone", said("Mi numero es +34 612 34 56 78")),
      chat("answer-email", said("hello"), { answers: `'{"reach": "pat@shop.example"}'` }),
      chat("contact-form", said("hello"), { contact_requested_at: "now()" }),
      chat("has-account", said("hello"), { user_id: `'${U.lead}'` }),
      chat("has-company", said("hello"), { org_id: `'${ORG.B}'` }),
    ].join("\n");
    const KEPT = ["answer-email", "contact-form", "has-account", "has-company", "recent", "typed-email", "typed-foreign-phone", "typed-phone", "typed-short-phone"];
    const names = async (q: Query) => (await q("select referral_code as r from public.intake_sessions where referral_code is not null order by 1")).map((x) => x.r);
    const purge = (setup: string) => as("server", "aal1", async (q) => {
      const counts = res0(await q("select public.retention_purge() as r")).counts;
      return { counts, left: await names(q) };
    }, setup);

    it("deletes nothing until a superadmin switches it on", async () => {
      const r = await purge(CHATS);
      expect(r.left).toHaveLength(12);
      expect(r.counts).toEqual({});
    });

    it("once on, deletes only chats where nobody can be reached, 90 days after the last message", async () => {
      const r = await purge(CHATS + ON);
      expect(r.left).toEqual(KEPT);
      expect(r.counts).toEqual({ intake_sessions: 3 });
    });

    it("keeps a chat that an order or a paid Strategy Session came from", async () => {
      const session = (chatName: string, code: string, status: string) => `insert into public.session_orders (code, intake_session_id, channel, status)
        select '${code.repeat(32)}', id, 'website', '${status}' from public.intake_sessions where referral_code = '${chatName}';`;
      const r = await purge(`insert into auth.users (id) values ('${ANON}');` + chat("unpaid", said("hello")) + chat("paid", said("hello")) + chat("clearing", said("hello"))
        + session("unpaid", "a", "open") + session("paid", "b", "paid") + session("clearing", "c", "clearing") + ON);
      expect(r.left).toEqual(["clearing", "paid"]);
    });

    it("contact details, confirmed or not: kept until 2 years after the last message or contact form", async () => {
      const r = await purge(`insert into auth.users (id) values ('${ANON}');` + [
        chat("old-typed-email", said("I am at pat@shop.example"), {}, 731),
        chat("old-form", said("hello"), { contact_requested_at: "now() - interval '731 days'" }, 731),
        chat("later-form", said("hello"), { contact_requested_at: "now() - interval '700 days'" }, 731),
        chat("not-yet", said("Call me at (407) 555-0100"), {}, 729),
        chat("old-account", said("hello"), { user_id: `'${U.lead}'` }, 731),
      ].join("\n") + ON);
      expect(r.left).toEqual(["later-form", "not-yet", "old-account"]);
      expect(r.counts).toEqual({ intake_sessions: 2 });
    });

    it("takes the plan and the internal notes with the chat, and keeps the cost row", async () => {
      const r = await as("server", "aal1", async (q) => {
        const counts = res0(await q("select public.retention_purge() as r")).counts;
        await q("reset role");
        return { counts, left: await count(q, `select (select count(*) from public.lead_brief_notes where body = 'note') + (select count(*) from public.live_plans) as n`),
          costs: await count(q, "select count(*) as n from public.ai_conversations") };
      }, `insert into auth.users (id) values ('${ANON}');
        insert into public.intake_sessions (id, user_id, last_activity_at, ai_notice_version, ai_notice_at) values ('${id(71)}', '${ANON}', now() - interval '91 days', '2027-01-02-en', now());
        insert into public.live_plans (intake_session_id, user_id) values ('${id(71)}', '${ANON}');
        insert into public.lead_briefs (id, org_id, intake_session_id, version, brief, model, prompt_version) values ('${id(72)}', '${ORG.B}', '${id(71)}', 99, '{}', 'm', '1');
        insert into public.lead_brief_notes (org_id, brief_id, author_id, body) values ('${ORG.B}', '${id(72)}', null, 'note');
        insert into public.ai_conversations (job, model_id, intake_session_id) select 'intake_chat', id, '${id(71)}' from public.llm_models limit 1;` + ON);
      expect(r.counts).toEqual({ intake_sessions: 1, lead_briefs: 1, live_plans: 1 });
      expect(r).toMatchObject({ left: 0, costs: 1 });
    });

    it("a superadmin sees the count first; then a fresh code switches it on, and the log says so", async () => {
      const preview = (user: User, aal: "aal1" | "aal2") => as(user, aal, (q) => fails(q("select public.retention_chat_cleanup_preview()")), CHATS);
      for (const [user, aal] of [["super1", "aal1"], ["admin", "aal2"], ["ownerA", "aal2"]] as const) {
        expect(await preview(user, aal)).toMatch(/not allowed/i);
      }
      const r = await as("super1", "aal2", async (q) => {
        const before = (await q("select public.retention_chat_cleanup_preview() as r"))[0].r as Record<string, unknown>;
        await fresh(q, "super1");
        await q("select public.retention_set_chat_cleanup(true)");
        const after = (await q("select public.retention_chat_cleanup_preview() as r"))[0].r as Record<string, unknown>;
        return { before, after, log: await count(q, "select count(*) as n from public.audit_log where action = 'retention.chat_cleanup_on'") };
      }, CHATS);
      // kept_old: the six old chats with contact details that no account owns.
      expect(r.before).toMatchObject({ on: false, to_delete: 3, with_contact: 0, kept_old: 6 });
      expect(r.after).toMatchObject({ on: true, to_delete: 3 });
      expect(r.log).toBe(1);
      const stale = await as("super1", "aal2", async (q) => { await fresh(q, "super1", 900); return fails(q("select public.retention_set_chat_cleanup(true)")); });
      expect(stale).toMatch(/fresh two-factor/);
      expect(await as("admin", "aal2", async (q) => { await fresh(q, "admin"); return fails(q("select public.retention_set_chat_cleanup(true)")); })).toMatch(/not allowed/i);
    });
  });

  describe("company export (data.export)", () => {
    const start = (user: User, org: string, setup?: string) =>
      as(user, "aal2", async (q) => fails(q(`select public.data_export_start('${org}')`)), setup);

    it("the Owner, admins and superadmins start one; Members, managers and other companies cannot", async () => {
      expect(await start("ownerA", ORG.A)).toBe(false);
      expect(await start("admin", ORG.A)).toBe(false);
      expect(await start("super1", ORG.A)).toBe(false);
      expect(await start("memberA", ORG.A)).toMatch(/Not allowed/);
      expect(await start("manager1", ORG.A)).toMatch(/Not allowed/);
      expect(await start("ownerB", ORG.A)).toMatch(/Not allowed/);
    });

    it("at most 3 a day per company, each audited", async () => {
      expect(await start("ownerA", ORG.A, `insert into public.data_exports (org_id) select '${ORG.A}' from generate_series(1, 3)`))
        .toMatch(/Too many exports/);
      const n = await as("ownerA", "aal1", async (q) => {
        await q(`select public.data_export_start('${ORG.A}')`);
        await q("reset role");
        return count(q, `select count(*) as n from public.audit_log where action = 'export.start'`);
      });
      expect(n).toBe(1);
    });

    it("a download needs a ready export within its 7 days", async () => {
      const dl = (status: string, age = "0 days") => as("ownerA", "aal1", (q) => fails(q(`select public.data_export_download('${id(40)}')`)),
        `insert into public.data_exports (id, org_id, status, storage_path, created_at, expires_at)
           values ('${id(40)}', '${ORG.A}', '${status}', 'p', now() - interval '${age}', now() - interval '${age}' + interval '7 days')`);
      expect(await dl("ready")).toBe(false);
      expect(await dl("building")).toMatch(/not available/);
      expect(await dl("ready", "8 days")).toMatch(/not available/);
      expect(await as("memberA", "aal1", (q) => fails(q(`select public.data_export_download('${id(40)}')`)),
        `insert into public.data_exports (id, org_id, status, storage_path) values ('${id(40)}', '${ORG.A}', 'ready', 'p')`)).toMatch(/Not allowed/);
    });

    it("export files past 7 days are listed for removal", async () => {
      const r = await as("server", "aal1", (q) => q(`select id::text from public.data_exports_to_expire()`),
        `insert into public.data_exports (id, org_id, status, storage_path, created_at) values
           ('${id(41)}', '${ORG.A}', 'ready', 'p1', now() - interval '8 days'), ('${id(42)}', '${ORG.A}', 'ready', 'p2', now())`);
      expect(r).toEqual([{ id: id(41) }]);
    });
  });
});
