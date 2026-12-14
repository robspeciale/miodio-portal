// Referral reward math (src/lib/referrals/rules.ts), the rewards form
// (rule-form.ts), code checks (code.ts), the earn steps (earn.ts) with a
// pretend store held in memory, and the Stripe webhook calling the referral
// hooks. No database, no network: Stripe is the fake one in billing-fakes.ts.
//
// The owner's rates used throughout: MCC Starter $250 flat, MCC Full $500
// flat, everything else 10%.
import { describe, expect, it, vi } from "vitest";
import Stripe from "stripe";

vi.mock("server-only", () => ({}));

import { computeRewards, fullyRefunded, type Offer, type PaidInvoice, type PriorEarning, type Rule } from "../src/lib/referrals/rules";
import { parsePercent, parseRuleForm } from "../src/lib/referrals/rule-form";
import { parseCode, parseEmail, parsePage } from "../src/lib/referrals/code";
import { rewardsAfterDispute, rewardsAfterRefund, rewardsForPaidInvoice } from "../src/lib/referrals/earn";
import type { EarningRow, LiveReferral, ReferralStore } from "../src/lib/referrals/store";
import { processWebhook } from "../src/lib/billing/webhook";
import { ORG_LEAD, fakeDeps } from "./billing-fakes";

// ---------------------------------------------------------------------
// Offers and the default rule
// ---------------------------------------------------------------------
const OFFERS: Offer[] = [
  { id: "starter", key: "mcc_starter", type: "service" },
  { id: "full", key: "mcc_full", type: "service" },
  { id: "clarity", key: "clarity_onsite", type: "service" },
  { id: "fibers", key: "ai_fibers", type: "service" },
  { id: "care", key: "care_plan", type: "care_plan" },
  { id: "travel", key: "onsite_travel", type: "expense" },
];
const offers = new Map(OFFERS.map((o) => [o.id, o]));

const DEFAULT_RATES: Rule["rates"] = [
  { id: "r-starter", offerId: "starter", kind: "flat", flatCents: 25_000, percentBps: null },
  { id: "r-full", offerId: "full", kind: "flat", flatCents: 50_000, percentBps: null },
  { id: "r-other", offerId: null, kind: "percent", flatCents: null, percentBps: 1000 },
];
const rule = (over: Partial<Rule> = {}): Rule => ({
  id: "rule-1", duration: "first_purchase", months: null, capCents: null, rates: DEFAULT_RATES, ...over,
});

let n = 0;
// One paid invoice. Lines: [offerId, amount, credit?].
function inv(over: Partial<Omit<PaidInvoice, "lines">> & { lines?: [string | null, number, number?][] }): PaidInvoice {
  const id = over.id ?? `inv-${++n}`;
  return {
    id, paidAt: over.paidAt ?? "2027-01-01T00:00:00Z", kind: over.kind ?? "one_off",
    quoteId: over.quoteId ?? null, bookingId: over.bookingId ?? null, clarityCreditApplied: over.clarityCreditApplied ?? false,
    lines: (over.lines ?? []).map(([offerId, amount, credit], i) => ({
      id: `${id}-l${i}`, offerId, amountCents: amount, creditAppliedCents: credit ?? 0,
      isExpense: offerId === "travel",
    })),
  };
}

// The rewards an invoice earns, plus them added to the history of priors.
function run(r: Rule, history: PaidInvoice[], invoiceId: string, prior: PriorEarning[] = []) {
  return computeRewards({ rule: r, invoiceId, history, offers, prior });
}
const asPrior = (e: ReturnType<typeof run>): PriorEarning[] => e.map((x) => ({
  offerId: x.offerId, rateKind: x.rateKind, amountCents: x.amountCents, clarityOffsetCents: x.clarityOffsetCents, reversed: false,
}));
const total = (e: ReturnType<typeof run>) => e.reduce((s, x) => s + x.amountCents, 0);

