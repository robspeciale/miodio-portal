// The reward math (Build spec flow 8, step 5), with no database and no
// Stripe, so every case can be tested alone (tests/referrals-rules.test.ts).
//
// Given one PAID invoice of a referred client, the client's other paid
// invoices (the history), the referral's locked rule and the rewards the
// referral already earned, computeRewards() answers the new rewards to write:
// one per invoice line that earns.
//
// The rules, in plain words:
//   * Each line takes the rate for its offer, or the "every other purchase"
//     rate when its offer has none.
//   * An expense line (on-site travel) never earns.
//   * A percentage is taken from what was actually paid on the line: its
//     amount after credit, before sales tax (tax is never part of a line's
//     amount here). It is earned on every payment of the purchase (deposit
//     and milestones included).
//   * A flat amount is earned once per purchase, on its first payment.
//   * A "purchase" (an order) is: all invoices of one quote (deposit and
//     milestones), one Strategy Session booking, one care plan, or else one
//     invoice on its own.
//   * first_purchase: only the client's first order earns. When that order
//     is a Strategy Session alone, the next order earns too. A care plan that
//     starts right after (or with) the earning orders earns once, on its first
//     paid month.
//   * months: every payment within N months of the client's first payment
//     earns.
//   * Moving to a larger offer (same product family, e.g. mcc_starter then
//     mcc_full): the flat reward is the difference between the two flat rates.
//   * When a Strategy Session fee was credited to this order, the reward
//     already earned on the session is taken off this order's flat reward,
//     never below zero (so MCC Full after a $1,500 session earns $500 in all,
//     not $650). A percentage needs nothing: it is taken after the credit.
//   * The dollar cap (if any) limits the total a referral earns.

export type Rate = {
  id: string;
  offerId: string | null; // null: every other purchase
  kind: "flat" | "percent";
  flatCents: number | null;
  percentBps: number | null; // 1000 = 10%
};

export type Rule = {
  id: string;
  duration: "first_purchase" | "months";
  months: number | null;
  capCents: number | null;
  rates: Rate[];
};

export type Offer = { id: string; key: string; type: "service" | "care_plan" | "expense" };

export type Line = {
  id: string; // invoice_items.id
  offerId: string | null;
  amountCents: number;
  creditAppliedCents: number;
  isExpense: boolean;
};

export type PaidInvoice = {
  id: string;
  paidAt: string; // ISO time
  kind: "clarity_session" | "deposit" | "milestone" | "care_plan" | "one_off";
  quoteId: string | null;
  bookingId: string | null;
  // A Strategy Session credit was applied to this invoice.
  clarityCreditApplied: boolean;
  lines: Line[];
};

export type PriorEarning = {
  offerId: string | null;
  rateKind: "flat" | "percent";
  amountCents: number;
  clarityOffsetCents: number;
  reversed: boolean;
};

export type NewEarning = {
  invoiceItemId: string;
  offerId: string | null;
  rateId: string;
  rateKind: "flat" | "percent";
  baseCents: number;
  amountCents: number;
  clarityOffsetCents: number;
  upgradeOffsetCents: number;
};

// Strategy Session offers have keys starting with "clarity_".
const isClarity = (offer: Offer | undefined) => !!offer && offer.key.startsWith("clarity_");
// The product family of an offer: its key up to the first "_" ("mcc").
const family = (offer: Offer | undefined) => (offer ? offer.key.split("_")[0] : null);

// Which purchase (order) an invoice belongs to.
export function purchaseKey(inv: PaidInvoice, offers: Map<string, Offer>): string {
  if (inv.quoteId) return `quote:${inv.quoteId}`;
  if (inv.kind === "care_plan") {
    const care = inv.lines.find((l) => l.offerId && offers.get(l.offerId)?.type === "care_plan");
    return `care:${care?.offerId ?? "unknown"}`;
  }
  if (inv.bookingId) return `booking:${inv.bookingId}`;
  return `invoice:${inv.id}`;
}

// Is this order a Strategy Session alone (every non-expense line a session)?
function clarityOnly(inv: PaidInvoice, offers: Map<string, Offer>): boolean {
  const lines = inv.lines.filter((l) => !lineIsExpense(l, offers));
  return lines.length > 0 && lines.every((l) => isClarity(l.offerId ? offers.get(l.offerId) : undefined));
}

const lineIsExpense = (l: Line, offers: Map<string, Offer>) =>
  l.isExpense || (!!l.offerId && offers.get(l.offerId)?.type === "expense");

