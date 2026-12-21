// Database tests for migration 20261221100000_proposal_balance_reason.sql:
// the team quote page must say WHY "Send payment request" is not offered.
//   * signed, deposit not paid yet -> "deposit" (not "a bank payment is clearing");
//   * a Checkout the client opened and left without paying -> no block at all;
//   * only a real bank (ACH) payment that is clearing -> "clearing".
// Harness and sample accounts: tests/db/harness.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, createHarness } from "./harness";

const h = createHarness("portal_test_proposal_balance_reason");
const as = h.as;

const NONE = "ef400000-0000-4000-8000-000000000001"; // signed, nothing paid (like MD-1004)
const DEP = "ef400000-0000-4000-8000-000000000002"; // signed, deposit paid

// The quote guards are switched off just to write the rows directly.
const seed = `
  alter table public.quotes disable trigger user;
  insert into public.quotes (id, org_id, status, title, total_cents, deposit_percent, allow_pay_in_full, signer_name,
                             signer_email, client_legal_name, valid_until, sent_at, accepted_at)
    values ('${NONE}', '${ORG.A}', 'accepted', 'Test proposal', 10000, 50, true, 'Joe Tester', 'joe@example.com',
            'Summit Property Care', current_date + 5, now(), now()),
           ('${DEP}', '${ORG.A}', 'accepted', 'Website build', 1000000, 50, true, 'Ann Owner', 'ann@example.com',
            'Ann Co LLC', current_date + 5, now(), now());
  alter table public.quotes enable trigger user;
  insert into public.proposal_payments (quote_id, org_id, part, method, base_cents, amount_cents, status, paid_at)
    values ('${DEP}', '${ORG.A}', 'deposit', 'ach', 500000, 500000, 'paid', now());
`;

// One payment row added for one test only (each test runs in a rolled-back transaction).
const pay = (quote: string, part: string, status: "open" | "processing" | "expired") =>
  `insert into public.proposal_payments (quote_id, org_id, part, method, base_cents, amount_cents, status, stripe_checkout_session_id)
   values ('${quote}', '${ORG.A}', '${part}', 'ach', 5000, 5000, '${status}', 'cs_${quote.slice(-2)}_${status}')`;

const balance = (quote: string) =>
  as("super1", "aal2", async (q) => (await q(`select * from public.proposal_balance('${quote}')`))[0]);

describe.skipIf(!ADMIN_URL)("why a payment request can't be sent", () => {
  beforeAll(async () => {
    await h.setup();
    await h.db.query(seed);
  }, 120_000);
  afterAll(() => h.teardown());

  it("signed but nothing paid yet: waiting on the deposit, not on a clearing bank payment", async () => {
    expect(await balance(NONE)).toMatchObject({ remaining_cents: "10000", requestable: false, waiting_on: "deposit" });
  });

  it("a deposit Checkout opened and left unpaid still waits on the deposit, never 'clearing'", async () => {
    const out = await as("super1", "aal2", async (q) => (await q(`select * from public.proposal_balance('${NONE}')`))[0],
      pay(NONE, "deposit", "open"));
    expect(out).toMatchObject({ requestable: false, waiting_on: "deposit" });
  });

  it("deposit paid: a request can be sent, even with an abandoned or expired balance Checkout", async () => {
    expect(await balance(DEP)).toMatchObject({ remaining_cents: "500000", requestable: true, waiting_on: null });
    for (const status of ["open", "expired"] as const) {
      const out = await as("super1", "aal2", async (q) => (await q(`select * from public.proposal_balance('${DEP}')`))[0],
        pay(DEP, "balance", status));
      expect(out).toMatchObject({ requestable: true, waiting_on: null });
    }
  });

  it("only a real bank payment that is clearing blocks a request", async () => {
    const out = await as("super1", "aal2", async (q) => (await q(`select * from public.proposal_balance('${DEP}')`))[0],
      pay(DEP, "balance", "processing"));
    expect(out).toMatchObject({ requestable: false, waiting_on: "clearing" });
  });

  it("paid in full: nothing to wait on", async () => {
    const out = await as("super1", "aal2", async (q) => (await q(`select * from public.proposal_balance('${DEP}')`))[0],
      `insert into public.proposal_payments (quote_id, org_id, part, method, base_cents, amount_cents, status, paid_at)
       values ('${DEP}', '${ORG.A}', 'balance', 'ach', 500000, 500000, 'paid', now())`);
    expect(out).toMatchObject({ remaining_cents: "0", requestable: false, waiting_on: null });
  });
});