// ---------------------------------------------------------------------
// The math
// ---------------------------------------------------------------------
describe("computeRewards", () => {
  it("first order: MCC Full earns $500 flat, MCC Starter $250", () => {
    const a = inv({ quoteId: "q1", kind: "deposit", lines: [["full", 150_000]] });
    expect(run(rule(), [a], a.id)).toMatchObject([{ rateKind: "flat", amountCents: 50_000 }]);
    const b = inv({ quoteId: "q2", kind: "deposit", lines: [["starter", 80_000]] });
    expect(total(run(rule(), [b], b.id))).toBe(25_000);
  });

  it("a flat reward is earned once per order: the milestone after the deposit earns nothing", () => {
    const dep = inv({ quoteId: "q1", kind: "deposit", paidAt: "2027-01-01T00:00:00Z", lines: [["full", 150_000]] });
    const mile = inv({ quoteId: "q1", kind: "milestone", paidAt: "2027-02-01T00:00:00Z", lines: [["full", 150_000]] });
    const first = run(rule(), [dep, mile], dep.id);
    expect(run(rule(), [dep, mile], mile.id, asPrior(first))).toEqual([]);
  });

  it("a percentage is earned on every payment of the order (deposit and milestones)", () => {
    const dep = inv({ quoteId: "q1", kind: "deposit", paidAt: "2027-01-01T00:00:00Z", lines: [["fibers", 200_000]] });
    const mile = inv({ quoteId: "q1", kind: "milestone", paidAt: "2027-02-01T00:00:00Z", lines: [["fibers", 300_000]] });
    expect(total(run(rule(), [dep, mile], dep.id))).toBe(20_000);
    expect(total(run(rule(), [dep, mile], mile.id))).toBe(30_000);
  });

  it("expense lines (on-site travel) never earn", () => {
    const a = inv({ bookingId: "b1", kind: "clarity_session", lines: [["clarity", 150_000], ["travel", 40_000]] });
    const e = run(rule(), [a], a.id);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ offerId: "clarity", baseCents: 150_000, amountCents: 15_000 });
  });

  it("Clarity-then-build with the session fee credited: $150 + $350 = $500 in all, not $650", () => {
    const s = inv({ bookingId: "b1", kind: "clarity_session", paidAt: "2027-01-01T00:00:00Z", lines: [["clarity", 150_000]] });
    const build = inv({ quoteId: "q1", kind: "deposit", paidAt: "2027-01-20T00:00:00Z", clarityCreditApplied: true,
      lines: [["full", 300_000, 150_000]] });
    const first = run(rule(), [s, build], s.id);
    expect(total(first)).toBe(15_000);
    const second = run(rule(), [s, build], build.id, asPrior(first));
    expect(second).toMatchObject([{ amountCents: 35_000, clarityOffsetCents: 15_000 }]);
    expect(total(first) + total(second)).toBe(50_000);
  });

  it("Clarity-then-build without the credit: both earn in full ($150 + $500)", () => {
    const s = inv({ bookingId: "b1", kind: "clarity_session", paidAt: "2027-01-01T00:00:00Z", lines: [["clarity", 150_000]] });
    const build = inv({ quoteId: "q1", kind: "deposit", paidAt: "2027-03-20T00:00:00Z", lines: [["full", 300_000]] });
    const first = run(rule(), [s, build], s.id);
    expect(total(first) + total(run(rule(), [s, build], build.id, asPrior(first)))).toBe(65_000);
  });

  it("Clarity-then-percent build with the credit: 10% of what was paid after the credit", () => {
    const s = inv({ bookingId: "b1", kind: "clarity_session", paidAt: "2027-01-01T00:00:00Z", lines: [["clarity", 150_000]] });
    const build = inv({ quoteId: "q1", kind: "deposit", paidAt: "2027-01-20T00:00:00Z", clarityCreditApplied: true,
      lines: [["fibers", 500_000, 150_000]] });
    const first = run(rule(), [s, build], s.id);
    expect(run(rule(), [s, build], build.id, asPrior(first))).toMatchObject([{ baseCents: 350_000, amountCents: 35_000 }]);
  });

  it("first_purchase: a second, later order earns nothing (no Strategy Session first)", () => {
    const a = inv({ quoteId: "q1", kind: "deposit", paidAt: "2027-01-01T00:00:00Z", lines: [["fibers", 100_000]] });
    const b = inv({ quoteId: "q2", kind: "deposit", paidAt: "2027-05-01T00:00:00Z", lines: [["fibers", 100_000]] });
    expect(run(rule(), [a, b], b.id)).toEqual([]);
  });

  it("first_purchase: a care plan right after the first order earns once, on its first month", () => {
    const a = inv({ quoteId: "q1", kind: "deposit", paidAt: "2027-01-01T00:00:00Z", lines: [["full", 300_000]] });
    const c1 = inv({ kind: "care_plan", paidAt: "2027-02-01T00:00:00Z", lines: [["care", 29_900]] });
    const c2 = inv({ kind: "care_plan", paidAt: "2027-03-01T00:00:00Z", lines: [["care", 29_900]] });
    expect(total(run(rule(), [a, c1, c2], c1.id))).toBe(2_990);
    expect(run(rule(), [a, c1, c2], c2.id)).toEqual([]);
  });

  it("months: every payment within N months of the first earns, later ones do not", () => {
    const r = rule({ duration: "months", months: 12 });
    const c1 = inv({ kind: "care_plan", paidAt: "2027-01-15T00:00:00Z", lines: [["care", 29_900]] });
    const c2 = inv({ kind: "care_plan", paidAt: "2027-12-15T00:00:00Z", lines: [["care", 29_900]] });
    const c3 = inv({ kind: "care_plan", paidAt: "2028-01-15T00:00:00Z", lines: [["care", 29_900]] });
    const h = [c1, c2, c3];
    expect(total(run(r, h, c1.id))).toBe(2_990);
    expect(total(run(r, h, c2.id))).toBe(2_990);
    expect(run(r, h, c3.id)).toEqual([]);
  });

  it("moving from MCC Starter to MCC Full earns the difference ($250 more, $500 in all)", () => {
    const r = rule({ duration: "months", months: 12 });
    const a = inv({ quoteId: "q1", kind: "deposit", paidAt: "2027-01-01T00:00:00Z", lines: [["starter", 80_000]] });
    const b = inv({ quoteId: "q2", kind: "deposit", paidAt: "2027-04-01T00:00:00Z", lines: [["full", 220_000]] });
    const first = run(r, [a, b], a.id);
    const second = run(r, [a, b], b.id, asPrior(first));
    expect(second).toMatchObject([{ amountCents: 25_000, upgradeOffsetCents: 25_000 }]);
  });

  it("the dollar cap limits the total a referral earns", () => {
    const r = rule({ duration: "months", months: 12, capCents: 40_000 });
    const a = inv({ quoteId: "q1", kind: "deposit", paidAt: "2027-01-01T00:00:00Z", lines: [["fibers", 300_000]] });
    const b = inv({ quoteId: "q2", kind: "deposit", paidAt: "2027-02-01T00:00:00Z", lines: [["fibers", 300_000]] });
    const first = run(r, [a, b], a.id);
    expect(total(first)).toBe(30_000);
    expect(total(run(r, [a, b], b.id, asPrior(first)))).toBe(10_000);
  });

  it("a reversed reward no longer counts toward the cap or the session offset", () => {
    const r = rule({ duration: "months", months: 12, capCents: 30_000 });
    const a = inv({ quoteId: "q1", kind: "deposit", paidAt: "2027-01-01T00:00:00Z", lines: [["fibers", 300_000]] });
    const b = inv({ quoteId: "q2", kind: "deposit", paidAt: "2027-02-01T00:00:00Z", lines: [["fibers", 300_000]] });
    const prior = asPrior(run(r, [a, b], a.id)).map((p) => ({ ...p, reversed: true }));
    expect(total(run(r, [a, b], b.id, prior))).toBe(30_000);
  });

  it("an unknown invoice or a zero line earns nothing", () => {
    const a = inv({ lines: [["fibers", 0]] });
    expect(run(rule(), [a], a.id)).toEqual([]);
    expect(run(rule(), [a], "nope")).toEqual([]);
  });

  it("fullyRefunded: only a refund of everything paid", () => {
    expect(fullyRefunded(10_000, 10_000)).toBe(true);
    expect(fullyRefunded(10_000, 5_000)).toBe(false);
    expect(fullyRefunded(0, 0)).toBe(false);
  });
});

