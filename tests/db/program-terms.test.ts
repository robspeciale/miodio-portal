// Database tests for migration 20270102160000_program_terms.sql (the partner
// and customer referral terms). Proves:
//   * accepting: an old version is refused; the proof (words, version, time,
//     account, address, browser) is kept; only a customer's Owner may join;
//   * no acceptance, no new reward; a partner on the old draft is stopped;
//   * which referrer wins: typed code, then the newest valid link inside the
//     window, with a fallback to an earlier valid one; someone MioDio already
//     knew before the first link belongs to nobody;
//   * a refund cancels a reward only inside the 30 days; later only the team
//     can take it back, for an error or fraud, with a written reason; spent
//     credit comes off the next credit reward;
//   * the amount of a referral already made never changes.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PARTNER_CHECKBOX, CUSTOMER_CHECKBOX, PARTNER_TERMS_VERSION, CUSTOMER_TERMS_VERSION } from "../../src/lib/referrals/terms/versions";
import { ADMIN_URL, ORG, U, createHarness, fails } from "./harness";

const h = createHarness("portal_test_program_terms");
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyQ = (sql: string, params?: unknown[]) => Promise<any[]>;
const as = <T,>(user: Parameters<typeof h.as>[0], aal: "aal1" | "aal2", fn: (q: AnyQ) => Promise<T>, setup?: string) =>
  h.as(user, aal, fn as Parameters<typeof h.as>[2], setup) as Promise<T>;

