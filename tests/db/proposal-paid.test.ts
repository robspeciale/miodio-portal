// Database tests for migration 20261213135000_proposal_paid.sql: once a
// proposal payment is paid, the portal records it without a Stripe invoice
// (a paid record with the quote's lines at their share, plus the card fee),
// the payment, the company becomes a client, the CRM deal is won, and the
// signer is invited as an Owner. Running it again changes nothing.
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness, fails } from "./harness";

const h = createHarness("portal_test_proposal_paid");
const as = h.as;

const Q = "ef300000-0000-4000-8000-000000000001"; // $1,000.01 in two lines, 50% deposit
const PAY_DEP = "ef300000-0000-4000-8000-0000000000d1";
const PAY_BAL = "ef300000-0000-4000-8000-0000000000b1";
const INVITE = "9".repeat(64);

// A lead company with an open deal, an accepted proposal of two lines, and
// a paid card deposit plus a paid bank balance (as Stripe would leave them).
const seed = `
  update public.organizations set status = 'lead' where id = '${ORG.B}';
  insert into public.deals (org_id, stage_id, title, source)
    select '${ORG.B}', id, 'Website', 'manual' from public.pipeline_stages where key = 'quote_sent';
  alter table public.quotes disable trigger user;
  alter table public.quote_items disable trigger user;
  insert into public.quotes (id, org_id, status, title, total_cents, deposit_percent, signer_name, signer_email, sent_at, accepted_at)
    values ('${Q}', '${ORG.B}', 'accepted', 'Website build', 100001, 50, 'Bo Signer', 'Bo@Example.com', now(), now());
  update public.quotes set proposal_number = 1777 where id = '${Q}';
  insert into public.quote_items (org_id, quote_id, offer_id, description, quantity, unit_price_cents, position)
    select '${ORG.B}'::uuid, '${Q}'::uuid, (select id from public.offers order by key limit 1), 'Design', 1, 33333, 0
    union all
    select '${ORG.B}'::uuid, '${Q}'::uuid, (select id from public.offers order by key offset 1 limit 1), 'Build', 2, 33334, 1;
  alter table public.quote_items enable trigger user;
  alter table public.quotes enable trigger user;
  insert into public.proposal_payments (id, quote_id, org_id, part, method, base_cents, amount_cents, status,
                                        stripe_checkout_session_id, stripe_payment_intent_id, paid_at)
    values ('${PAY_DEP}', '${Q}', '${ORG.B}', 'deposit', 'card', 50001, 51525, 'paid', 'cs_dep', 'pi_dep', now()),
           ('${PAY_BAL}', '${Q}', '${ORG.B}', 'balance', 'ach', 50000, 50000, 'paid', 'cs_bal', 'pi_bal', now());
`;

const record = (cs: string, invite: string | null = INVITE) =>
  `select * from public.proposal_paid_record('${cs}', ${invite ? `'${invite}'` : "null"})`;

