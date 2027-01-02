// Database tests for the referrer-records retention class (migration
// 20261213107000_retention_referrers.sql). Proves:
//   * past the limit (7 years after the last earning or payout) a
//     referrer's records go, in dependency order and in batches: rewards,
//     payouts, W-9s WITH their sealed tax IDs, referrals, registered leads,
//     the approved application, codes, clicks, its custom rule and the
//     referrer row; one summary audit entry, no per-row copies; the
//     partner's own account is listed for removal;
//   * within the limit (an earning, or a later payout) or on hold (the
//     referrer itself, or its company): kept;
//   * a partner who never earned goes 2 years after their last sign-in, and
//     a sign-in in time keeps them;
//   * a client company kept only for its referral records goes with them;
//   * deleting a person's account works while their payouts and signed W-9
//     are still kept (never-edited rows only lose the link);
//   * housekeeping: declined partner applications after 2 years, referral
//     clicks after 2 years;
//   * only superadmins with a fresh code put a referrer on hold.
// Harness and sample accounts: tests/db/harness.ts. Like
// tests/db/retention.test.ts, the tests move the DATA back in time (the
// database never lets a caller move "now" forward).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_retention_referrers");
const as = h.as;

const id = (n: number) => `e7100000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PAT = id(1);          // a partner's account
const QUINN = id(2);        // a partner who never earned
const R1 = id(10);          // Pat's referrer row
const R2 = id(11);          // Quinn's referrer row
const RB = id(12);          // client B's referral program
const REF_ORG = id(20);     // the company Pat referred
const REFERRAL = id(21);
const INV = id(22);
const ITEM = id(23);
const RULE = id(25);        // Pat's own custom rule
const RATE = id(26);
const FORM = id(27);        // Pat's W-9
const KEY = id(28);

// Pat: a partner with a referral, a reward and a paid payout (both written
// `age` ago), a signed W-9 with its sealed tax ID, a registered lead, the
// approved application, a code with 3 clicks, and a custom reward rule.
const pat = (age: string, payoutAge = age) => `
  insert into auth.users (id, email, email_confirmed_at) values ('${PAT}', 'pat@pat.test', now());
  insert into public.referrers (id, type, user_id, status, brand_name, reward_form, created_at)
    values ('${R1}', 'partner', '${PAT}', 'active', 'Pat Media', 'cash', now() - interval '9 years');
  insert into public.referral_codes (id, referrer_id, code) values ('${id(30)}', '${R1}', 'patmedia');
  insert into public.referral_clicks (code_id, referrer_id, created_at)
    select '${id(30)}', '${R1}', now() - interval '1 year' from generate_series(1, 3);
  insert into public.reward_rules (id, scope, referrer_id) values ('${RULE}', 'referrer', '${R1}');
  insert into public.reward_rates (id, rule_id, kind, percent_bps) values ('${RATE}', '${RULE}', 'percent', 1000);
  insert into public.organizations (id, name, status) values ('${REF_ORG}', 'Robin Corp', 'client');
  insert into public.referrals (id, referrer_id, org_id, attribution, status, rule_id, first_name)
    values ('${REFERRAL}', '${R1}', '${REF_ORG}', 'link', 'active', '${RULE}', 'Robin');
  insert into public.invoices (id, org_id, stripe_invoice_id, status, total_cents) values ('${INV}', '${REF_ORG}', 'in_r1', 'paid', 60000);
  insert into public.invoice_items (id, invoice_id, org_id, stripe_line_id, amount_cents) values ('${ITEM}', '${INV}', '${REF_ORG}', 'il_r1', 60000);
  insert into public.payout_runs (run_month) values (date_trunc('month', now() - interval '${payoutAge}')::date);
  insert into public.payouts (id, referrer_id, run_month, amount_cents, net_cents, method, status, created_at, paid_at)
    values ('${id(31)}', '${R1}', date_trunc('month', now() - interval '${payoutAge}')::date, 6000, 6000, 'standard', 'paid',
            now() - interval '${payoutAge}', now() - interval '${payoutAge}');
  insert into public.reward_earnings (referral_id, referrer_id, org_id, invoice_id, invoice_item_id, rule_id, rate_id,
      rate_kind, base_cents, amount_cents, status, form, payable_at, payout_id, paid_at, created_at)
    values ('${REFERRAL}', '${R1}', '${REF_ORG}', '${INV}', '${ITEM}', '${RULE}', '${RATE}', 'percent', 60000, 6000,
            'paid', 'cash', now() - interval '${age}', '${id(31)}', now() - interval '${age}', now() - interval '${age}');
  insert into public.referrer_tax_forms (id, referrer_id, legal_name, tax_classification, address_line1, city, state, postal_code,
      tin_type, tin_last4, form_version, signed_name, signed_by)
    values ('${FORM}', '${R1}', 'Pat Example', 'individual', '1 Main St', 'Austin', 'TX', '78701', 'ssn', '6789', 'W-9', 'Pat Example', '${PAT}');
  insert into private.vault_keys (id, public_key, fingerprint) values ('${KEY}', decode(repeat('00', 1216), 'hex'), repeat('a', 64));
  insert into private.referrer_tax_ids (form_id, key_id, format, kem_ciphertext, wrapped_key, wrap_iv, iv, ciphertext)
    values ('${FORM}', '${KEY}', 1, decode(repeat('00', 1120), 'hex'), decode(repeat('00', 48), 'hex'),
            decode(repeat('00', 12), 'hex'), decode(repeat('00', 12), 'hex'), decode(repeat('00', 32), 'hex'));
  insert into public.referral_claims (referrer_id, submitted_by, name, company, email)
    values ('${R1}', '${PAT}', 'Sam', 'Sam Co', 'sam@sam.test');
  insert into public.partner_applications (user_id, email, name, source, terms_version, status, referrer_id, reviewed_at)
    values ('${PAT}', 'pat@pat.test', 'Pat', 'portal', 'v1', 'approved', '${R1}', now() - interval '9 years');`;

// Quinn: a partner who never earned, last signed in `ago`.
const quinn = (ago: string) => `
  insert into auth.users (id, email, email_confirmed_at, last_sign_in_at) values ('${QUINN}', 'quinn@q.test', now(), now() - interval '${ago}');
  insert into public.referrers (id, type, user_id, status, brand_name, reward_form, created_at)
    values ('${R2}', 'partner', '${QUINN}', 'active', 'Quinn Co', 'cash', now() - interval '5 years');
  insert into public.referral_codes (referrer_id, code) values ('${R2}', 'quinnco');`;

// The referrer-records rows of the daily job's answer.
const due = async (q: Query) =>
  (await q(`select org_id::text as ref, action from public.retention_due() where class = 'referrer_records' order by 1`));
// The warning ran its full 30 days.
const RAN = `update public.retention_notices set noticed_at = now() - interval '31 days', delete_after = now() - interval '1 day'
  where class = 'referrer_records' and status = 'pending';`;
const count = async (q: Query, sql: string) => Number((await q(sql))[0].n);
type Res = { deleted?: boolean; done?: boolean; reason?: string; counts: Record<string, number>; user_ids?: string[] };
const del = async (q: Query, ref: string, batch = 1000) =>
  (await q(`select public.retention_delete('${ref}', 'referrer_records', now(), ${batch}) as r`))[0].r as Res;
// Every referrer-records row of every table, in one number.
const LEFT = `select (select count(*) from public.referrers) + (select count(*) from public.referral_codes)
  + (select count(*) from public.referral_clicks) + (select count(*) from public.referrals)
  + (select count(*) from public.referral_claims) + (select count(*) from public.reward_earnings)
  + (select count(*) from public.payouts) + (select count(*) from public.referrer_tax_forms)
  + (select count(*) from public.partner_applications) + (select count(*) from public.reward_rules where scope = 'referrer') as n`;

// Sign-in claims with an authenticator code entered `age` seconds ago.
const fresh = (q: Query, age = 10) => {
  const now = Math.floor(Date.now() / 1000);
  return q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({
    sub: U.super1, aal: "aal2", role: "authenticated",
    amr: [{ method: "password", timestamp: now - 3600 }, { method: "totp", timestamp: now - age }],
  })]);
};

describe.skipIf(!ADMIN_URL)("data retention: referrer records", () => {
  beforeAll(() => h.setup(), 120_000);
  afterAll(() => h.teardown());

  it("past the limit: every referrer record goes, sealed tax IDs too, then the partner's account", async () => {
    const r = await as("server", "aal1", async (q) => {
      const first = await due(q);
      const early = await del(q, R1);
      await q(RAN);
      const ready = await due(q);
      // Batches of 2: the three clicks need a second call.
      const calls: Res[] = [];
      for (let i = 0; i < 5; i++) {
        const res = await del(q, R1, 2);
        calls.push(res);
        if (res.done) break;
      }
      await q("reset role");   // to read the private tables
      const out = {
        first, early: early.reason, ready, calls: calls.length, last: calls[calls.length - 1],
        left: await count(q, LEFT),
        taxIds: await count(q, "select count(*) as n from private.referrer_tax_ids"),
        // The referred client and its invoice are not the referrer's records.
        refOrg: await count(q, `select count(*) as n from public.invoices where org_id = '${REF_ORG}'`),
        audit: (await q(`select action from public.audit_log where action like 'retention.%' or action like '%.delete'`)).map((a) => a.action),
        notice: (await q(`select status, pending_user_ids::text[] as users from public.retention_notices where class = 'referrer_records'`))[0],
      };
      // The server then removes the account, and tells the database.
      await q(`delete from auth.users where id = '${PAT}'`);
      await q("set local role service_role");
      await q(`select public.retention_users_removed(id, array['${PAT}']::uuid[]) from public.retention_notices`);
      return { ...out, after: await due(q) };
    }, pat("8 years"));
    // Records need no warning to anyone: counted as sent, still 30 days ahead.
    expect(r.first).toEqual([]);
    expect(r.early).toBe("notice_running");
    expect(r.ready).toEqual([{ ref: R1, action: "delete" }]);
    expect(r.calls).toBe(2);
    expect(r.last.done).toBe(true);
    expect(r.last.counts).toMatchObject({ referral_clicks: 3, reward_earnings: 1, payouts: 1, referrer_tax_forms: 1,
      referrer_tax_ids: 1, referrals: 1, referral_claims: 1, partner_applications: 1, referral_codes: 1, reward_rules: 1, referrers: 1 });
    expect(r.last.user_ids).toEqual([PAT]);
    expect(r.left).toBe(0);
    expect(r.taxIds).toBe(0);
    expect(r.refOrg).toBe(1);
    expect(r.audit).toEqual(["retention.delete"]);
    expect(r.notice).toEqual({ status: "done", users: [PAT] });
    expect(r.after).toEqual([]);
  });

  it("within the limit, by an earning or by a later payout: kept", async () => {
    const kept = (setup: string) => as("server", "aal1", async (q) => {
      const rows = await due(q);
      const res = await del(q, R1);
      return { rows, reason: res.reason, left: await count(q, LEFT) };
    }, setup);
    expect(await kept(pat("6 years"))).toEqual({ rows: [], reason: "no_notice", left: 12 });
    expect(await kept(pat("8 years", "1 year"))).toEqual({ rows: [], reason: "no_notice", left: 12 });
  });

  it("on hold (the referrer, or its company): no warning, and nothing is deleted", async () => {
    const held = (hold: string) => as("server", "aal1", async (q) => {
      await due(q);
      await q(RAN);
      await q("reset role");
      await q(hold);
      await q("set local role service_role");
      const res = await del(q, R1);
      const rows = await due(q);
      return { reason: res.reason, rows, left: await count(q, LEFT),
        status: (await q(`select status from public.retention_notices where class = 'referrer_records'`))[0].status };
    }, pat("8 years"));
    const expected = { reason: "hold", rows: [], left: 12, status: "cancelled" };
    expect(await held(`insert into public.retention_holds (referrer_id, reason) values ('${R1}', 'Tax question open')`)).toEqual(expected);
    // A partner taking credit is held through the company that holds it.
    expect(await held(`update public.referrers set credit_org_id = '${ORG.L}' where id = '${R1}';
      insert into public.retention_holds (org_id, reason) values ('${ORG.L}', 'Dispute open')`)).toEqual(expected);
  });

  it("a partner who never earned goes 2 years after their last sign-in", async () => {
    const r = await as("server", "aal1", async (q) => {
      await due(q);
      await q(RAN);
      const res = await del(q, R2);
      return { res, left: await count(q, `select count(*) as n from public.referral_codes where referrer_id = '${R2}'`) };
    }, quinn("3 years"));
    expect(r.res.done).toBe(true);
    expect(r.res.user_ids).toEqual([QUINN]);
    expect(r.left).toBe(0);
    // Signed in a year ago: kept.
    expect(await as("server", "aal1", due, quinn("1 year"))).toEqual([]);
    // A sign-in during the warning cancels it.
    const cancelled = await as("server", "aal1", async (q) => {
      await due(q);
      await q("reset role");
      await q(`update auth.users set last_sign_in_at = now() where id = '${QUINN}'`);
      await q("set local role service_role");
      await due(q);
      return (await q(`select status from public.retention_notices where class = 'referrer_records'`))[0].status;
    }, quinn("2 years"));
    expect(cancelled).toBe("cancelled");
  });

  it("a client company kept for its referral records goes with them, and its records are not warned twice", async () => {
    const r = await as("server", "aal1", async (q) => {
      await due(q);
      await q(`update public.retention_notices set delete_after = now() - interval '1 day' where class = 'records'`);
      const records = (await q(`select public.retention_delete('${ORG.B}', 'records') as r`))[0].r as Res;
      const orgAfterRecords = await count(q, `select count(*) as n from public.organizations where id = '${ORG.B}'`);
      const again = (await q(`select class from public.retention_due() where org_id = '${ORG.B}' and action <> 'users'`)).map((x) => x.class);
      // Its referral program never earned: 2 years after the company's last activity.
      await q(RAN);
      const ref = await del(q, RB);
      return { records: records.counts.organization, orgAfterRecords, again, ref: ref.counts.organization,
        org: await count(q, `select count(*) as n from public.organizations where id = '${ORG.B}'`) };
    }, `update public.organizations set status = 'past', work_ended_at = now() - interval '9 years',
          last_activity_at = now() - interval '3 years' where id = '${ORG.B}';
        insert into public.tax_filings (tax_year, filed_on)
          values (extract(year from now() - interval '9 years')::int, make_date(extract(year from now())::int - 8, 1, 2));
        insert into public.invoices (org_id, stripe_invoice_id, status, total_cents) values ('${ORG.B}', 'in_b', 'paid', 100);
        insert into public.retention_notices (org_id, class, status, due_at, delete_after, done_at)
          values ('${ORG.B}', 'project_data', 'done', now(), now(), now());
        insert into public.referrers (id, type, org_id) values ('${RB}', 'client', '${ORG.B}');
        insert into public.referral_codes (referrer_id, code) values ('${RB}', 'clientb');
        update public.referrers set created_at = now() - interval '9 years' where id = '${RB}';`);
    expect(r.records).toBe(0);           // records went, the company row stayed for its referrer
    expect(r.orgAfterRecords).toBe(1);
    expect(r.again).toEqual([]);         // no second records warning
    expect(r.ref).toBe(1);
    expect(r.org).toBe(0);
  });

  it("deleting a partner's account works while payouts and the signed W-9 are kept", async () => {
    await as("server", "aal1", async (q) => {
      await q("reset role");
      await q(`delete from auth.users where id = '${PAT}'`);
      const row = (await q(`select r.user_id, f.signed_by, (select count(*) from public.payouts)::int as payouts
        from public.referrers r join public.referrer_tax_forms f on f.referrer_id = r.id`))[0];
      expect(row).toEqual({ user_id: null, signed_by: null, payouts: 1 });
      // The rows still refuse every real change.
      const refused = async (sql: string) => {
        await q("savepoint s");
        const out = await fails(q(sql));
        await q("rollback to savepoint s");
        return out;
      };
      expect(await refused(`update public.referrer_tax_forms set legal_name = 'X'`)).toMatch(/never changed/);
      expect(await refused(`delete from public.payouts`)).toMatch(/never deleted/);
      expect(await refused(`delete from public.referrer_tax_forms`)).toMatch(/never deleted/);
      // A partner still needs an account or an email when made.
      expect(await refused(`insert into public.referrers (type) values ('partner')`)).toMatch(/account or an email/);
      expect(await refused(`update public.referrers set invite_email = null, user_id = null
        where id = (select id from public.referrers where invite_email is not null limit 1)`)).toBe(false);
    }, pat("1 year"));
    // Emptying the link while the account still exists is refused.
    expect(await as("server", "aal1", async (q) => { await q("reset role");
      return fails(q(`update public.referrer_tax_forms set signed_by = null`)); }, pat("1 year"))).toMatch(/never changed/);
    expect(await as("server", "aal1", async (q) => { await q("reset role");
      return fails(q(`update public.referrers set user_id = null where id = '${R1}'`)); }, pat("1 year"))).toMatch(/account or an email/);
  });

  it("housekeeping: declined applications after 2 years, clicks after 2 years", async () => {
    const r = await as("server", "aal1", async (q) => {
      const res = (await q("select public.retention_purge() as r"))[0].r as Res;
      return { res: res.counts, apps: (await q(`select name from public.partner_applications order by 1`)).map((x) => x.name),
        clicks: await count(q, "select count(*) as n from public.referral_clicks") };
    }, `${quinn("1 day")}
        insert into public.partner_applications (email, name, source, terms_version, status, decline_reason, reviewed_at) values
          ('a@a.test', 'Old declined', 'site', 'v1', 'declined', 'No site', now() - interval '3 years'),
          ('b@b.test', 'New declined', 'site', 'v1', 'declined', 'No site', now() - interval '1 year'),
          ('c@c.test', 'Old in review', 'site', 'v1', 'in_review', null, null);
        update public.partner_applications set created_at = now() - interval '3 years' where name = 'Old in review';
        insert into public.referral_clicks (code_id, referrer_id, created_at)
          select c.id, c.referrer_id, now() - interval '3 years' from public.referral_codes c where c.referrer_id = '${R2}';
        insert into public.referral_clicks (code_id, referrer_id, created_at)
          select c.id, c.referrer_id, now() - interval '1 year' from public.referral_codes c where c.referrer_id = '${R2}';`);
    expect(r.res).toMatchObject({ partner_applications: 1, referral_clicks: 1 });
    expect(r.apps).toEqual(["New declined", "Old in review"]);
    expect(r.clicks).toBe(1);
  });

  it("only a superadmin with a fresh code puts a referrer on hold or lifts it, audited", async () => {
    const hold = `select public.retention_set_referrer_hold('${R1}', 'Tax question open')`;
    expect(await as("admin", "aal2", (q) => fails(q(hold)), pat("1 year"))).toMatch(/Not allowed/);
    expect(await as("super1", "aal2", (q) => fails(q(hold)), pat("1 year"))).toMatch(/fresh two-factor/);
    const actions = await as("super1", "aal2", async (q) => {
      await fresh(q);
      await q(hold);
      const held = await count(q, `select count(*) as n from public.retention_holds where referrer_id = '${R1}'`);
      await q(`select public.retention_lift_referrer_hold('${R1}')`);
      return { held, log: (await q(`select action from public.audit_log where action like 'retention.%' order by id`)).map((x) => x.action) };
    }, pat("1 year"));
    expect(actions).toEqual({ held: 1, log: ["retention.hold", "retention.hold_lifted"] });
    expect(await as("super1", "aal2", (q) => fails(q(`select * from private.retention_referrer_due()`)))).toMatch(/permission denied/);
  });
});