// ---------------------------------------------------------------------
// Form and code checks
// ---------------------------------------------------------------------
describe("parseRuleForm and code checks", () => {
  const form = (values: Record<string, string>) => (k: string) => values[k] ?? null;

  it("reads flat dollars, percentages, months, cap and bonus", () => {
    expect(parseRuleForm(form({
      duration: "months", months: "12", cap: "1,000", bonus: "10",
      rate_kind_other: "percent", rate_value_other: "10",
      rate_kind_full: "flat", rate_value_full: "500", rate_kind_starter: "",
    }), ["full", "starter"])).toEqual({
      duration: "months", months: 12, cap_cents: 100_000, credit_bonus_percent: 10,
      rates: [{ offer_id: null, kind: "percent", percent_bps: 1000 }, { offer_id: "full", kind: "flat", flat_cents: 50_000 }],
    });
  });

  it("refuses a missing every-other rate, bad months or over 100%", () => {
    expect(parseRuleForm(form({ duration: "first_purchase" }), [])).toBeNull();
    expect(parseRuleForm(form({ duration: "months", months: "0", rate_kind_other: "percent", rate_value_other: "10" }), [])).toBeNull();
    expect(parseRuleForm(form({ duration: "first_purchase", rate_kind_other: "percent", rate_value_other: "120" }), [])).toBeNull();
    expect(parsePercent("12.5%")).toBe(1250);
    expect(parsePercent("abc")).toBeNull();
  });

  it("codes, pages and emails", () => {
    expect(parseCode(" Pat-2027 ")).toBe("Pat-2027");
    expect(parseCode("a")).toBeNull();
    expect(parseCode("bad code!")).toBeNull();
    expect(parsePage("/services/mcc?utm=x")).toBe("/services/mcc");
    expect(parsePage("https://evil.test/")).toBeNull();
    expect(parseEmail(" Pat@Example.com ")).toBe("pat@example.com");
    expect(parseEmail("pat@")).toBeNull();
  });
});

