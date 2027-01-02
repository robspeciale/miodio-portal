// Database tests for migration 20261213134000_proposal_pay.sql: paying a
// signed proposal on its link page. Prices are worked out in the database
// (deposit share), one Checkout is open at a time, a part is paid
// once, Stripe's news only moves a payment forward, and test proposals only
// take test payments.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_proposal_pay");
const as = h.as;

const Q = "ef200000-0000-4000-8000-000000000001"; // signed, $10,000, 50% deposit, pay in full allowed
const T = "ef200000-0000-4000-8000-000000000002"; // signed TEST proposal, $1,000, 40% deposit
const LINK = "4".repeat(64);
const TOKEN = "5".repeat(64);
const TLINK = "7".repeat(64);
const TTOKEN = "8".repeat(64);

// Two accepted proposals with links and open sessions. The quote guards are
// switched off just to write the rows directly.
const seed = `
  alter table public.quotes disable trigger user;
  insert into public.quotes (id, org_id, status, title, total_cents, deposit_percent, allow_pay_in_full, signer_name,
                             signer_email, valid_until, sent_at, accepted_at)
    values ('${Q}', '${ORG.A}', 'accepted', 'Website build', 1000000, 50, true, 'Ann Owner', 'ann@example.com',
            current_date - 1, now(), now()),
           ('${T}', '${ORG.A}', 'accepted', 'Practice', 100000, 40, false, 'Ann Owner', 'ann@example.com',
            current_date + 5, now(), now());
  update public.quotes set is_test = true where id = '${T}';
  alter table public.quotes enable trigger user;
  insert into public.proposal_links (quote_id, org_id, code_hash, code_sealed, vault_key)
    values ('${Q}', '${ORG.A}', '${LINK}', '{}'::jsonb, '${"6".repeat(64)}'),
           ('${T}', '${ORG.A}', '${TLINK}', '{}'::jsonb, '${"6".repeat(64)}');
  insert into public.proposal_sessions (token_hash, quote_id, expires_at)
    values ('${TOKEN}', '${Q}', now() + interval '1 hour'), ('${TTOKEN}', '${T}', now() + interval '1 hour');
`;

const start = (part: string, method: string, test = false, link = LINK, token = TOKEN) =>
  `select * from public.proposal_pay_start('${link}', '${token}', '${part}', '${method}', ${test}, '192.0.2.9'::inet, 'Browser')`;
const state = (link = LINK, token = TOKEN) => `select * from public.proposal_pay_state('${link}', '${token}')`;

// Runs a statement that should fail inside its own savepoint.
async function refused(q: Query, sql: string): Promise<string | false> {
  await q("savepoint try_it");
  const err = await fails(q(sql));
  await q("rollback to savepoint try_it");
  return err;
}

