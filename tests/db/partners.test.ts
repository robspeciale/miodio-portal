// Database tests for migration 20261213105000_partners_payouts.sql (the
// partner program and cash payouts). Proves:
//   * applying: a signed-in person with a confirmed email (never the team);
//     one open application each; the website's form goes through the server;
//     applicants read only their own application, the team (affiliates.manage)
//     reads all;
//   * approving (affiliates.manage only) makes a partner on cash with a code
//     from the brand; one approved by email is linked at its first sign-in;
//   * partner isolation: a partner sees its own referrer row, rewards and
//     payouts, and its referrals ONLY as first name, city and what was
//     bought; never a client row (companies, invoices, members) and nothing of
//     another partner. Clients never see partners;
//   * credit or cash: the partner, or a client company's Owner (not a
//     Member); switching to credit turns payable cash into credit with the
//     bonus, in a company for the partner;
//   * W-9: saved sealed (only the last 4 digits readable), read only by the
//     referrer's manager and billing.settings; the accountant's export is
//     superadmin only and audited;
//   * payouts: only the server builds them, every rule is checked again
//     (W-9, bank, amount, minimum, fee, approval reasons); only superadmins
//     approve or hold; paid and failed results move the rewards;
//   * nobody writes the tables directly; read-only while viewing as a client;
//     payouts are never deleted.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateMasterKeys, seal } from "../../src/lib/crypto/seal";
import { ADMIN_URL, ORG, U, createHarness, fails } from "./harness";

const h = createHarness("portal_test_partners");
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyQ = (sql: string, params?: unknown[]) => Promise<any[]>;
const as = <T,>(user: Parameters<typeof h.as>[0], aal: "aal1" | "aal2", fn: (q: AnyQ) => Promise<T>, setup?: string, headers?: Record<string, string>) =>
  h.as(user, aal, fn as Parameters<typeof h.as>[2], setup, headers) as Promise<T>;

