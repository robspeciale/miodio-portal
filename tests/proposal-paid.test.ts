// Step 6 of the sign-and-pay flow (src/lib/agreements/proposal-paid.ts):
// once a proposal payment is paid, the referral reward runs every time,
// while the Owner invitation and the "payment received" email go out only
// the first time. Fake database, recorded calls.
import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));

import { afterProposalPaid, paidEmail, type AfterPaidDeps, type PaidRecord } from "../src/lib/agreements/proposal-paid";
import { applyProposalCheckout } from "../src/lib/agreements/proposal-pay";

const RECORD: PaidRecord = {
  invoice_id: "inv-1", newly: true, payment_id: "pay-1", org_id: "org-1", quote_id: "q-1", part: "deposit", method: "card",
  amount_cents: 51_525, proposal_number: 1777, title: "Website build", signer_email: "bo@example.com", signer_name: "Bo",
  org_name: "Bo Co", invitation_id: "invite-1",
};

function world(record: PaidRecord | null) {
  const calls = { rpc: [] as Record<string, unknown>[], referral: [] as string[], invite: [] as Record<string, unknown>[], email: [] as { to: string; subject: string; text: string }[] };
  const db = {
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      calls.rpc.push(args);
      return { data: record ? [record] : [], error: null };
    },
  } as unknown as SupabaseClient;
  const deps: AfterPaidDeps = {
    db,
    referral: async (id) => { calls.referral.push(id); },
    invite: async (i) => { calls.invite.push(i); },
    email: async (e) => { calls.email.push(e as never); },
  };
  return { deps, calls };
}

describe("after a proposal payment is paid", () => {
  it("the first time: referral, Owner invitation with the secret whose hash went to the database, and the email", async () => {
    const { deps, calls } = world(RECORD);
    expect(await afterProposalPaid(deps, "cs_1")).toEqual(RECORD);
    expect(calls.rpc[0]).toMatchObject({ p_checkout_session: "cs_1" });
    expect(String(calls.rpc[0].p_invite_token_hash)).toMatch(/^[0-9a-f]{64}$/);
    expect(calls.referral).toEqual(["inv-1"]);
    expect(calls.invite[0]).toMatchObject({ id: "invite-1", email: "bo@example.com", orgName: "Bo Co", role: "owner" });
    expect(String(calls.invite[0].token)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(calls.email[0]).toMatchObject({ to: "bo@example.com", subject: "Payment received for MioDio proposal MD-1777" });
    expect(calls.email[0].text).toContain("$515.25 (deposit)");
  });

  it("again: only the referral (safe to repeat), no second email or invitation", async () => {
    const { deps, calls } = world({ ...RECORD, newly: false, invitation_id: null });
    await afterProposalPaid(deps, "cs_1");
    expect(calls.referral).toEqual(["inv-1"]);
    expect(calls.invite).toEqual([]);
    expect(calls.email).toEqual([]);
  });

  it("not a paid proposal Checkout: nothing", async () => {
    const { deps, calls } = world(null);
    expect(await afterProposalPaid(deps, "cs_x")).toBeNull();
    expect(calls.referral).toEqual([]);
  });

  it("the email points to Billing when there is no invitation, and names the bank receipt for ACH", () => {
    const mail = paidEmail({ ...RECORD, method: "ach", invitation_id: null }, false);
    expect(mail.text).toContain("bank payment");
    expect(mail.text).toContain("/billing");
  });

  it("recording Stripe's news runs step 6 only for a paid Checkout", async () => {
    const after: string[] = [];
    const db = { rpc: async () => ({ data: "q1", error: null }) } as unknown as SupabaseClient;
    const s = (over: Record<string, unknown>) =>
      ({ id: "cs_9", metadata: { kind: "proposal_payment" }, ...over }) as unknown as Stripe.Checkout.Session;
    await applyProposalCheckout(db, s({ status: "complete", payment_status: "paid" }), undefined, async (id) => { after.push(id); });
    await applyProposalCheckout(db, s({ status: "complete", payment_status: "unpaid", payment_intent: "pi" }), undefined, async (id) => { after.push(`x${id}`); });
    expect(after).toEqual(["cs_9"]);
  });
});