describe.skipIf(!ADMIN_URL)("recording a paid proposal", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  }, 120_000);
  afterAll(() => h.teardown());

  it("records the deposit with its lines and card fee, the payment, a client, a won deal and an Owner invite", async () => {
    const out = await as("server", "aal1", async (q) => {
      const [first] = await q(record("cs_dep"));
      const [again] = await q(record("cs_dep"));
      await q("reset role");
      const [inv] = await q(`select number, kind, status, total_cents, amount_due_cents, stripe_invoice_id from public.invoices where id = '${first.invoice_id}'`);
      const lines = await q(`select description, amount_cents, is_expense from public.invoice_items where invoice_id = '${first.invoice_id}' order by position`);
      const pays = await q(`select method, amount_cents, stripe_payment_intent_id from public.payments where invoice_id = '${first.invoice_id}'`);
      const [org] = await q(`select status from public.organizations where id = '${ORG.B}'`);
      const deals = await q(`select s.key, d.close_reason, d.value_cents from public.deals d join public.pipeline_stages s on s.id = d.stage_id where d.org_id = '${ORG.B}'`);
      const invites = await q(`select email, client_role, full_name from public.invitations where org_id = '${ORG.B}' and revoked_at is null and accepted_at is null`);
      return { first, again, inv, lines, pays, org, deals, invites };
    });
    expect(out.first).toMatchObject({ newly: true, part: "deposit", amount_cents: "51525", proposal_number: "1777", signer_email: "bo@example.com" });
    expect(out.first.invitation_id).toBeTruthy();
    expect(out.again).toMatchObject({ newly: false, invoice_id: out.first.invoice_id, invitation_id: null });
    expect(out.inv).toEqual({ number: "MD-1777-1", kind: "deposit", status: "paid", total_cents: 51525, amount_due_cents: 0, stripe_invoice_id: null });
    // 33,333 and 66,668 of 100,001, cut to add up to the 50,001 deposit exactly.
    expect(out.lines).toEqual([
      { description: "Deposit (50%): Design", amount_cents: 16667, is_expense: false },
      { description: "Deposit (50%): Build", amount_cents: 33334, is_expense: false },
      { description: "Card processing fee", amount_cents: 1524, is_expense: true },
    ]);
    expect(out.pays).toEqual([{ method: "card", amount_cents: 51525, stripe_payment_intent_id: "pi_dep" }]);
    expect(out.org.status).toBe("client");
    expect(out.deals).toEqual([{ key: "won", close_reason: "Proposal MD-1777 signed and paid", value_cents: "100001" }]);
    expect(out.invites).toEqual([{ email: "bo@example.com", client_role: "owner", full_name: "Bo Signer" }]);
  });

  it("the balance gets the second number, no fee line and no second deal; unknown or unpaid Checkouts do nothing", async () => {
    const out = await as("server", "aal1", async (q) => {
      await q(record("cs_dep"));
      const [bal] = await q(record("cs_bal", null));
      const nothing = await q(record("cs_nope"));
      await q("reset role");
      const [inv] = await q(`select number, kind from public.invoices where id = '${bal.invoice_id}'`);
      const lines = await q(`select amount_cents from public.invoice_items where invoice_id = '${bal.invoice_id}' order by position`);
      const [deals] = await q(`select count(*)::int as n from public.deals where org_id = '${ORG.B}'`);
      return { bal, nothing, inv, lines, deals };
    });
    expect(out.bal).toMatchObject({ newly: true, part: "balance", invitation_id: null });
    expect(out.inv).toEqual({ number: "MD-1777-2", kind: "milestone" });
    expect(out.lines.map((l) => l.amount_cents)).toEqual([16666, 33334]);
    expect(out.deals.n).toBe(1);
    expect(out.nothing).toEqual([]);
  });

  it("a Strategy Session paid at Checkout gets one portal paid record with its lines", async () => {
    const out = await as("server", "aal1", async (q) => {
      await q("reset role");
      const [b] = await q(`insert into public.bookings (org_id, booking_type, cal_booking_uid, starts_at, ends_at, attendee_name, attendee_email)
        values ('${ORG.A}', 'clarity_remote', 'uid-paid-1', now() + interval '2 days', now() + interval '2 days 1 hour', 'Pat', 'pat@example.com')
        returning id`);
      await q("set local role service_role");
      const lines = JSON.stringify([
        { offer_id: null, description: "Strategy Session", amount_cents: 150000, is_expense: false },
        { offer_id: null, description: "On-site travel", amount_cents: 100000, is_expense: true },
      ]);
      const [first] = await q(`select public.server_record_booking_paid('${b.id}', '${lines}'::jsonb) as id`);
      const [again] = await q(`select public.server_record_booking_paid('${b.id}', '${lines}'::jsonb) as id`);
      await q("reset role");
      const [inv] = await q(`select kind, status, total_cents, stripe_invoice_id from public.invoices where id = '${first.id}'`);
      const items = await q(`select amount_cents, is_expense from public.invoice_items where invoice_id = '${first.id}' order by position`);
      return { first, again, inv, items };
    });
    expect(out.again.id).toBe(out.first.id);
    expect(out.inv).toEqual({ kind: "clarity_session", status: "paid", total_cents: 250000, stripe_invoice_id: null });
    expect(out.items).toEqual([{ amount_cents: 150000, is_expense: false }, { amount_cents: 100000, is_expense: true }]);
  });

  it("the company reads its paid record; browsers cannot run the function", async () => {
    await h.db.query(record("cs_dep"));
    const mine = await as("ownerB", "aal1", (q) => q(`select number from public.invoices where quote_id = '${Q}'`));
    expect(mine).toEqual([{ number: "MD-1777-1" }]);
    expect(await as("ownerA", "aal1", (q) => q(`select number from public.invoices where quote_id = '${Q}'`))).toEqual([]);
    expect(await as("ownerB", "aal1", (q) => fails(q(record("cs_dep"))))).toMatch(/permission denied/);
    expect(await as("ownerB", "aal1", (q) => fails(q(`select public.server_record_booking_paid(gen_random_uuid(), '[]'::jsonb)`)))).toMatch(/permission denied/);
  });
});