const id = (n: number) => `e9100000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const P1 = id(1);           // partner Pat (approved, on cash)
const P2 = id(2);           // partner Quinn
const APPLICANT = id(3);    // someone who applies in the portal
const UNCONFIRMED = id(4);  // email not confirmed yet
const R1 = id(10);          // Pat's referrer row
const R2 = id(11);          // Quinn's referrer row
const REF_ORG = id(20);     // the company Pat referred
const REFERRAL = id(21);
const INV = id(22);
const ITEM = id(23);
const EARN = id(24);        // Pat's payable cash reward ($60)
const RULE = id(25);        // Pat's own rule: 10% credit bonus
const RATE = id(26);
const MONTH = "2027-01-01";

const keys = generateMasterKeys();
let fingerprint = "";
let viewAsSession = "";

// Runs fn as a person who is not one of the harness's sample accounts.
async function asPerson<T>(sub: string, fn: (q: AnyQ) => Promise<T>, setup?: string): Promise<T> {
  return as("lead", "aal1", async (q) => {
    await q("reset role");
    if (setup) await q(setup);
    await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub, aal: "aal1", role: "authenticated" })]);
    await q("set local role authenticated");
    return fn(q);
  });
}

// Switches the signed-in person inside one test transaction.
async function become(q: AnyQ, sub: string | "server", aal: "aal1" | "aal2" = "aal1") {
  await q("reset role");
  if (sub === "server") {
    await q("select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', true)");
    await q("set local role service_role");
    return;
  }
  await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub, aal, role: "authenticated" })]);
  await q("set local role authenticated");
}

// Like fails(), but keeps the transaction usable (a savepoint).
async function attempt(q: AnyQ, sql: string, params?: unknown[]): Promise<string | false> {
  await q("savepoint try_it");
  try {
    await q(sql, params);
    await q("release savepoint try_it");
    return false;
  } catch (e) {
    await q("rollback to savepoint try_it");
    return (e as Error).message;
  }
}

const W9_FORM = JSON.stringify({
  legal_name: "Pat Example", business_name: "", tax_classification: "individual", classification_other: "",
  address_line1: "1 Main St", address_line2: "", city: "Austin", state: "TX", postal_code: "78701",
  tin_type: "ssn", signed_name: "Pat Example", form_version: "W-9 (Rev. March 2024)",
});
const saveW9 = (referrer = R1) =>
  `select public.referrer_tax_form_save('${referrer}', '${W9_FORM}'::jsonb, '6789', '${fingerprint}',
     '${JSON.stringify(seal("123456789", keys.publicKey, `miodio-w9/referrer:${referrer}`))}'::jsonb) as id`;
// Pat ready for a cash payout: W-9 on file and a bank account ready.
const ready = `
  insert into public.referrer_tax_forms (referrer_id, legal_name, tax_classification, address_line1, city, state, postal_code,
    tin_type, tin_last4, form_version, signed_name, signed_by)
  values ('${R1}', 'Pat Example', 'individual', '1 Main St', 'Austin', 'TX', '78701', 'ssn', '6789', 'W-9 (Rev. March 2024)', 'Pat Example', '${P1}');
  update public.referrers set stripe_recipient_id = 'acct_pat', recipient_status = 'ready' where id = '${R1}';`;
const create = (amount = 6000, fee = 0, method = "standard", reasons = "{}") =>
  `select public.payout_create('${R1}', '${MONTH}', array['${EARN}']::uuid[], '{}'::uuid[], ${amount}, ${fee}, '${method}', '${reasons}') as id`;

describe.skipIf(!ADMIN_URL)("partners and payouts", () => {
  beforeAll(async () => {
    await h.setup();
    fingerprint = (await h.db.query("select public.vault_register_key($1) as f", [keys.publicKey])).rows[0].f;
    const { rows } = await h.db.query(
      `insert into public.impersonation_sessions (superadmin_id, superadmin_name, org_id, reason)
       values ('${U.super1}', 'Super One', '${ORG.A}', 'Checking payouts') returning id`,
    );
    viewAsSession = rows[0].id;
    await h.db.query(`
      insert into auth.users (id, email, email_confirmed_at) values
        ('${P1}', 'pat@patmedia.test', now()), ('${P2}', 'quinn@quinn.test', now()),
        ('${APPLICANT}', 'alex@alex.test', now()), ('${UNCONFIRMED}', 'sam@sam.test', null);
      insert into public.referrers (id, type, user_id, status, brand_name, reward_form, terms_accepted_at, terms_version) values
        ('${R1}', 'partner', '${P1}', 'active', 'Pat Media', 'cash', now(), '2027-01-partner'),
        ('${R2}', 'partner', '${P2}', 'active', 'Quinn Co', 'cash', now(), '2027-01-partner');
      insert into public.referral_codes (referrer_id, code) values ('${R1}', 'patmedia'), ('${R2}', 'quinnco');
      insert into public.reward_rules (id, scope, referrer_id, credit_bonus_percent) values ('${RULE}', 'referrer', '${R1}', 10);
      insert into public.reward_rates (id, rule_id, kind, percent_bps) values ('${RATE}', '${RULE}', 'percent', 1000);
      insert into public.organizations (id, name, status, billing_address) values
        ('${REF_ORG}', 'Robin Corp', 'client', '{"line1": "9 Secret Rd", "city": "Austin", "state": "TX"}');
      insert into public.referrals (id, referrer_id, org_id, attribution, status, rule_id, first_name)
        values ('${REFERRAL}', '${R1}', '${REF_ORG}', 'link', 'active', '${RULE}', 'Robin');
      insert into public.invoices (id, org_id, stripe_invoice_id, status, total_cents, amount_paid_cents, paid_at)
        values ('${INV}', '${REF_ORG}', 'in_partner1', 'paid', 60000, 60000, now());
      insert into public.invoice_items (id, invoice_id, org_id, stripe_line_id, amount_cents, offer_id)
        values ('${ITEM}', '${INV}', '${REF_ORG}', 'il_partner1', 60000, (select id from public.offers where key = 'clarity_remote'));
      insert into public.reward_earnings (id, referral_id, referrer_id, org_id, invoice_id, invoice_item_id, rule_id, rate_id,
          rate_kind, base_cents, amount_cents, status, form, payable_at)
        values ('${EARN}', '${REFERRAL}', '${R1}', '${REF_ORG}', '${INV}', '${ITEM}', '${RULE}', '${RATE}',
          'percent', 60000, 6000, 'payable', 'cash', now() - interval '1 day');
    `);
  }, 120_000);
  afterAll(() => h.teardown());

  describe("applications", () => {
    const apply = `select public.partner_apply('Alex', 'Alex Reviews', 'https://alex.test', 'My newsletter', '2027-01-partner') as id`;

    it("a person with a confirmed email applies once; the team and unconfirmed emails cannot", async () => {
      const mine = await asPerson(APPLICANT, async (q) => {
        await q(apply);
        const again = await attempt(q, apply);
        const rows = await q("select email, status, source, brand_name from public.partner_applications");
        return { again, rows };
      });
      expect(mine.rows).toEqual([{ email: "alex@alex.test", status: "in_review", source: "portal", brand_name: "Alex Reviews" }]);
      expect(mine.again).toMatch(/duplicate|unique/);
      expect(await asPerson(UNCONFIRMED, (q) => fails(q(apply)))).toMatch(/Confirm your email/);
      expect(await as("admin", "aal2", (q) => fails(q(apply)))).toMatch(/team cannot apply/);
      expect(await asPerson(P1, (q) => fails(q(apply)))).toMatch(/Already a partner/);
    });

    it("applicants read only their own application; affiliates.manage reads all", async () => {
      const setup = `insert into public.partner_applications (user_id, email, name, source, terms_version)
        values ('${APPLICANT}', 'alex@alex.test', 'Alex', 'portal', '2027-01-partner');`;
      const read = (q: AnyQ) => q("select email from public.partner_applications");
      expect(await asPerson(APPLICANT, read, setup)).toHaveLength(1);
      expect(await asPerson(P2, read, setup)).toEqual([]);
      expect(await as("ownerA", "aal1", read, setup)).toEqual([]);
      expect(await as("manager1", "aal2", read, setup)).toEqual([]);
      expect(await as("admin", "aal2", read, setup)).toHaveLength(1);
      expect(await as("admin", "aal1", read, setup)).toEqual([]);
    });

    it("the website's form goes through the server only", async () => {
      const site = `select public.partner_apply_public('Kim@Kim.test', 'Kim', null, null, null, '2027-01-partner') as id`;
      expect(await as("anon", "aal1", (q) => fails(q(site)))).toMatch(/permission denied/);
      expect(await as("ownerA", "aal1", (q) => fails(q(site)))).toMatch(/permission denied/);
      const rows = await as("server", "aal1", async (q) => {
        await q(site);
        return q("select email, source, user_id from public.partner_applications");
      });
      expect(rows).toEqual([{ email: "kim@kim.test", source: "site", user_id: null }]);
    });
  });

  describe("reviewing applications", () => {
    const setup = `insert into public.partner_applications (id, user_id, email, name, brand_name, source, terms_version)
      values ('${id(30)}', '${APPLICANT}', 'alex@alex.test', 'Alex', 'Alex Reviews!', 'portal', '2027-01-partner');`;
    const approve = `select public.partner_review_application('${id(30)}', 'approve') as r`;

    it("affiliates.manage approves: a partner on cash with a code from the brand", async () => {
      const r = await as("admin", "aal2", async (q) => {
        const [{ r: answer }] = await q(approve);
        const ref = await q(`select type, user_id, reward_form, status from public.referrers where id = $1`, [answer.referrer_id]);
        return { answer, ref };
      }, setup);
      expect(r.answer).toMatchObject({ result: "approved", code: "alex-reviews" });
      expect(r.ref).toEqual([{ type: "partner", user_id: APPLICANT, reward_form: "cash", status: "active" }]);
      expect(await as("manager1", "aal2", (q) => fails(q(approve)), setup)).toMatch(/Not allowed/);
      expect(await as("ownerA", "aal1", (q) => fails(q(approve)), setup)).toMatch(/Not allowed/);
      expect(await as("admin", "aal1", (q) => fails(q(approve)), setup)).toMatch(/Not allowed/);
    });

    it("declining needs a reason, which the applicant sees", async () => {
      expect(await as("admin", "aal2", (q) => fails(q(`select public.partner_review_application('${id(30)}', 'decline', ' ')`)), setup))
        .toMatch(/reason/);
      const seen = await as("admin", "aal2", async (q) => {
        await q(`select public.partner_review_application('${id(30)}', 'decline', 'No audience yet')`);
        await become(q, APPLICANT);
        return q("select status, decline_reason from public.partner_applications");
      }, setup);
      expect(seen).toEqual([{ status: "declined", decline_reason: "No audience yet" }]);
    });

    it("a partner approved by email is linked at its first sign-in with that confirmed email", async () => {
      const r = await as("server", "aal1", async (q) => {
        const [{ id: app }] = await q(`select public.partner_apply_public('later@later.test', 'Lee', 'Lee Co', null, null, '2027-01-partner') as id`);
        await become(q, U.admin, "aal2");
        const [{ r: answer }] = await q(`select public.partner_review_application($1, 'approve') as r`, [app]);
        await q("reset role");
        await q(`insert into auth.users (id, email, email_confirmed_at) values ('${id(31)}', 'later@later.test', now())`);
        await become(q, id(31));
        const [{ partner_link_account: linked }] = await q("select public.partner_link_account()");
        const [{ partner_my_program: program }] = await q("select public.partner_my_program()");
        return { answer, linked, program };
      });
      expect(r.linked).toBe(r.answer.referrer_id);
      expect(r.program).toMatchObject({ referrer_id: r.answer.referrer_id, code: "lee-co", accepted: true, us_person: null, w9_on_file: false });
    });

    it("affiliates.manage pauses a partner; nobody else can", async () => {
      expect(await as("ownerA", "aal1", (q) => fails(q(`select public.partner_set_status('${R1}', 'paused')`)))).toMatch(/Not allowed/);
      const r = await as("admin", "aal2", async (q) => {
        await q(`select public.partner_set_status('${R1}', 'paused')`);
        return q(`select status from public.referrers where id = '${R1}'`);
      });
      expect(r).toEqual([{ status: "paused" }]);
    });
  });

  describe("partner isolation", () => {
    it("a partner sees its referrals only as first name, city and what was bought", async () => {
      const rows = await asPerson(P1, (q) => q("select * from public.partner_my_referrals()"));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ first_name: "Robin", city: "Austin", status: "client", bought: ["Strategy Session (remote)"] });
      expect(Object.keys(rows[0]).sort()).toEqual(
        ["bought", "city", "first_name", "id", "joined_at", "on_hold_cents", "paid_cents", "payable_cents", "reserved_until", "status"]);
      expect(JSON.stringify(rows)).not.toMatch(/Robin Corp|Secret|in_partner1/);
    });

    it("a partner never reads client rows: companies, members, invoices, referrals", async () => {
      const r = await asPerson(P1, async (q) => ({
        orgs: await q("select id from public.organizations"),
        members: await q("select org_id from public.org_members"),
        invoices: await q("select id from public.invoices"),
        items: await q("select id from public.invoice_items"),
        referrals: await q("select id from public.referrals"),
        own: await q("select id from public.referrers"),
        earnings: await q("select id, amount_cents from public.reward_earnings"),
      }));
      expect(r).toEqual({ orgs: [], members: [], invoices: [], items: [], referrals: [], own: [{ id: R1 }], earnings: [{ id: EARN, amount_cents: 6000 }] });
    });

    it("another partner, a client and a manager see nothing of Pat", async () => {
      const read = (q: AnyQ) => q(`select id from public.reward_earnings union all select id from public.referrers where id = '${R1}'`);
      expect(await asPerson(P2, read)).toEqual([]);
      expect(await as("ownerA", "aal1", read)).toEqual([]);
      expect(await as("manager1", "aal2", read)).toEqual([]);
      expect(await as("admin", "aal2", read)).toHaveLength(2);
      expect(await asPerson(P2, (q) => q("select * from public.partner_my_referrals()"))).toEqual([]);
      expect(await as("ownerA", "aal1", (q) => fails(q("select * from public.partner_my_referrals()")))).toMatch(/Not allowed/);
    });

    it("nobody writes the new tables directly", async () => {
      expect(await asPerson(P1, (q) => fails(q(`insert into public.payouts (referrer_id, run_month, amount_cents, net_cents, method, status)
        values ('${R1}', '${MONTH}', 6000, 6000, 'standard', 'approved')`)))).toMatch(/permission denied/);
      expect(await asPerson(P1, (q) => fails(q(`update public.referrers set reward_form = 'credit'`)))).toMatch(/permission denied/);
      expect(await as("super1", "aal2", (q) => fails(q(`insert into public.partner_applications (email, name, source, terms_version)
        values ('x@x.test', 'X', 'site', 'v')`)))).toMatch(/permission denied/);
      expect(await asPerson(P1, (q) => fails(q("select * from private.referrer_tax_ids")))).toMatch(/permission denied/);
    });
  });

  describe("credit or cash", () => {
    const choose = (form: string, earning = EARN) => `select public.partner_choose_reward('${earning}', '${form}') as r`;
    const reward = `select status, form, chosen_form, credit_cents from public.reward_earnings where id = '${EARN}'`;

    it("cash needs a W-9, for a reward and for the transfer choice", async () => {
      expect(await asPerson(P1, (q) => fails(q(choose("cash"))))).toMatch(/W-9/);
      expect(await asPerson(P1, (q) => fails(q("select public.partner_set_payout_method('instant')")))).toMatch(/Not allowed/);
      const r = await asPerson(P1, async (q) => {
        await q(choose("cash"));
        await q("select public.partner_set_payout_method('instant')");
        return q(`select e.chosen_form, f.payout_method, f.us_person from public.reward_earnings e
                    join public.referrers f on f.id = e.referrer_id where e.id = '${EARN}'`);
      }, ready);
      expect(r).toEqual([{ chosen_form: "cash", payout_method: "instant", us_person: true }]);
      expect(await asPerson(P2, (q) => fails(q(choose("credit"))))).toMatch(/no longer be changed/);
      expect(await as("ownerA", "aal1", (q) => fails(q(choose("credit"))))).toMatch(/Not allowed/);
    });

    it("one reward taken as credit is added with the bonus, in a company for the partner, and is final", async () => {
      const r = await asPerson(P1, async (q) => {
        const [{ r: answer }] = await q(choose("credit"));
        const back = await attempt(q, choose("cash"));
        await q("reset role");
        const earning = await q(reward);
        const credit = await q(`select c.amount_cents, o.status, m.role from public.credits c
          join public.organizations o on o.id = c.org_id join public.org_members m on m.org_id = o.id and m.user_id = '${P1}'`);
        return { answer, back, earning, credit };
      }, ready);
      expect(r.answer).toBe("credited");
      expect(r.back).toMatch(/no longer be changed/);
      expect(r.earning).toEqual([{ status: "paid", form: "credit", chosen_form: "credit", credit_cents: 6600 }]);
      expect(r.credit).toEqual([{ amount_cents: 6600, status: "lead", role: "owner" }]);
    });

    it("a partner who is not a U.S. person gets credit only", async () => {
      const r = await asPerson(P1, async (q) => {
        const [{ n }] = await q("select public.partner_not_us_person() as n");
        return { n, earning: await q(reward), cash: await attempt(q, choose("cash")) };
      });
      expect(r.n).toBe(1);
      expect(r.earning[0]).toMatchObject({ status: "paid", form: "credit" });
      expect(await asPerson(P1, (q) => fails(q("select public.partner_not_us_person()")), ready)).toMatch(/W-9 is on file/);
    });

    it("customers have no cash at all: no W-9, no payout", async () => {
      const client = id(40);
      const setup = `insert into public.referrers (id, type, org_id) values ('${client}', 'client', '${ORG.A}');`;
      expect(await as("ownerA", "aal1", (q) => fails(q(saveW9(client))), setup)).toMatch(/credit only/);
      expect(await as("server", "aal1", async (q) => {
        await q("reset role");
        return fails(q(`insert into public.payouts (referrer_id, run_month, amount_cents, fee_cents, net_cents, method)
          values ('${client}', '${MONTH}', 6000, 0, 6000, 'standard')`));
      }, setup)).toMatch(/only to U.S. partners/);
    });
  });

  describe("W-9", () => {
    it("is saved sealed; only the last 4 digits are readable, by the referrer and billing.settings", async () => {
      const setup = `select set_config('request.jwt.claims', '{"sub":"${P1}","role":"authenticated"}', true); ${saveW9()};`;
      const read = (q: AnyQ) => q("select tin_last4, legal_name from public.referrer_tax_forms");
      expect(await asPerson(P1, read, setup)).toEqual([{ tin_last4: "6789", legal_name: "Pat Example" }]);
      expect(await asPerson(P2, read, setup)).toEqual([]);
      expect(await as("ownerA", "aal1", read, setup)).toEqual([]);
      expect(await as("admin", "aal2", read, setup)).toEqual([]);
      expect(await as("super1", "aal2", read, setup)).toHaveLength(1);
      // The sealed tax ID: in the private table, and never plain in the audit log.
      const stored = await as("server", "aal1", async (q) => {
        await q("reset role");
        const sealed = await q("select octet_length(ciphertext) > 0 as ok from private.referrer_tax_ids");
        const audit = await q("select count(*)::int as n from public.audit_log where details::text like '%123456789%' or details::text like '%Pat Example%'");
        return { sealed, audit };
      }, setup);
      expect(stored).toEqual({ sealed: [{ ok: true }], audit: [{ n: 0 }] });
    });

    it("another partner cannot sign for Pat; a bad sealed blob or unknown key is refused", async () => {
      expect(await asPerson(P2, (q) => fails(q(saveW9())))).toMatch(/Not allowed/);
      expect(await asPerson(P1, (q) => fails(q(`select public.referrer_tax_form_save('${R1}', '${W9_FORM}'::jsonb, '6789', 'nokey', '{"v":1}'::jsonb)`))))
        .toMatch(/vault key/);
    });

    it("the accountant's export is for billing.settings only, and is audited", async () => {
      const setup = `select set_config('request.jwt.claims', '{"sub":"${P1}","role":"authenticated"}', true); ${saveW9()};`;
      expect(await as("admin", "aal2", (q) => fails(q("select * from public.payout_tax_export(2026)")), setup)).toMatch(/Not allowed|superadmin/);
      expect(await asPerson(P1, (q) => fails(q("select * from public.payout_tax_export(2026)")), setup)).toMatch(/Not allowed|superadmin/);
      const n = await as("super1", "aal2", async (q) => {
        await q("select * from public.payout_tax_export(2026)");
        await q("reset role");
        return q("select count(*)::int as n from public.audit_log where action = 'payouts.tax_export'");
      }, setup);
      expect(n).toEqual([{ n: 1 }]);
    });
  });

  describe("payouts", () => {
    const start = `select public.payout_run_start('${MONTH}');`;

    it("only the server builds payouts, and the database checks the W-9 and the bank account", async () => {
      expect(await asPerson(P1, (q) => fails(q(create())))).toMatch(/permission denied/);
      expect(await as("super1", "aal2", (q) => fails(q(create())))).toMatch(/permission denied/);
      expect(await as("server", "aal1", (q) => fails(q(create())), start)).toMatch(/No W-9/);
      expect(await as("server", "aal1", (q) => fails(q(create())), `${start}
        insert into public.referrer_tax_forms (referrer_id, legal_name, tax_classification, address_line1, city, state, postal_code,
          tin_type, tin_last4, form_version, signed_name) values ('${R1}', 'Pat', 'individual', '1 Main', 'Austin', 'TX', '78701', 'ssn', '6789', 'v', 'Pat');`))
        .toMatch(/No bank/);
    });

    it("checks the amount, the minimum and the instant fee again", async () => {
      const setup = `${start}${ready}`;
      expect(await as("server", "aal1", (q) => fails(q(create(5000))), setup)).toMatch(/does not add up/);
      expect(await as("server", "aal1", (q) => fails(q(create(6000, 250, "instant"))), setup)).toMatch(/Wrong method/);
      expect(await as("server", "aal1", (q) => fails(q(create(6000, 0, "standard"))),
        `${setup} update public.settings set value = value || '{"min_payout_cents": 7000}' where key = 'referrals';`)).toMatch(/does not add up/);
      const instant = await as("server", "aal1", async (q) => {
        const [{ id: p }] = await q(create(6000, 250, "instant"));
        return q("select amount_cents, fee_cents, net_cents from public.payouts where id = $1", [p]);
      }, `${setup} update public.referrers set payout_method = 'instant' where id = '${R1}';`);
      expect(instant).toEqual([{ amount_cents: 6000, fee_cents: 250, net_cents: 5750 }]);
    });

    it("a first payout waits for approval, whatever the server says; building twice gives the same payout", async () => {
      const r = await as("server", "aal1", async (q) => {
        const [cand] = await q("select referrer_id, has_w9, recipient_ready, has_prior_payout, earnings from public.payout_candidates()");
        const [{ id: a }] = await q(create());
        const [{ id: b }] = await q(create());
        const pay = await q("select status, approval_reasons from public.payouts");
        return { cand, same: a === b, pay };
      }, `${start}${ready}`);
      expect(r.cand).toMatchObject({ referrer_id: R1, has_w9: true, recipient_ready: true, has_prior_payout: false });
      expect(r.same).toBe(true);
      expect(r.pay).toEqual([{ status: "waiting_approval", approval_reasons: ["first_payout"] }]);
    });

    it("a payout above the approval amount or with a held referral waits too", async () => {
      const r = await as("server", "aal1", async (q) => {
        const [{ id: p }] = await q(create());
        return q("select approval_reasons from public.payouts where id = $1", [p]);
      }, `${start}${ready}
        update public.settings set value = value || '{"approval_cents": 5000}' where key = 'referrals';
        update public.referrals set status = 'held', held_reason = 'same_domain' where id = '${REFERRAL}';
        update public.referrals set status = 'active', held_reason = null where id = '${REFERRAL}';`);
      expect(r[0].approval_reasons.sort()).toEqual(["first_payout", "fraud_flag", "over_limit"]);
    });

    const built = `${start}${ready} select public.payout_create('${R1}', '${MONTH}', array['${EARN}']::uuid[], '{}'::uuid[], 6000, 0, 'standard', '{first_payout}');`;
    const payout = `(select id from public.payouts where referrer_id = '${R1}')`;

    it("only a superadmin approves or holds; the partner sees its payout and why it waits", async () => {
      expect(await as("admin", "aal2", (q) => fails(q(`select public.payout_approve(${payout})`)), built)).toMatch(/superadmin/);
      expect(await as("super1", "aal1", (q) => fails(q(`select public.payout_approve(${payout})`)), built)).toMatch(/superadmin/);
      expect(await as("super1", "aal2", (q) => fails(q(`select public.payout_hold(${payout}, '')`)), built)).toMatch(/reason/);
      const r = await as("super1", "aal2", async (q) => {
        await q(`select public.payout_hold(${payout}, 'Checking the referral')`);
        await q(`select public.payout_approve(${payout})`);
        await become(q, P1);
        const mine = await q("select status, amount_cents, approval_reasons from public.payouts");
        await become(q, P2);
        const other = await q("select id from public.payouts");
        return { mine, other };
      }, built);
      expect(r.mine).toEqual([{ status: "approved", amount_cents: 6000, approval_reasons: ["first_payout"] }]);
      expect(r.other).toEqual([]);
      expect(await as("admin", "aal2", (q) => q("select * from public.payout_lines(" + payout + ")"), built)).toHaveLength(1);
      expect(await asPerson(P1, (q) => fails(q(`select * from public.payout_lines(${payout})`)), built)).toMatch(/Not allowed/);
    });

    it("paid: the rewards are paid; failed: they are payable again", async () => {
      const flow = (result: string) => as("server", "aal1", async (q) => {
        const [{ r: prep }] = await q(`select public.payout_prepare_send(${payout}) as r`);
        await q(`select public.payout_mark_sent(${payout}, 'obp_1')`);
        const [{ r: res }] = await q(`select public.payout_mark_result('obp_1', '${result}', 'account_closed') as r`);
        const e = await q(`select status, payout_id is null as free from public.reward_earnings where id = '${EARN}'`);
        const p = await q(`select status, failure_reason from public.payouts`);
        return { prep, res, e, p };
      }, `${built} update public.payouts set status = 'approved' where referrer_id = '${R1}';`);
      const paid = await flow("paid");
      expect(paid.prep).toMatchObject({ send: true, net_cents: 6000, recipient: "acct_pat", method: "standard" });
      expect(paid.e).toEqual([{ status: "paid", free: false }]);
      expect(paid.p).toEqual([{ status: "paid", failure_reason: null }]);
      const failed = await flow("failed");
      expect(failed.e).toEqual([{ status: "payable", free: true }]);
      expect(failed.p).toEqual([{ status: "failed", failure_reason: "account_closed" }]);
    });

    it("a partner paused after approval: the payout waits, still approved", async () => {
      const r = await as("server", "aal1", async (q) => {
        const [{ r: prep }] = await q(`select public.payout_prepare_send(${payout}) as r`);
        const p = await q("select status from public.payouts");
        return { prep, p };
      }, `${built} update public.payouts set status = 'approved' where referrer_id = '${R1}';
          update public.referrers set status = 'paused' where id = '${R1}';`);
      expect(r.prep).toEqual({ send: false, reason: "not_active" });
      expect(r.p).toEqual([{ status: "approved" }]);
    });

    it("payouts are never deleted", async () => {
      expect(await as("server", "aal1", async (q) => {
        await q("reset role");
        return fails(q("delete from public.payouts"));
      }, built)).toMatch(/never deleted|not deleted|kept/i);
    });

    it("the 1099 report (superadmins) flags who reached the threshold ($2,000 for 2026)", async () => {
      const r = await as("super1", "aal2", (q) => q("select referrer_id, paid_cents, reaches_threshold, threshold_cents from public.payout_tax_year_report(2026)"),
        `${built} update public.payouts set status = 'paid', paid_at = '2026-06-01', amount_cents = 250000, net_cents = 250000 where referrer_id = '${R1}';`);
      expect(r).toEqual([{ referrer_id: R1, paid_cents: "250000", reaches_threshold: true, threshold_cents: 200000 }]);
      expect(await as("admin", "aal2", (q) => fails(q("select * from public.payout_tax_year_report(2026)")))).toMatch(/Not allowed/);
    });
  });

  describe("safety", () => {
    it("everything is read-only while viewing as client A", async () => {
      const err = await as("super1", "aal2", (q) => fails(q(`select public.payout_approve('${id(99)}')`)), undefined, { "x-view-as": viewAsSession });
      expect(err).toMatch(/Read-only|Not allowed/);
    });

    it("the new tables have the two safety locks and read-only-while-viewing rules", async () => {
      const { rows } = await h.db.query(`
        select tablename, count(*)::int as n from pg_policies
         where schemaname = 'public' and permissive = 'RESTRICTIVE'
           and tablename in ('partner_applications', 'payout_runs', 'payouts', 'referrer_tax_forms')
         group by 1 order by 1`);
      expect(rows).toEqual([
        { tablename: "partner_applications", n: 4 }, { tablename: "payout_runs", n: 4 },
        { tablename: "payouts", n: 4 }, { tablename: "referrer_tax_forms", n: 4 },
      ]);
    });
  });
});