const id = (n: number) => `e9600000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PAT = id(1), QUINN = id(2), NEW = id(3);      // two partners, and a new visitor
const R1 = id(10), R2 = id(11);                     // the partners' referrer rows
const NEW_ORG = id(20), REF_ORG = id(21), REFERRAL = id(22), INV = id(23), RULE = id(25), RATE = id(26), EARN = id(27);

// Signs in as someone who is not one of the harness's sample accounts.
async function become(q: AnyQ, sub: string) {
  await q("reset role");
  await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub, aal: "aal1", role: "authenticated" })]);
  await q("set local role authenticated");
}

// Pat referred Robin Corp, which paid $600. "payable" is when the hold ends.
const reward = (payable: string, status = "pending", n = 0) => `
  insert into public.invoice_items (id, invoice_id, org_id, stripe_line_id, amount_cents)
    values ('${id(30 + n)}', '${INV}', '${REF_ORG}', 'il_${n}', 60000);
  insert into public.reward_earnings (id, referral_id, referrer_id, org_id, invoice_id, invoice_item_id, rule_id, rate_id,
      rate_kind, base_cents, amount_cents, status, payable_at)
    values ('${n ? id(40 + n) : EARN}', '${REFERRAL}', '${R1}', '${REF_ORG}', '${INV}', '${id(30 + n)}', '${RULE}', '${RATE}',
      'percent', 60000, 6000, '${status}', ${payable});`;
// The links a browser used, newest first.
const link = (code: string, daysAgo: number, typed = false) => ({ code, at: new Date(Date.now() - daysAgo * 86_400_000).toISOString(), typed });
const visitor = `
  insert into auth.users (id, email) values ('${NEW}', 'robin@newco.test');
  insert into public.organizations (id, name, status) values ('${NEW_ORG}', 'New Co', 'lead');
  insert into public.org_members (org_id, user_id, role) values ('${NEW_ORG}', '${NEW}', 'owner');`;
const attribute = async (q: AnyQ, links: unknown[]) => {
  await q("select public.referral_attribute_new_lead($1, $2, $3::jsonb)", [NEW_ORG, NEW, JSON.stringify(links)]);
  return (await q("select referrer_id from public.referrals where org_id = $1", [NEW_ORG]))[0]?.referrer_id ?? null;
};

describe.skipIf(!ADMIN_URL)("program terms", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(`
      insert into auth.users (id, email, email_confirmed_at) values ('${PAT}', 'pat@pat.test', now()), ('${QUINN}', 'quinn@quinn.test', now());
      insert into public.referrers (id, type, user_id, status, brand_name, terms_accepted_at, terms_version) values
        ('${R1}', 'partner', '${PAT}', 'active', 'Pat Media', now(), '2027-01-partner'),
        ('${R2}', 'partner', '${QUINN}', 'active', 'Quinn Co', now(), '2027-01-partner');
      insert into public.referral_codes (referrer_id, code) values ('${R1}', 'patmedia'), ('${R2}', 'quinnco');
      insert into public.reward_rules (id, scope, referrer_id) values ('${RULE}', 'referrer', '${R1}');
      insert into public.reward_rates (id, rule_id, kind, percent_bps) values ('${RATE}', '${RULE}', 'percent', 1000);
      insert into public.organizations (id, name, status) values ('${REF_ORG}', 'Robin Corp', 'client');
      insert into public.referrals (id, referrer_id, org_id, attribution, status, rule_id, first_name)
        values ('${REFERRAL}', '${R1}', '${REF_ORG}', 'link', 'active', '${RULE}', 'Robin');
      insert into public.invoices (id, org_id, stripe_invoice_id, status, total_cents, amount_paid_cents, paid_at)
        values ('${INV}', '${REF_ORG}', 'in_terms1', 'paid', 60000, 60000, now());`);
  }, 120_000);
  afterAll(() => h.teardown());

  describe("accepting", () => {
    it("the versions and checkbox words in the code are the ones in the database", async () => {
      const { rows } = await h.db.query(`select private.program_terms_version('partner') pv, private.program_terms_version('client') cv,
        private.program_checkbox_text('partner') pt, private.program_checkbox_text('client') ct`);
      expect(rows[0]).toEqual({ pv: PARTNER_TERMS_VERSION, cv: CUSTOMER_TERMS_VERSION, pt: PARTNER_CHECKBOX, ct: CUSTOMER_CHECKBOX });
    });

    it("a customer's Owner joins; the proof is kept; nobody else may, and not with an old version", async () => {
      const join = (version = "2027-01-referral", org: string = ORG.A) => `select public.referral_accept_terms('${org}', '${version}', 'Firefox')`;
      const r = await as("ownerA", "aal1", async (q) => {
        const [{ p: before }] = await q(`select public.referral_my_program('${ORG.A}') p`);
        await q(join());
        const [{ p: after }] = await q(`select public.referral_my_program('${ORG.A}') p`);
        await q("reset role");
        const proof = await q("select program, terms_version as version, checkbox_text, email, org_id, user_id, user_agent from private.program_acceptances");
        return { before, after, proof };
      });
      expect(r.before).toMatchObject({ accepted: false, code: null, can_accept: true });
      expect(r.after).toMatchObject({ accepted: true, reward_form: "credit" });
      expect(r.after.code).toBeTruthy();
      expect(r.proof).toEqual([{ program: "client", version: "2027-01-referral", checkbox_text: CUSTOMER_CHECKBOX,
        email: "ownerA@example.test", org_id: ORG.A, user_id: U.ownerA, user_agent: "Firefox" }]);

      expect(await as("ownerA", "aal1", (q) => fails(q(join("2026-old"))))).toMatch(/terms changed/);
      expect(await as("memberA", "aal1", (q) => fails(q(join())))).toMatch(/Only the Owner/);
      expect(await as("ownerB", "aal1", (q) => fails(q(join())))).toMatch(/Only the Owner/);
      expect(await as("lead", "aal1", (q) => fails(q(join(undefined, ORG.L))))).toMatch(/Only the Owner/);
      expect(await as("ownerA", "aal1", (q) => fails(q("select 1 from private.program_acceptances")))).toMatch(/permission denied/);
    });

    it("no acceptance, no new reward: a partner on the old draft earns again only after accepting", async () => {
      const count = async (q: AnyQ) => (await q("select count(*)::int n from public.reward_earnings"))[0].n;
      const old = `update public.referrers set terms_version = '2026-12-draft' where id = '${R1}';`;
      const r = await as("server", "aal1", async (q) => {
        await q("reset role");
        await q(reward("now()"));
        const blocked = await count(q);
        await become(q, PAT);
        await q("select public.partner_accept_terms('2027-01-partner', 'Firefox')");
        await q("reset role");
        await q(reward("now()", "pending", 1));
        return { blocked, after: await count(q) };
      }, old);
      expect(r).toEqual({ blocked: 0, after: 1 });
    });
  });

  describe("which referrer a new lead belongs to", () => {
    it("the newest valid link wins; an unknown or own code falls back to the earlier one", async () => {
      expect(await as("server", "aal1", (q) => attribute(q, [link("quinnco", 1), link("patmedia", 5)]), visitor)).toBe(R2);
      expect(await as("server", "aal1", (q) => attribute(q, [link("nobody", 1), link("patmedia", 5)]), visitor)).toBe(R1);
      // The visitor is Quinn with a second company: their own link is skipped.
      const self = `${visitor} update public.referrers set user_id = '${NEW}' where id = '${R2}';`;
      expect(await as("server", "aal1", (q) => attribute(q, [link("quinnco", 1), link("patmedia", 5)]), self)).toBe(R1);
    });

    it("a typed code beats a newer link; a link older than the window counts for nobody", async () => {
      expect(await as("server", "aal1", (q) => attribute(q, [link("quinnco", 1), link("patmedia", 5, true)]), visitor)).toBe(R1);
      expect(await as("server", "aal1", (q) => attribute(q, [link("patmedia", 91)]), visitor)).toBeNull();
      expect(await as("server", "aal1", (q) => attribute(q, [link("patmedia", 89)]), visitor)).toBe(R1);
    });

    it("someone MioDio already knew before the first link belongs to nobody", async () => {
      const known = (days: number) => `${visitor}
        insert into public.bookings (booking_type, cal_booking_uid, starts_at, ends_at, attendee_name, attendee_email, created_at)
          values ('clarity_remote', 'known-1', now(), now() + interval '1 hour', 'Robin', 'robin@newco.test', now() - interval '${days} days');`;
      expect(await as("server", "aal1", (q) => attribute(q, [link("patmedia", 5)]), known(10))).toBeNull();
      expect(await as("server", "aal1", (q) => attribute(q, [link("patmedia", 5)]), known(2))).toBe(R1);
    });
  });

  describe("taking rewards back", () => {
    const status = async (q: AnyQ) => (await q("select status, reversal_reason from public.reward_earnings"))[0];

    it("a refund cancels inside the 30 days and changes nothing after", async () => {
      const refund = (q: AnyQ) => q(`select public.referral_reverse_invoice('${INV}', 'refund')`);
      expect(await as("server", "aal1", async (q) => { await refund(q); return status(q); }, reward("now() + interval '1 day'")))
        .toEqual({ status: "reversed", reversal_reason: "refund" });
      expect(await as("server", "aal1", async (q) => { await refund(q); return status(q); }, reward("now() - interval '1 day'")))
        .toEqual({ status: "pending", reversal_reason: null });
      expect(await as("server", "aal1", async (q) => { await refund(q); return status(q); }, reward("now() - interval '1 day'", "payable")))
        .toEqual({ status: "payable", reversal_reason: null });
    });

    it("only a superadmin takes an earned reward back, with a written reason; spent credit comes off the next one", async () => {
      const back = (reason: string, note: string) => `select public.reward_reverse('${EARN}', '${reason}', '${note}') r`;
      const setup = reward("now() - interval '1 day'");
      expect(await as("admin", "aal2", (q) => fails(q(back("fraud", "Fake sale"))), setup)).toMatch(/Only a superadmin/);
      expect(await as("super1", "aal2", (q) => fails(q(back("fraud", " "))), setup)).toMatch(/write what happened/);

      const r = await as("server", "aal1", async (q) => {
        await q("select public.referral_release_rewards()");
        await q("reset role");
        // Half of the $60 credit was already used on an invoice.
        await q(`insert into public.invoices (org_id, stripe_invoice_id, status, credit_id, credit_applied_cents)
          select org_id, 'in_used', 'paid', id, 3000 from public.credits where kind = 'referral'`);
        await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: U.super1, aal: "aal2", role: "authenticated" })]);
        await q("set local role authenticated");
        const [{ r: answer }] = await q(back("error", "Counted twice"));
        await q("reset role");
        await q(reward("now() - interval '1 day'", "pending", 1));
        await q(`update public.reward_earnings set chosen_form = 'credit' where id = '${id(41)}'`);
        await q("select public.referral_release_rewards()");
        return {
          answer,
          owed: (await q(`select credit_owed_cents n from public.referrers where id = '${R1}'`))[0].n,
          credits: await q("select amount_cents, status from public.credits where kind = 'referral' order by status"),
          next: (await q(`select credit_cents, offset_cents from public.reward_earnings where id = '${id(41)}'`))[0],
        };
      }, `${setup} update public.reward_earnings set chosen_form = 'credit';`);
      expect(r.answer).toEqual({ credit_used_cents: 3000 });
      expect(r.owed).toBe(0);
      expect(r.credits).toEqual([{ amount_cents: 3000, status: "open" }, { amount_cents: 6000, status: "void" }]);
      expect(r.next).toEqual({ credit_cents: 3000, offset_cents: 3000 });
    });
  });

  it("the amount of a referral already made never changes", async () => {
    expect(await as("server", "aal1", async (q) => {
      await q("reset role");
      await q(`insert into public.reward_rules (id, scope, referrer_id) values ('${id(50)}', 'referrer', '${R2}')`);
      return fails(q(`update public.referrals set rule_id = '${id(50)}' where id = '${REFERRAL}'`));
    })).toMatch(/only to new referrals/);
  });
});
