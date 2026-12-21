// Database tests for migration 20261215120000_proposal_requests.sql: the
// team's "Send payment request" (any amount above $0 up to the balance,
// never more), the balance paid in pieces, and "Email the proposal".
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_proposal_requests");
const as = h.as;

const Q = "ef300000-0000-4000-8000-000000000001"; // signed, $10,000, 50% deposit already paid
const S = "ef300000-0000-4000-8000-000000000002"; // issued, not signed yet
const LINK = "a".repeat(64);
const TOKEN = "b".repeat(64);

// The quote guards are switched off just to write the rows directly.
const seed = `
  alter table public.quotes disable trigger user;
  insert into public.quotes (id, org_id, status, title, total_cents, deposit_percent, allow_pay_in_full, signer_name,
                             signer_email, client_legal_name, valid_until, sent_at, accepted_at)
    values ('${Q}', '${ORG.A}', 'accepted', 'Website build', 1000000, 50, true, 'Ann Owner', 'Ann@Example.com',
            'Ann Co LLC', current_date + 5, now(), now()),
           ('${S}', '${ORG.A}', 'sent', 'Chat bot', 200000, 50, true, 'Ann Owner', 'ann@example.com',
            'Ann Co LLC', current_date + 5, now(), null);
  alter table public.quotes enable trigger user;
  insert into public.proposal_links (quote_id, org_id, code_hash, code_sealed, vault_key)
    values ('${Q}', '${ORG.A}', '${LINK}', '{}'::jsonb, '${"6".repeat(64)}');
  insert into public.proposal_sessions (token_hash, quote_id, expires_at)
    values ('${TOKEN}', '${Q}', now() + interval '1 hour');
  insert into public.proposal_payments (quote_id, org_id, part, method, base_cents, amount_cents, status, paid_at)
    values ('${Q}', '${ORG.A}', 'deposit', 'ach', 500000, 500000, 'paid', now());
`;

const request = (amount: number, quote = Q, label = "Second installment") =>
  `select * from public.proposal_request_payment('${quote}', ${amount}, 'Thanks!', '${label}')`;
const state = () => `select * from public.proposal_pay_state('${LINK}', '${TOKEN}')`;
const start = () => `select * from public.proposal_pay_start('${LINK}', '${TOKEN}', 'balance', 'ach', false, null, null)`;

async function refused(q: Query, sql: string): Promise<string | false> {
  await q("savepoint try_it");
  const err = await fails(q(sql));
  await q("rollback to savepoint try_it");
  return err;
}

describe.skipIf(!ADMIN_URL)("payment requests for a signed proposal", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  }, 120_000);
  afterAll(() => h.teardown());

  it("the team sees the balance, and may ask for any amount up to it, never more", async () => {
    const out = await as("super1", "aal2", async (q) => {
      const [balance] = await q(`select * from public.proposal_balance('${Q}')`);
      const tooMuch = await refused(q, request(500001));
      const zero = await refused(q, request(0));
      const noName = await refused(q, request(1000, Q, "  "));
      const [first] = await q(request(200000));
      const [second] = await q(request(500000));
      const open = await q(`select amount_cents from public.proposal_payment_requests where quote_id = '${Q}' and status = 'open'`);
      const [after] = await q(`select * from public.proposal_balance('${Q}')`);
      return { balance, tooMuch, zero, noName, first, second, open, after };
    });
    expect(out.balance).toMatchObject({ remaining_cents: "500000", requestable: true, open_request_cents: null });
    expect(out.tooMuch).toMatch(/no more than the balance/);
    expect(out.zero).toMatch(/no more than the balance/);
    expect(out.noName).toMatch(/payment a name/);
    // Card = (bank + $0.30) / 0.971.
    expect(out.first).toMatchObject({ amount_cents: "200000", card_cents: "206004", remaining_cents: "500000",
                                      signer_email: "ann@example.com", client_name: "Ann Co LLC",
                                      label: "Second installment" });
    // A new request replaces the open one.
    expect(out.second).toMatchObject({ amount_cents: "500000" });
    expect(out.open).toEqual([{ amount_cents: "500000" }]);
    expect(out.after).toMatchObject({ open_request_cents: "500000" });
  });

  it("clients, unassigned managers and unsigned proposals get no request", async () => {
    expect(await as("ownerA", "aal1", (q) => fails(q(request(1000))))).toMatch(/Not allowed/);
    expect(await as("manager2", "aal2", (q) => fails(q(request(1000))))).toMatch(/Not allowed/);
    expect(await as("super1", "aal2", (q) => fails(q(request(1000, S))))).toMatch(/no balance/);
    expect(await as("anon", "aal1", (q) => fails(q(request(1000))))).toMatch(/permission denied/);
  });

  it("the client pays the requested piece, then the rest, then nothing is left", async () => {
    const setup = `insert into public.proposal_payment_requests (quote_id, org_id, amount_cents, sent_to, label)
                   values ('${Q}', '${ORG.A}', 200000, 'ann@example.com', 'Second installment')`;
    const out = await as("server", "aal1", async (q) => {
      const [before] = await q(state());
      const [p1] = await q(start());
      await q(`select public.proposal_pay_session('${p1.payment_id}', 'cs_piece')`);
      await q(`select public.proposal_pay_update('cs_piece', 'paid', null)`);
      const [label] = await q(`select public.proposal_payment_label('${p1.payment_id}') as label`);
      const [mid] = await q(state());
      const [p2] = await q(start());
      await q(`select public.proposal_pay_session('${p2.payment_id}', 'cs_rest')`);
      await q(`select public.proposal_pay_update('cs_rest', 'paid', null)`);
      const [end] = await q(state());
      await q("reset role");
      const reqs = await q(`select status from public.proposal_payment_requests where quote_id = '${Q}'`);
      const tied = await q(`select request_id is not null as tied from public.proposal_payments
                             where quote_id = '${Q}' and part = 'balance' order by created_at`);
      return { before, p1, label, mid, p2, end, reqs, tied };
    }, setup);
    expect(out.before.payable).toEqual([{ part: "balance", ach: 200000, card: 206004, label: "Second installment" }]);
    expect(out.label.label).toBe("Second installment");
    expect(out.p1).toMatchObject({ base_cents: "200000" });
    expect(out.mid).toMatchObject({ remaining_cents: "300000", payable: [{ part: "balance", ach: 300000, card: 308991, label: null }] });
    expect(out.p2).toMatchObject({ base_cents: "300000" });
    expect(out.end).toMatchObject({ remaining_cents: "0", payable: [] });
    expect(out.reqs).toEqual([{ status: "paid" }]);
    expect(out.tied.map((r) => r.tied)).toEqual([true, false]);
  });

  it("emailing the proposal: only issued, unsigned ones, by the team, and it is on the trail", async () => {
    const out = await as("super1", "aal2", async (q) => {
      const [ok] = await q(`select * from public.proposal_email_check('${S}')`);
      const signed = await refused(q, `select * from public.proposal_email_check('${Q}')`);
      await q("reset role");
      const trail = await q(`select event from public.proposal_events where quote_id = '${S}'`);
      return { ok, signed, trail };
    });
    expect(out.ok).toMatchObject({ signer_email: "ann@example.com", title: "Chat bot" });
    expect(out.signed).toMatch(/issued, unsigned/);
    expect(out.trail).toEqual([{ event: "emailed" }]);
    expect(await as("ownerA", "aal1", (q) => fails(q(`select * from public.proposal_email_check('${S}')`)))).toMatch(/Not allowed/);
  });
});