// ---------------------------------------------------------------------
// earn.ts with a store in memory
// ---------------------------------------------------------------------
function memoryReferralStore(opts: { history: PaidInvoice[]; referral: LiveReferral | null; paid?: number; refunded?: number }) {
  const rows: EarningRow[] = [];
  const reversed: string[] = [];
  let activated = 0;
  const store: ReferralStore = {
    async invoiceOrg() { return "org-1"; },
    async referralForOrg() { return opts.referral; },
    async paidInvoices() { return opts.history; },
    async offers() { return offers; },
    async priorEarnings() { return rows.map((r) => ({ offerId: r.offerId, rateKind: r.rateKind, amountCents: r.amountCents, clarityOffsetCents: r.clarityOffsetCents, reversed: false })); },
    async insertEarnings(add) {
      const fresh = add.filter((a) => !rows.some((r) => r.invoiceItemId === a.invoiceItemId));
      rows.push(...fresh);
      return fresh.length;
    },
    async activate() { activated++; },
    async holdDays() { return 30; },
    async refundState() { return { paidCents: opts.paid ?? 0, refundedCents: opts.refunded ?? 0 }; },
    async reverseInvoice(id) { reversed.push(id); return { reversed: rows.length, credit_used: 0 }; },
  };
  return { store, rows, reversed, activated: () => activated };
}

