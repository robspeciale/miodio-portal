// Database tests for care plan agreements and bank permissions
// (20270102154000_care_plan_agreements.sql).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, ORG, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_care_plans");
const ID = "54000000-0000-4000-8000-000000000001";
const server = <T>(fn: (q: Query) => Promise<T>, setup?: string) => h.as("server", "aal2", fn, setup);
async function refused(q: Query, sql: string) {
  await q("savepoint try_it");
  const err = await fails(q(sql));
  await q("rollback to savepoint try_it");
  return err;
}
const OFFER = "(select id from public.offers where offer_type = 'care_plan' order by key limit 1)";
const agreed = `insert into public.care_plan_agreements (id, org_id, offer_id, status, user_id, method, price_cents, name, email, business, disclosure, terms, agreement, agreed_at)
  values ('${ID}', '${ORG.A}', ${OFFER}, 'agreed', '${U.ownerA}', 'bank', 50000, 'Ana Diaz', 'ana@example.test', '{"company": "Diaz"}', 'Each month.', '{"plan": "Checkup"}', 'The papers', now())`;
const offered = `insert into public.care_plan_agreements (org_id, offer_id, status, trial_days) values ('${ORG.A}', ${OFFER}, 'offered', 30)`;
const permission = `insert into public.bank_authorizations (id, org_id, subject, subject_id, email, words, ticked_at, ip) values ('${ID}', '${ORG.A}', 'invoice', '${ID}', 'ana@example.test', 'I authorize it.', now(), '192.0.2.1')`;

beforeAll(async () => { if (ADMIN_URL) await h.setup(); }, 120_000);
afterAll(() => h.teardown());

describe.skipIf(!ADMIN_URL)("care plan agreements", () => {
  it("only the server reads or writes them, and the bank permissions", async () => {
    for (const who of ["anon", "lead", "ownerA", "admin", "super1"] as const) {
      for (const sql of ["select id from public.care_plan_agreements", "select id from public.bank_authorizations", agreed, permission]) {
        expect(await h.as(who, "aal2", (q) => fails(q(sql)))).toMatch(/permission denied/);
      }
    }
  });
  it("what was agreed never changes; the plan's number is added once", async () => server(async (q) => {
    await q(agreed);
    for (const set of ["price_cents = 1", "disclosure = 'Other'", "agreement = 'Other'", "status = 'offered'", "email = 'b@example.test'"]) {
      expect(await refused(q, `update public.care_plan_agreements set ${set}`)).toMatch(/never changes/);
    }
    await q("update public.care_plan_agreements set stripe_subscription_id = 'sub_1', confirmed_at = now()");
    expect(await refused(q, "update public.care_plan_agreements set stripe_subscription_id = 'sub_2'")).toMatch(/never changes/);
  }));
  it("one open offer for a company, and no agreement without its words", async () => server(async (q) => {
    await q(offered);
    expect(await refused(q, offered)).toMatch(/one_offer/);
    await q(agreed); // beside the offer
    expect(await refused(q, `insert into public.care_plan_agreements (org_id, offer_id, status) values ('${ORG.A}', ${OFFER}, 'agreed')`)).toMatch(/check/);
  }));
  it("a bank permission keeps its words; only Stripe's ids are added", async () => server(async (q) => {
    await q(permission);
    await q("update public.bank_authorizations set stripe_payment_intent_id = 'pi_1', stripe_mandate_id = 'mandate_1'");
    expect(await refused(q, "update public.bank_authorizations set words = 'Other'")).toMatch(/permission denied/);
    expect(await refused(q, "delete from public.bank_authorizations")).toMatch(/permission denied/);
  }));
});