// Adds whole calendar months to an ISO time (UTC).
export function addMonths(iso: string, months: number): Date {
  const d = new Date(iso);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

export function computeRewards(input: {
  rule: Rule;
  invoiceId: string;
  history: PaidInvoice[]; // every PAID invoice of the client, the current one included
  offers: Map<string, Offer>;
  prior: PriorEarning[]; // this referral's earlier rewards
}): NewEarning[] {
  const { rule, offers } = input;
  // Oldest first (ties broken by id, so the order is always the same).
  const history = [...input.history].sort((a, b) => a.paidAt.localeCompare(b.paidAt) || a.id.localeCompare(b.id));
  const inv = history.find((h) => h.id === input.invoiceId);
  if (!inv) return [];

  const key = purchaseKey(inv, offers);
  // The orders in the order they were first paid.
  const orders: string[] = [];
  for (const h of history) {
    const k = purchaseKey(h, offers);
    if (!orders.includes(k)) orders.push(k);
  }
  const firstInvoiceOf = (k: string) => history.find((h) => purchaseKey(h, offers) === k)!;
  const firstPaymentOfOrder = firstInvoiceOf(key).id === inv.id;
  const isCare = inv.kind === "care_plan";

  // Does this invoice earn at all?
  let earns: boolean;
  if (rule.duration === "months") {
    earns = new Date(inv.paidAt) < addMonths(history[0].paidAt, rule.months ?? 0);
  } else {
    const earning = [orders[0]];
    if (orders[1] && clarityOnly(firstInvoiceOf(orders[0]), offers)) earning.push(orders[1]);
    const before = orders.slice(0, orders.indexOf(key));
    earns = earning.includes(key) || (isCare && before.every((k) => earning.includes(k)));
    // A care plan under "first purchase only" earns once, on its first paid month.
    if (isCare && !firstPaymentOfOrder) earns = false;
  }
  if (!earns) return [];

  const live = input.prior.filter((p) => !p.reversed);
  let earnedSoFar = live.reduce((s, p) => s + p.amountCents, 0);
  // The session reward that may still be counted toward this order.
  let clarityPool = 0;
  if (inv.clarityCreditApplied) {
    const sessionRewards = live.filter((p) => isClarity(p.offerId ? offers.get(p.offerId) : undefined))
      .reduce((s, p) => s + p.amountCents, 0);
    const alreadyCounted = live.reduce((s, p) => s + p.clarityOffsetCents, 0);
    clarityPool = Math.max(0, sessionRewards - alreadyCounted);
  }

  const out: NewEarning[] = [];
  for (const line of inv.lines) {
    if (lineIsExpense(line, offers)) continue;
    const rate = rule.rates.find((r) => r.offerId !== null && r.offerId === line.offerId)
      ?? rule.rates.find((r) => r.offerId === null);
    if (!rate) continue;
    const base = Math.max(0, line.amountCents - line.creditAppliedCents);
    let amount = 0;
    let clarityOffset = 0;
    let upgradeOffset = 0;

    if (rate.kind === "percent") {
      amount = Math.round((base * (rate.percentBps ?? 0)) / 10_000);
    } else {
      // Once per order, on its first payment.
      if (!firstPaymentOfOrder) continue;
      amount = rate.flatCents ?? 0;
      // A move to a larger offer of the same family: only the difference.
      const offer = line.offerId ? offers.get(line.offerId) : undefined;
      const smaller = live
        .filter((p) => p.rateKind === "flat" && p.offerId && p.offerId !== line.offerId
          && family(offers.get(p.offerId)) === family(offer) && !isClarity(offers.get(p.offerId)))
        .reduce((s, p) => s + p.amountCents, 0);
      upgradeOffset = Math.min(amount, smaller);
      amount -= upgradeOffset;
      // The Strategy Session reward counts toward this order.
      clarityOffset = Math.min(amount, clarityPool);
      amount -= clarityOffset;
      clarityPool -= clarityOffset;
    }

    // The dollar cap for this referred client.
    if (rule.capCents !== null) amount = Math.min(amount, Math.max(0, rule.capCents - earnedSoFar));
    if (amount <= 0) continue;
    earnedSoFar += amount;
    out.push({
      invoiceItemId: line.id, offerId: line.offerId, rateId: rate.id, rateKind: rate.kind,
      baseCents: base, amountCents: amount, clarityOffsetCents: clarityOffset, upgradeOffsetCents: upgradeOffset,
    });
  }
  return out;
}

// After a refund: are the invoice's rewards to be reversed? Only when the
// money paid on it was refunded in full (a partial refund is left to the
// team: the audit log and the Affiliates screen show the invoice).
export function fullyRefunded(amountPaidCents: number, refundedCents: number): boolean {
  return amountPaidCents > 0 && refundedCents >= amountPaidCents;
}