describe.skipIf(!ADMIN_URL)("paying a signed proposal", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  }, 120_000);
  afterAll(() => h.teardown());

  it("offers the deposit and paying in full, the same by bank and card, even past the expiry date", async () => {
    const [s] = await as("server", "aal1", (q) => q(state()));
    expect(s.total_cents).toBe("1000000");
    // The same by bank and by card (the legal expert's answer A10).
    expect(s.payable).toEqual([
      { part: "deposit", ach: 500000, card: 500000, label: null },
      { part: "full", ach: 1000000, card: 1000000, label: null },
    ]);
    expect(s.payments).toEqual([]);
  });

  it("starts a payment with the price worked out here, and replaces an older open one", async () => {
    const out = await as("server", "aal1", async (q) => {
      const [first] = await q(start("deposit", "card"));
      await q(`select public.proposal_pay_session('${first.payment_id}', 'cs_first')`);
      const [second] = await q(start("full", "ach"));
      await q("reset role");
      const rows = await q(`select part, method, status, amount_cents from public.proposal_payments where quote_id = '${Q}' order by created_at`);
      return { first, second, rows };
    });
    expect(out.first).toMatchObject({ base_cents: "500000", amount_cents: "500000", title: "Website build", expired_sessions: [] });
    expect(out.second).toMatchObject({ base_cents: "1000000", amount_cents: "1000000", expired_sessions: ["cs_first"] });
    expect(out.rows.map((r) => r.status)).toEqual(["expired", "open"]);
  });

  it("refuses parts that are not open, wrong sessions, and live payments for test proposals", async () => {
    const out = await as("server", "aal1", async (q) => ({
      balance: await refused(q, start("balance", "ach")),
      method: await refused(q, start("deposit", "cash")),
      session: await refused(q, start("deposit", "ach", false, LINK, TTOKEN)),
      liveTest: await refused(q, start("deposit", "ach", false, TLINK, TTOKEN)),
      testLive: await refused(q, start("deposit", "ach", true)),
      noFull: await refused(q, start("full", "ach", true, TLINK, TTOKEN)),
    }));
    expect(out.balance).toMatch(/not open/);
    expect(out.method).toMatch(/not open/);
    expect(out.session).toMatch(/not available/);
    expect(out.liveTest).toMatch(/test payments only/);
    expect(out.testLive).toMatch(/test payments only/);
    expect(out.noFull).toMatch(/not open/);
  });

  it("a bank deposit clears, then the balance opens; nothing moves backward", async () => {
    const out = await as("server", "aal1", async (q) => {
      const [p] = await q(start("deposit", "ach"));
      await q(`select public.proposal_pay_session('${p.payment_id}', 'cs_dep')`);
      const processing = await q(`select public.proposal_pay_update('cs_dep', 'processing', 'pi_1') as quote`);
      const [clearing] = await q(state());
      // While clearing, nothing else can start.
      const blocked = await refused(q, start("full", "card"));
      const paid = await q(`select public.proposal_pay_update('cs_dep', 'paid', null) as quote`);
      const back = await q(`select public.proposal_pay_update('cs_dep', 'failed', null) as quote`);
      const unknown = await q(`select public.proposal_pay_update('cs_nope', 'paid', null) as quote`);
      const [after] = await q(state());
      const [bal] = await q(start("balance", "card"));
      return { processing, clearing, blocked, paid, back, unknown, after, bal };
    });
    expect(out.processing[0].quote).toBe(Q);
    expect(out.clearing.payable).toEqual([]);
    expect(out.blocked).toMatch(/not open/);
    expect(out.paid[0].quote).toBe(Q);
    expect(out.back[0].quote).toBeNull();
    expect(out.unknown[0].quote).toBeNull();
    expect(out.after.payable).toEqual([{ part: "balance", ach: 500000, card: 500000, label: null }]);
    expect(out.after.payments).toMatchObject([{ part: "deposit", method: "ach", amount: 500000, status: "paid" }]);
    expect(out.bal).toMatchObject({ base_cents: "500000", amount_cents: "500000" });
  });

  it("a test proposal pays its 40% deposit in test mode", async () => {
    const [p] = await as("server", "aal1", (q) => q(start("deposit", "ach", true, TLINK, TTOKEN)));
    expect(p).toMatchObject({ base_cents: "40000", amount_cents: "40000" });
  });

  it("the company reads its payments; others, and browsers, change nothing", async () => {
    await h.db.query(`select public.proposal_pay_start('${LINK}', '${TOKEN}', 'deposit', 'ach', false, null, null)`);
    const mine = await as("ownerA", "aal1", (q) => q(`select part from public.proposal_payments where quote_id = '${Q}'`));
    expect(mine.length).toBeGreaterThan(0);
    expect(await as("ownerB", "aal1", (q) => q(`select part from public.proposal_payments`))).toEqual([]);
    expect(await as("ownerA", "aal1", (q) => fails(q(`update public.proposal_payments set status = 'paid'`)))).toMatch(/permission denied/);
    expect(await as("ownerA", "aal1", (q) => fails(q(state())))).toMatch(/permission denied/);
    expect(await as("anon", "aal1", (q) => fails(q(start("deposit", "ach"))))).toMatch(/permission denied/);
  });
});
