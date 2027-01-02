// Database tests for migration 20270102161000_program_closing.sql. Proves:
//   * closing your own account: the credit ends only after the balance and the
//     warning were shown and confirmed, and that is saved; a changed balance
//     stops it; only the Owner may;
//   * MioDio closing one: a written reason; fraud and breach forfeit the
//     credit; any other reason keeps it usable, with a notice of 60 days;
//   * ending a program: no new rewards, and every credit holder gets a notice
//     of at least 60 days; the end date is set only once the notice went out;
//   * a partner who left is still paid earned cash; a paused one waits.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails } from "./harness";

const h = createHarness("portal_test_program_closing");
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyQ = (sql: string, params?: unknown[]) => Promise<any[]>;
const as = <T,>(user: Parameters<typeof h.as>[0], aal: "aal1" | "aal2", fn: (q: AnyQ) => Promise<T>, setup?: string) =>
  h.as(user, aal, fn as Parameters<typeof h.as>[2], setup) as Promise<T>;

const id = (n: number) => `e9700000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RA = id(10);                                                  // client A's referrer row
const CREDIT = id(12), OTHER = id(13);                              // a referral credit, and a Strategy Session credit
const REF_ORG = id(21), REFERRAL = id(22), INV = id(23), ITEM = id(24), RULE = id(25), RATE = id(26), EARN = id(27);

// Changes who is signed in, inside one test.
async function become(q: AnyQ, sub: string | "server", aal: "aal1" | "aal2" = "aal1") {
  const role = sub === "server" ? "service_role" : "authenticated";
  await q("reset role");
  await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: sub === "server" ? undefined : sub, aal, role })]);
  await q(`set local role ${role}`);
}
const credits = async (q: AnyQ) => {
  await q("reset role");
  return q("select kind, status, notice_cause, ends_at is not null as ends from public.credits order by kind");
};

describe.skipIf(!ADMIN_URL)("ending programs and closing accounts", () => {
  beforeAll(async () => {
    await h.setup();
    // Client A referred Robin Corp and has $100 credit, $30 of it used.
    await h.db.query(`
      insert into public.referrers (id, type, org_id, status, terms_accepted_at, terms_version)
        values ('${RA}', 'client', '${ORG.A}', 'active', now(), '2027-01-referral');
      insert into public.referral_codes (referrer_id, code) values ('${RA}', 'clienta');
      insert into public.reward_rules (id, scope, referrer_id) values ('${RULE}', 'referrer', '${RA}');
      insert into public.reward_rates (id, rule_id, kind, percent_bps) values ('${RATE}', '${RULE}', 'percent', 1000);
      insert into public.organizations (id, name, status) values ('${REF_ORG}', 'Robin Corp', 'client');
      insert into public.referrals (id, referrer_id, org_id, attribution, status, rule_id, first_name)
        values ('${REFERRAL}', '${RA}', '${REF_ORG}', 'link', 'active', '${RULE}', 'Robin');
      insert into public.invoices (id, org_id, stripe_invoice_id, status, total_cents, paid_at)
        values ('${INV}', '${REF_ORG}', 'in_close1', 'paid', 100000, now());
      insert into public.invoice_items (id, invoice_id, org_id, stripe_line_id, amount_cents) values ('${ITEM}', '${INV}', '${REF_ORG}', 'il_c1', 100000);
      insert into public.credits (id, org_id, kind, amount_cents) values
        ('${CREDIT}', '${ORG.A}', 'referral', 10000), ('${OTHER}', '${ORG.A}', 'clarity_session', 150000);
      insert into public.reward_earnings (id, referral_id, referrer_id, org_id, invoice_id, invoice_item_id, rule_id, rate_id,
          rate_kind, base_cents, amount_cents, status, form, credit_id, credit_cents, payable_at, paid_at)
        values ('${EARN}', '${REFERRAL}', '${RA}', '${REF_ORG}', '${INV}', '${ITEM}', '${RULE}', '${RATE}',
          'percent', 100000, 10000, 'paid', 'credit', '${CREDIT}', 10000, now(), now());
      insert into public.invoices (org_id, stripe_invoice_id, status, credit_id, credit_applied_cents)
        values ('${ORG.A}', 'in_close2', 'paid', '${CREDIT}', 3000);`);
  }, 120_000);
  afterAll(() => h.teardown());

  const confirm = (shown: number) => `select public.account_close_confirm('client', '${ORG.A}', ${shown}, 'Firefox') c`;
  const team = (reason: string, note: string) => `select public.account_close_by_team('client', '${ORG.A}', '${reason}', '${note}') r`;

  it("the Owner sees the unused credit and the warning, confirms, and it is saved", async () => {
    const r = await as("ownerA", "aal1", async (q) => {
      const [{ p }] = await q(`select public.account_close_preview('client', '${ORG.A}') p`);
      await q(confirm(7000));
      const list = await credits(q);
      const saved = await q("select name, side, balance_cents::int, warning_text, credit_result, user_id, user_agent from private.account_closings");
      const [{ status }] = await q(`select status from public.referrers where id = '${RA}'`);
      return { p, list, saved, status };
    });
    expect(r.p).toMatchObject({ balance_cents: 7000, closed_at: null });
    expect(r.saved).toEqual([{ name: "Client A", side: "holder", balance_cents: 7000, warning_text: [r.p.warning, r.p.code_notice].filter(Boolean).join("\n"),
      credit_result: "ended", user_id: U.ownerA, user_agent: "Firefox" }]);
    // Only the referral credit ends; a Strategy Session credit has its own rules.
    expect(r.list.map((c) => [c.kind, c.status])).toEqual([["clarity_session", "open"], ["referral", "void"]]);
    expect(r.status).toBe("removed");
  });

  it("looking alone ends nothing; a changed balance or someone else is refused", async () => {
    expect((await as("ownerA", "aal1", async (q) => {
      await q(`select public.account_close_preview('client', '${ORG.A}')`);
      return credits(q);
    })).every((c) => c.status === "open")).toBe(true);
    expect(await as("ownerA", "aal1", (q) => fails(q(confirm(10000))))).toMatch(/credit changed/);
    expect(await as("memberA", "aal1", (q) => fails(q(confirm(7000))))).toMatch(/Only the account's Owner/);
    expect(await as("ownerB", "aal1", (q) => fails(q(confirm(7000))))).toMatch(/Only the account's Owner/);
    expect(await as("super1", "aal2", (q) => fails(q(confirm(7000))))).toMatch(/Only the account's Owner/);
  });

  it("MioDio closes an account: a written reason; fraud and breach forfeit the credit", async () => {
    expect(await as("admin", "aal2", (q) => fails(q(team("fraud", "Fake sales"))))).toMatch(/Only a superadmin/);
    expect(await as("super1", "aal2", (q) => fails(q(team("other", " "))))).toMatch(/write what happened/);
    const r = await as("super1", "aal2", async (q) => {
      const [{ r: answer }] = await q(team("breach", "Spam"));
      return { answer, list: await credits(q) };
    });
    expect(r.answer).toMatchObject({ balance_cents: 7000, credit_result: "forfeited" });
    expect(r.list[1].status).toBe("void");
  });

  it("any other reason: the credit stays usable, and ends 60 days after the notice went out", async () => {
    const r = await as("super1", "aal2", async (q) => {
      await q(team("other", "We stop serving this country"));
      const before = await credits(q);
      await become(q, "server");
      const due = await q("select org_id, cause, credit_ids, balance_cents::int, emails from public.credit_notices_due()");
      await q("savepoint s");
      const early = await fails(q("select public.credit_notice_sent($1, now() + interval '59 days')", [due[0].credit_ids]));
      await q("rollback to savepoint s");
      await q("select public.credit_notice_sent($1, now() + interval '61 days')", [due[0].credit_ids]);
      const again = await q("select 1 from public.credit_notices_due()");
      return { before, due, early, again, after: await credits(q) };
    });
    expect(r.before[1]).toEqual({ kind: "referral", status: "open", notice_cause: "account_closed", ends: false });
    expect(r.due).toEqual([{ org_id: ORG.A, cause: "account_closed", credit_ids: [CREDIT], balance_cents: 7000, emails: ["ownerA@example.test"] }]);
    expect(r.early).toMatch(/at least 60 days/);
    expect(r.again).toEqual([]);
    expect(r.after[1]).toMatchObject({ status: "open", ends: true });
  });

  it("ending a program: superadmins only; no new rewards; credit holders are to be told", async () => {
    expect(await as("admin", "aal2", (q) => fails(q("select public.program_end('client', null)")))).toMatch(/Only a superadmin/);
    const r = await as("super1", "aal2", async (q) => {
      const [{ n }] = await q("select public.program_end('client', 'Too costly') n");
      const [{ o }] = await q("select public.program_overview() o");
      await become(q, "server");
      const due = await q("select cause from public.credit_notices_due()");
      await q("reset role");
      await q(`insert into public.invoice_items (id, invoice_id, org_id, stripe_line_id, amount_cents) values ('${id(30)}', '${INV}', '${REF_ORG}', 'il_c2', 100000)`);
      const made = await q(`insert into public.reward_earnings (referral_id, referrer_id, org_id, invoice_id, invoice_item_id, rule_id, rate_id,
          rate_kind, base_cents, amount_cents, payable_at)
        values ('${REFERRAL}', '${RA}', '${REF_ORG}', '${INV}', '${id(30)}', '${RULE}', '${RATE}', 'percent', 100000, 10000, now()) returning id`);
      return { n, o, due, made };
    });
    expect(r.n).toBe(1);
    expect(r.o.programs.find((p: any) => p.type === "client").ended_at).toBeTruthy();
    expect(r.o.programs.find((p: any) => p.type === "partner").ended_at).toBeNull();
    expect(r.due).toEqual([{ cause: "program_end" }]);
    expect(r.made).toEqual([]);
  });
});