describe("earn steps", () => {
  const referral: LiveReferral = { id: "ref-1", referrerId: "rr-1", referrerOrgId: "org-ref", status: "reserved", rule: rule() };

  it("writes pending rewards held 30 days, activates a reserved lead, alerts the referrer, and is safe twice", async () => {
    const a = inv({ id: "inv-paid", quoteId: "q1", kind: "deposit", paidAt: "2027-01-01T00:00:00.000Z", lines: [["full", 150_000]] });
    const m = memoryReferralStore({ history: [a], referral });
    const alerts: unknown[] = [];
    const deps = { store: m.store, alert: (e: unknown) => { alerts.push(e); } };
    expect(await rewardsForPaidInvoice(deps, a.id)).toBe(1);
    expect(m.rows[0]).toMatchObject({ amountCents: 50_000, payableAt: "2027-01-31T00:00:00.000Z", referralId: "ref-1" });
    expect(m.activated()).toBe(1);
    expect(alerts).toEqual([{ type: "referralRewardEarned", referrerOrgId: "org-ref" }]);
    expect(await rewardsForPaidInvoice(deps, a.id)).toBe(0);
    expect(alerts).toHaveLength(1);
  });

  it("no referral: nothing", async () => {
    const a = inv({ lines: [["full", 150_000]] });
    const m = memoryReferralStore({ history: [a], referral: null });
    expect(await rewardsForPaidInvoice({ store: m.store, alert: () => {} }, a.id)).toBe(0);
  });

  it("a refund in full reverses, a partial refund does not; a lost dispute reverses", async () => {
    const full = memoryReferralStore({ history: [], referral, paid: 10_000, refunded: 10_000 });
    await rewardsAfterRefund({ store: full.store, alert: () => {} }, "inv-x");
    expect(full.reversed).toEqual(["inv-x"]);
    const part = memoryReferralStore({ history: [], referral, paid: 10_000, refunded: 4_000 });
    await rewardsAfterRefund({ store: part.store, alert: () => {} }, "inv-x");
    expect(part.reversed).toEqual([]);
    const d = memoryReferralStore({ history: [], referral });
    await rewardsAfterDispute({ store: d.store, alert: () => {} }, "inv-y");
    expect(d.reversed).toEqual(["inv-y"]);
  });
});

// ---------------------------------------------------------------------
// The webhook calls the referral hooks (Stripe faked)
// ---------------------------------------------------------------------
describe("webhook hooks", () => {
  const SECRET = "whsec_test_fake";
  let seq = 0;
  function delivery(type: string, object: Record<string, unknown>) {
    const payload = JSON.stringify({ id: `evt_ref_${++seq}`, object: "event", type, data: { object }, api_version: "2026-11-18.endive", created: 1 });
    return { payload, signature: Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET }) };
  }
  function withHooks() {
    const w = fakeDeps();
    const calls = { paid: [] as string[], refunded: [] as string[], lost: [] as string[] };
    w.deps.referrals = {
      invoicePaid: async (id) => { calls.paid.push(id); },
      refunded: async (id) => { calls.refunded.push(id); },
      disputeLost: async (id) => { calls.lost.push(id); },
    };
    const send = (d: ReturnType<typeof delivery>) => processWebhook(d.payload, d.signature, SECRET, w.deps);
    return { w, calls, send };
  }

  it("invoice.paid hands the invoice to the referral program", async () => {
    const { w, calls, send } = withHooks();
    await send(delivery("invoice.paid", w.stripe.invoice("in_dep", {
      status: "paid", customer: "cus_lead", total: 150_000, amount_paid: 150_000, metadata: { org_id: ORG_LEAD, kind: "deposit" },
    })));
    expect(calls.paid).toEqual([w.db.invoices[0].id]);
  });

  it("a succeeded refund and a lost dispute are passed on; a pending refund or open dispute is not", async () => {
    const { w, calls, send } = withHooks();
    w.db.payments.push({
      id: "pay-1", org_id: ORG_LEAD, invoice_id: "inv-1", kind: "payment", status: "succeeded", method: "card",
      amount_cents: 10_000, fee_cents: null, failure_reason: null, note: null, stripe_payment_intent_id: "pi_1",
      stripe_charge_id: "ch_1", stripe_refund_id: null, stripe_dispute_id: null, stripe_event_id: null, recorded_by: null,
    } as (typeof w.db.payments)[number]);
    await send(delivery("refund.created", { id: "re_1", object: "refund", status: "pending", amount: 10_000, payment_intent: "pi_1", charge: "ch_1" }));
    await send(delivery("refund.updated", { id: "re_1", object: "refund", status: "succeeded", amount: 10_000, payment_intent: "pi_1", charge: "ch_1" }));
    await send(delivery("charge.dispute.created", { id: "dp_1", object: "dispute", status: "needs_response", amount: 10_000, payment_intent: "pi_1", charge: "ch_1", reason: "fraudulent" }));
    await send(delivery("charge.dispute.closed", { id: "dp_1", object: "dispute", status: "lost", amount: 10_000, payment_intent: "pi_1", charge: "ch_1", reason: "fraudulent" }));
    expect(calls.refunded).toEqual(["inv-1"]);
    expect(calls.lost).toEqual(["inv-1"]);
  });
});
