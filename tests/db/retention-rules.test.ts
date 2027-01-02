// Database tests for the keeping rules of migration 20270102103000:
//   * records wait for the tax filing date (none entered = never deleted);
//   * a legal hold also protects the logs and the newsletter proof;
//   * every saved login has its own end date;
//   * the newsletter proof is kept 5 years after someone leaves the list.
// The clock: as in retention.test.ts, the tests move the DATA back in time.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query, type User } from "./harness";

const h = createHarness("portal_test_retention_rules");
const as = h.as;
const id = (n: number) => `e8000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const day = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : null);

// A sign-in with an authenticator code entered `age` seconds ago.
const fresh = (q: Query, user: keyof typeof U, age = 10) => {
  const now = Math.floor(Date.now() / 1000);
  return q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({
    sub: U[user], aal: "aal2", role: "authenticated",
    amr: [{ method: "password", timestamp: now - 3600 }, { method: "totp", timestamp: now - age }],
  })]);
};
// Runs as the database owner (reads the private functions).
const owner = <T>(fn: (q: Query) => Promise<T>, setup: string) => as("server", "aal1", async (q) => {
  await q("reset role");
  return fn(q);
}, setup);

describe.skipIf(!ADMIN_URL)("keeping rules", () => {
  beforeAll(() => h.setup());
  afterAll(() => h.teardown());

  describe("records and the tax filing date", () => {
    // Work ended March 1, 2018; the last payment was on December 20, 2018.
    const RECORDS = `
      update public.organizations set status = 'past', work_ended_at = '2018-03-01' where id = '${ORG.B}';
      insert into public.payments (org_id, method, kind, status, amount_cents, created_at) values
        ('${ORG.B}', 'other', 'offline', 'succeeded', 100, '2017-05-01'), ('${ORG.B}', 'other', 'offline', 'succeeded', 100, '2018-12-20'),
        ('${ORG.B}', 'card', 'payment', 'failed', 100, '2019-02-01');`;
    const recordsDue = async (setup: string) => owner(async (q) =>
      day((await q(`select due_at from private.retention_org_due() where org_id = '${ORG.B}' and class = 'records'`))[0]?.due_at), RECORDS + setup);

    it("no filing date for the year of the last payment: never due", async () => {
      expect(await recordsDue("")).toBe(null);
      // Another year's date does not count (the failed payment of 2019 neither).
      expect(await recordsDue(`insert into public.tax_filings (tax_year, filed_on) values (2017, '2018-04-01'), (2019, '2020-04-01');`)).toBe(null);
    });

    it("7 years after the filing date or the end of the work, whichever is later", async () => {
      // 2557 days after April 10, 2019, and after June 1, 2019.
      expect(await recordsDue(`insert into public.tax_filings (tax_year, filed_on) values (2018, '2019-04-10');`)).toBe("2026-04-10");
      expect(await recordsDue(`insert into public.tax_filings (tax_year, filed_on) values (2018, '2019-04-10');
        update public.organizations set work_ended_at = '2019-06-01' where id = '${ORG.B}';`)).toBe("2026-06-01");
    });

    it("an active care plan stops the clock, even for a client archived by hand", async () => {
      expect(await recordsDue(`insert into public.tax_filings (tax_year, filed_on) values (2018, '2019-04-10');
        insert into public.subscriptions (stripe_subscription_id, org_id, status) values ('sub_t1', '${ORG.B}', 'active');`)).toBe(null);
    });

    it("only a superadmin with a fresh code enters the date; the overview shows what is missing", async () => {
      const set = (q: Query, d: string) => q(`select public.retention_set_tax_filing(2018, ${d})`);
      const r = await as("super1", "aal2", async (q) => {
        await fresh(q, "super1");
        const before = (await q("select * from public.retention_records_overview()"))[0];
        await set(q, "'2019-04-10'");
        const after = (await q("select * from public.retention_records_overview()"))[0];
        await set(q, "null");
        const cleared = (await q("select * from public.retention_records_overview()"))[0];
        await q("reset role");
        const log = await q("select actor_id from public.audit_log where action = 'retention.tax_filing'");
        return { before, after, cleared, log };
      }, RECORDS);
      expect(r.before).toMatchObject({ org_id: ORG.B, tax_year: 2018, filed_on: null, due_at: null });
      expect(day(r.after.due_at)).toBe("2026-04-10");
      expect(r.cleared.due_at).toBe(null);
      expect(r.log).toEqual([{ actor_id: U.super1 }, { actor_id: U.super1 }]);

      for (const user of ["admin", "manager1", "ownerA"] as User[]) {
        expect(await as(user, "aal2", (q) => fails(set(q, "'2019-04-10'")))).toMatch(/Not allowed/);
        expect(await as(user, "aal2", (q) => q("select * from public.tax_filings"), "insert into public.tax_filings (tax_year, filed_on) values (2018, '2019-04-10');")).toEqual([]);
        expect(await as(user, "aal2", (q) => q("select * from public.retention_records_overview()"), RECORDS)).toEqual([]);
      }
      const old = (d: string, age: number) => as("super1", "aal2", async (q) => { await fresh(q, "super1", age); return fails(set(q, d)); });
      expect(await old("'2019-04-10'", 400)).toMatch(/fresh two-factor/);
      expect(await old("current_date + 2", 10)).toMatch(/Pick the day/);
      expect(await old("'2018-04-10'", 10)).toMatch(/check/);     // before the year was over
    });
  });

  describe("legal hold", () => {
    it("the yearly clean-up leaves a held client's logs alone", async () => {
      const left = (setup: string) => as("server", "aal1", async (q) => {
        await q("select public.retention_purge()");
        await q("reset role");
        return {
          audit: (await q("select org_id from public.audit_log where action = 'old'")).length,
          vault: (await q("select 1 from public.vault_access_log")).length,
          views: (await q("select 1 from public.impersonation_sessions")).length,
          proof: (await q("select 1 from public.subscriber_consents")).length,
        };
      }, `insert into public.audit_log (at, action, summary, org_id) values (now() - interval '8 years', 'old', 'x', '${ORG.A}');
          insert into public.vault_access_log (at, org_id, item_id, system_name, action, actor_id) values
            (now() - interval '8 years', '${ORG.A}', '${id(1)}', 'CRM', 'add', '${U.ownerA}');
          insert into public.impersonation_sessions (started_at, superadmin_id, superadmin_name, org_id, reason) values
            (now() - interval '8 years', '${U.super1}', 'Super One', '${ORG.A}', 'Helping the client');
          insert into public.subscriber_consents (email, source, consent_version, consented_at, ended_at, ended_reason) values
            ('ownera@example.test', 'portal', 'v1', now() - interval '9 years', now() - interval '8 years', 'unsubscribed');
          ${setup}`);
      expect(await left("")).toEqual({ audit: 0, vault: 0, views: 0, proof: 0 });
      expect(await left(`insert into public.retention_holds (org_id, reason) values ('${ORG.A}', 'Dispute open');`))
        .toEqual({ audit: 1, vault: 1, views: 1, proof: 1 });
      // A partner on hold by themselves: no company, so only their own proof is held.
      expect(await left(`insert into public.referrers (id, type, user_id, brand_name) values ('${id(61)}', 'partner', '${U.ownerA}', 'P');
        insert into public.retention_holds (referrer_id, reason) values ('${id(61)}', 'Dispute open');`))
        .toEqual({ audit: 0, vault: 0, views: 0, proof: 1 });
    });
  });

  describe("saved logins: each its own end date", () => {
    // Two projects, a login for each, and one for all of the work.
    const SETUP = `
      insert into public.projects (id, org_id, name, status, done_at) values
        ('${id(11)}', '${ORG.A}', 'Site', 'done', now() - interval '100 days'), ('${id(12)}', '${ORG.A}', 'Bots', 'in_progress', null);
      insert into public.vault_items (id, org_id, system_name, project_id, last_replaced_at) values
        ('${id(21)}', '${ORG.A}', 'site', '${id(11)}', now() - interval '200 days'),
        ('${id(22)}', '${ORG.A}', 'bots', '${id(12)}', now() - interval '200 days'),
        ('${id(23)}', '${ORG.A}', 'all', null, now() - interval '200 days');`;
    // How many days ago each login's own day was (30 days after its work).
    const due = (setup: string) => owner(async (q) => Object.fromEntries((await q(
      `select system_name, round(extract(epoch from now() - due_at) / 86400)::int as ago from private.retention_login_due() order by 1`))
      .map((r) => [r.system_name, r.ago])), SETUP + setup);

    it("a finished project's login is due; the others wait for the open project", async () => {
      expect(await due("")).toEqual({ site: 70 });
      expect(await due(`update public.projects set status = 'done', done_at = now() - interval '40 days' where id = '${id(12)}';`))
        .toEqual({ site: 70, bots: 10, all: 10 });
    });

    it("an active care plan stops every clock, archived by hand or not; a plan that ended later moves them", async () => {
      const ARCHIVED = `update public.organizations set status = 'past', work_ended_at = now() - interval '50 days' where id = '${ORG.A}';`;
      expect(await due(ARCHIVED)).toEqual({ site: 70, bots: 20, all: 20 });   // the open project ended on the archive day
      for (const status of ["active", "past_due", "paused"]) {
        expect(await due(`${ARCHIVED} insert into public.subscriptions (stripe_subscription_id, org_id, status) values ('sub_t1', '${ORG.A}', '${status}');`)).toEqual({});
      }
      expect(await due(`${ARCHIVED} insert into public.subscriptions (stripe_subscription_id, org_id, status, ended_at) values ('sub_t1', '${ORG.A}', 'canceled', now() - interval '35 days');`))
        .toEqual({ site: 5, bots: 5, all: 5 });
    });

    it("no project: 30 days after the last activity, or after the login was saved", async () => {
      const noProject = (setup: string) => due(`delete from public.projects; ${setup}
        update public.organizations set last_activity_at = now() - interval '45 days' where id = '${ORG.A}';`);
      expect(await noProject("")).toEqual({ site: 15, bots: 15, all: 15 });
      expect(await noProject(`update public.vault_items set last_replaced_at = now() - interval '10 days' where id = '${id(23)}';`))
        .toEqual({ site: 15, bots: 15, all: -20 });
    });

    it("one warning per login; it goes only after its own warning was sent and has run", async () => {
      const r = await as("server", "aal1", async (q) => {
        const names = async () => (await q("select system_name as n from public.vault_items order by 1")).map((x) => x.n);
        const notices = async () => (await q("select item_name as n, status from public.retention_notices order by 1")).map((x) => `${x.n} ${x.status}`);
        const actions = (await q("select class, action from public.retention_due()")).map((x) => `${x.class} ${x.action}`);
        await q("select public.vault_purge_expired()");
        const early = await names();
        await q("update public.retention_notices set sent_at = now() - interval '31 days'");
        await q("select public.vault_purge_expired()");
        const running = await names();
        await q("update public.retention_notices set delete_after = now() - interval '1 minute'");
        await q("select public.vault_purge_expired()");
        const gone = await names();
        const afterwards = await notices();
        await q("select * from public.retention_due()");
        return { actions, early, running, gone, afterwards, again: await notices() };
      }, SETUP);
      expect(r.actions).toEqual(["saved_logins notice"]);
      expect(r.early).toEqual(["all", "bots", "site"]);
      expect(r.running).toEqual(["all", "bots", "site"]);
      expect(r.gone).toEqual(["all", "bots"]);
      expect(r.afterwards).toEqual(["site done"]);
      expect(r.again).toEqual(["site done"]);
    });

    it("a warning that could not go out for a while still gives the full 30 days", async () => {
      // The email failed for 29 days. The next run must name a new day, not tomorrow.
      const daysLeft = (early: boolean) => as("server", "aal1", async (q) => {
        await q("select * from public.retention_due()");
        await q(`update public.retention_notices set noticed_at = now() - interval '29 days', delete_after = now() + interval '1 day', early = ${early}`);
        const r = await q("select round(extract(epoch from delete_after - now()) / 86400)::int as n from public.retention_due() where action = 'notice'");
        return r.map((x) => x.n);
      }, SETUP);
      expect(await daysLeft(false)).toEqual([30]);
      expect(await daysLeft(true)).toEqual([1]);   // an early deletion keeps the day that was asked for
    });

    it("the warning is cancelled when work starts again or a hold is set; paused deletes nothing", async () => {
      const after = (change: string) => as("server", "aal1", async (q) => {
        await q("select * from public.retention_due()");
        await q("update public.retention_notices set sent_at = now() - interval '31 days', delete_after = now() - interval '1 day'");
        await q("reset role");
        await q(change);
        await q("select public.vault_purge_expired()");
        await q("select * from public.retention_due()");
        return { left: (await q("select 1 from public.vault_items")).length, status: (await q("select status from public.retention_notices"))[0].status };
      }, SETUP);
      expect(await after(`update public.projects set status = 'in_progress' where id = '${id(11)}'`)).toEqual({ left: 3, status: "cancelled" });
      expect(await after(`insert into public.retention_holds (org_id, reason) values ('${ORG.A}', 'Dispute open')`)).toEqual({ left: 3, status: "cancelled" });
      expect(await after(`update public.settings set value = jsonb_set(value, '{paused}', 'true') where key = 'retention'`)).toEqual({ left: 3, status: "pending" });
    });

    it("an early deletion takes the logins on its day and leaves the end of the work as it was", async () => {
      const r = await as("super1", "aal2", async (q) => {
        await fresh(q, "super1");
        await q(`select public.retention_request_early('${ORG.A}', current_date)`);
        await q("reset role");
        const count = async () => (await q("select 1 from public.vault_items")).length;
        await q("select public.vault_purge_expired()");
        const unsent = await count();
        await q("update public.retention_notices set sent_at = now(), delete_after = now() - interval '1 minute'");
        await q("select public.vault_purge_expired()");
        return { unsent, sent: await count(), ended: day((await q(`select work_ended_at from public.organizations where id = '${ORG.A}'`))[0].work_ended_at) };
      }, `${SETUP} update public.organizations set status = 'past', work_ended_at = '2026-11-15' where id = '${ORG.A}';`);
      expect(r).toEqual({ unsent: 3, sent: 0, ended: "2026-11-15" });
    });

    it("the days are shown to the company's people only; nobody can type a project's finish day", async () => {
      const dates = (user: User) => as(user, user === "admin" ? "aal2" : "aal1", (q) =>
        q(`select item_id from public.vault_item_dates('${ORG.A}') where delete_on is not null`), SETUP);
      expect(await dates("ownerA")).toEqual([{ item_id: id(21) }]);
      expect(await dates("admin")).toEqual([{ item_id: id(21) }]);
      expect(await dates("ownerB")).toEqual([]);
      const typed = await as("manager1", "aal2", async (q) => {
        await q(`update public.projects set status = 'done', done_at = '2020-01-01' where id = '${id(12)}'`);
        return (await q(`select done_at > now() - interval '1 minute' as today from public.projects where id = '${id(12)}'`))[0];
      }, SETUP).catch((e: Error) => e.message);
      // Refused outright, or the database's own day wins.
      expect([{ today: true }, "permission denied for table projects"]).toContainEqual(typed);
    });
  });

  describe("newsletter proof", () => {
    const join = (q: Query, version = "v1") =>
      q(`select public.capture_subscribe('ana@example.test', 'site_footer', $1, '203.0.113.7', false, 'US')`, [version]);

    it("keeps the exact words, form, time and IP after the person leaves, and the do-not-email row", async () => {
      const r = await as("server", "aal1", async (q) => {
        await join(q);
        await q("select public.newsletter_unsubscribe((select id from public.subscribers where email = 'ana@example.test'))");
        await join(q, "v2");
        await q("reset role");
        await q("update public.subscribers set status = 'complained' where email = 'ana@example.test'");
        return { proof: await q(`select source, consent_version, wording, prechecked, country, host(ip) as ip, consented_at is not null as at,
                   confirmed_at, ended_at is not null as ended, ended_reason from public.subscriber_consents order by consent_version`),
                 list: await q("select status, consent_ip from public.subscribers where email = 'ana@example.test'") };
      });
      const same = { source: "site_footer", prechecked: false, country: "US", ip: "203.0.113.7", at: true, confirmed_at: null, ended: true };
      expect(r.proof).toEqual([
        { ...same, consent_version: "v1", wording: "Words 1", ended_reason: "unsubscribed" },
        { ...same, consent_version: "v2", wording: "Words 2", ended_reason: "complained" },
      ]);
      expect(r.list).toEqual([{ status: "complained", consent_ip: null }]);
    });

    it("the approved checkbox words are there; unknown words are refused", async () => {
      const words = await owner((q) => q("select wording from private.newsletter_wordings where version = '2027-01-v1'"), "");
      expect(words).toEqual([{ wording: "Send me MioDio's newsletter and marketing emails. I can unsubscribe at any time." }]);
      expect(await as("server", "aal1", (q) => fails(join(q, "made-up")))).toMatch(/Bad consent version/);
    });

    it("goes 5 years after leaving; only the team's newsletter people read it, nobody changes it", async () => {
      const row = (email: string, ended: string) => `insert into public.subscriber_consents (email, source, consent_version, consented_at, ended_at, ended_reason)
        values ('${email}', 'site_footer', 'v1', now() - interval '9 years', ${ended});`;
      const SETUP = row("old@example.test", "now() - interval '61 months', 'unsubscribed'") + row("young@example.test", "now() - interval '59 months', 'unsubscribed'")
        + row("on@example.test", "null, null");
      const left = await as("server", "aal1", async (q) => {
        await q("select public.retention_purge()");
        await q("reset role");
        return (await q("select email from public.subscriber_consents order by 1")).map((r) => r.email);
      }, SETUP);
      expect(left).toEqual(["on@example.test", "young@example.test"]);
      expect(await as("admin", "aal2", (q) => q("select 1 from public.subscriber_consents"), SETUP)).toHaveLength(3);
      expect(await as("admin", "aal1", (q) => q("select 1 from public.subscriber_consents"), SETUP)).toHaveLength(0);
      expect(await as("ownerA", "aal1", (q) => q("select 1 from public.subscriber_consents"), SETUP)).toHaveLength(0);
      expect(await as("super1", "aal2", (q) => fails(q("delete from public.subscriber_consents")))).toMatch(/permission denied/);
    });
  });
});
