// Invoices: creating them in Stripe Invoicing, and copying (mirroring) them
// into public.invoices and public.invoice_items.
//
// How an invoice is built (Build spec, "Stripe specifics"):
//   * collection "send_invoice": the client pays inside the portal (or on
//     Stripe's hosted page from the email), by card or bank transfer (ACH):
//     payment_method_types card + us_bank_account;
//   * every line carries its offer's Stripe product (so its tax code is
//     used once tax is on) and tax_behavior "exclusive";
//   * an open credit (a Strategy Session credit, later a referral reward
//     taken as credit) comes off first, as a one-time Stripe coupon applied
//     before tax. Only one credit per invoice; expense lines (travel) never
//     take credit (money.ts, allocateCredit);
//   * automatic_tax comes ONLY from tax.ts (off at launch).
// Stripe stays the source of truth: mirrorInvoice() rewrites our copy from
// whatever Stripe says, on every invoice webhook and right after we create
// or change an invoice ourselves.
import "server-only";
import type Stripe from "stripe";
import type { BillingDeps } from "./deps";
import { BillingError } from "./deps";
import { ensureCustomer } from "./customers";
import { productFor } from "./offers";
import { automaticTax, sumTaxes } from "./tax";
import { allocateCredit, type DraftLine } from "./money";
import type { InvoiceItemRow, InvoiceKind, InvoiceRow, InvoiceStatus } from "./store";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CENTS = 99_999_999; // $999,999.99: a typo guard, far above any real invoice

export type NewInvoiceLine = {
  offerId: string | null; // null for a free-form line the team types
  description: string;
  amountCents: number; // the line's total
  quantity?: number;
};

export type NewInvoice = {
  orgId: string;
  kind: InvoiceKind;
  lines: NewInvoiceLine[];
  quoteId?: string | null;
  description?: string | null;
  applyCredit?: boolean; // take an open credit off first (deposits: yes)
  finalize?: boolean; // finalize and email it now (otherwise it stays a draft)
  createdBy?: string | null;
  // Makes a retry of the same request create the invoice only once
  // (Stripe keeps idempotency keys for 24 hours).
  idempotencyKey?: string;
};

// Checks the lines and fills in what each offer says (expense or not).
async function draftLines(deps: BillingDeps, lines: NewInvoiceLine[]) {
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > 50) throw new BillingError("badInput");
  const out: (DraftLine & { productId: string | null })[] = [];
  for (const line of lines) {
    const quantity = line.quantity ?? 1;
    const description = typeof line.description === "string" ? line.description.trim().slice(0, 500) : "";
    if (!Number.isInteger(line.amountCents) || line.amountCents < 0 || line.amountCents > MAX_CENTS
        || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000 || line.amountCents % quantity !== 0
        || !description) {
      throw new BillingError("badInput");
    }
    let productId: string | null = null;
    let isExpense = false;
    if (line.offerId) {
      if (!UUID.test(line.offerId)) throw new BillingError("badInput");
      const offer = await deps.store.offer(line.offerId);
      if (!offer) throw new BillingError("notFound");
      productId = await productFor(deps, offer);
      isExpense = offer.offer_type === "expense";
    }
    out.push({ offerId: line.offerId, description, amountCents: line.amountCents, quantity, isExpense, productId });
  }
  return out;
}

// Creates an invoice in Stripe for one company, copies it into the
// database and returns both ids. The caller has checked the permission
// (invoices.manage for the team; the deposit is created by the server
// after a contract is signed).
export async function createInvoice(deps: BillingDeps, input: NewInvoice): Promise<{ invoiceId: string; stripeInvoiceId: string; totalCents: number }> {
  const { stripe, store } = deps;
  const settings = await store.settings();
  const customer = await ensureCustomer(deps, input.orgId);
  const lines = await draftLines(deps, input.lines);

  // The credit, if any: the oldest open one with money left.
  let credit: { id: string; cents: number; perLine: number[] } | null = null;
  if (input.applyCredit) {
    const [first] = await store.openCredits(input.orgId, deps.now());
    if (first) {
      const { perLine, total } = allocateCredit(lines, first.remaining_cents);
      if (total > 0) credit = { id: first.id, cents: total, perLine };
    }
  }

  const metadata: Record<string, string> = { org_id: input.orgId, kind: input.kind };
  if (input.quoteId) metadata.quote_id = input.quoteId;
  if (credit) metadata.credit_id = credit.id;

  // 1. A one-time coupon for the credit. Restricted to the lines' products
  //    when every line that takes credit has one, so it never lowers travel.
  let coupon: Stripe.Coupon | null = null;
  if (credit) {
    const products = [...new Set(lines.filter((l, i) => credit!.perLine[i] > 0).map((l) => l.productId))];
    coupon = await stripe.coupons.create(
      {
        amount_off: credit.cents,
        currency: "usd",
        duration: "once",
        max_redemptions: 1,
        name: "Credit",
        metadata: { credit_id: credit.id, org_id: input.orgId },
        ...(products.every(Boolean) ? { applies_to: { products: products as string[] } } : {}),
      },
      input.idempotencyKey ? { idempotencyKey: `${input.idempotencyKey}-coupon` } : undefined,
    );
  }

  // 2. The invoice itself, still a draft.
  const draft = await stripe.invoices.create(
    {
      customer,
      collection_method: "send_invoice",
      days_until_due: settings.invoiceDueDays,
      auto_advance: false,
      currency: "usd",
      pending_invoice_items_behavior: "exclude",
      payment_settings: { payment_method_types: ["card", "us_bank_account"] },
      ...(input.description ? { description: input.description.slice(0, 500) } : {}),
      ...(coupon ? { discounts: [{ coupon: coupon.id }] } : {}),
      metadata,
      ...automaticTax(settings.salesTaxEnabled),
    },
    input.idempotencyKey ? { idempotencyKey: `${input.idempotencyKey}-invoice` } : undefined,
  );

  // 3. Its lines. The line's offer and the credit on it travel in the
  //    line's metadata, so the mirror below can read them back.
  for (const [i, line] of lines.entries()) {
    const lineMeta: Record<string, string> = {
      offer_id: line.offerId ?? "",
      is_expense: line.isExpense ? "true" : "false",
      credit_applied_cents: String(credit?.perLine[i] ?? 0),
    };
    await stripe.invoiceItems.create(
      line.productId
        ? {
            customer, invoice: draft.id, description: line.description, quantity: line.quantity, metadata: lineMeta,
            price_data: { currency: "usd", product: line.productId, unit_amount: line.amountCents / line.quantity, tax_behavior: "exclusive" },
          }
        : {
            customer, invoice: draft.id, description: line.description, currency: "usd", amount: line.amountCents,
            tax_behavior: "exclusive", metadata: lineMeta,
          },
      input.idempotencyKey ? { idempotencyKey: `${input.idempotencyKey}-line-${i}` } : undefined,
    );
  }

  // 4. Finalize and email it, or keep the draft for the team to send.
  const final = input.finalize ? await sendInvoice(deps, draft.id) : await stripe.invoices.retrieve(draft.id);
  const invoiceId = await mirrorInvoice(deps, final, { createdBy: input.createdBy ?? null });
  if (!invoiceId) throw new BillingError("generic");
  return { invoiceId, stripeInvoiceId: final.id, totalCents: final.total };
}

// Finalizes a draft (it gets its number and its payment page) and asks
// Stripe to email it. Returns the finalized invoice.
export async function sendInvoice(deps: BillingDeps, stripeInvoiceId: string): Promise<Stripe.Invoice> {
  const current = await deps.stripe.invoices.retrieve(stripeInvoiceId);
  if (current.status === "draft") await deps.stripe.invoices.finalizeInvoice(stripeInvoiceId, { auto_advance: false });
  return deps.stripe.invoices.sendInvoice(stripeInvoiceId);
}

// ---------------------------------------------------------------------
// Mirroring: Stripe's invoice -> our rows
// ---------------------------------------------------------------------
const iso = (unix: number | null | undefined) => (unix ? new Date(unix * 1000).toISOString() : null);
const day = (unix: number | null | undefined) => (unix ? new Date(unix * 1000).toISOString().slice(0, 10) : null);
const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : v?.id ?? null);
const uuidOrNull = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : null);

const KINDS: InvoiceKind[] = ["clarity_session", "deposit", "milestone", "care_plan", "one_off"];
const STATUSES: InvoiceStatus[] = ["draft", "open", "paid", "uncollectible", "void"];

// Copies one Stripe invoice (and its lines) into the database. Returns our
// invoice id, or null when the invoice belongs to no company we know (an
// invoice made by hand in Stripe for someone outside the portal).
export async function mirrorInvoice(
  deps: BillingDeps,
  inv: Stripe.Invoice,
  extra: { createdBy?: string | null; bookingId?: string | null } = {},
): Promise<string | null> {
  const { store } = deps;
  const meta = inv.metadata ?? {};
  const customerId = idOf(inv.customer);
  const existing = await store.invoiceByStripeId(inv.id);

  // Whose invoice: the metadata we set, else what we stored before, else
  // the company whose Stripe customer it is.
  let orgId = uuidOrNull(meta.org_id) ?? existing?.org_id ?? null;
  if (!orgId && customerId) orgId = (await store.orgByCustomer(customerId))?.id ?? null;
  const bookingId = extra.bookingId ?? uuidOrNull(meta.booking_id) ?? existing?.booking_id ?? null;
  if (!orgId && !bookingId) return null;

  const subscription = inv.parent?.subscription_details?.subscription ?? null;
  const kind: InvoiceKind = KINDS.includes(meta.kind as InvoiceKind) ? (meta.kind as InvoiceKind) : subscription ? "care_plan" : existing?.kind ?? "one_off";
  const creditId = uuidOrNull(meta.credit_id);
  const discounts = (inv.total_discount_amounts ?? []).reduce((s, d) => s + d.amount, 0);
  const status = (STATUSES.includes(inv.status as InvoiceStatus) ? inv.status : "draft") as InvoiceStatus;

  const row: InvoiceRow = {
    org_id: orgId,
    booking_id: bookingId,
    quote_id: uuidOrNull(meta.quote_id) ?? existing?.quote_id ?? null,
    credit_id: creditId,
    stripe_invoice_id: inv.id,
    stripe_customer_id: customerId,
    number: inv.number,
    kind,
    status,
    subtotal_cents: Math.max(0, inv.subtotal),
    credit_applied_cents: creditId ? discounts : 0,
    tax_cents: sumTaxes(inv.total_taxes),
    total_cents: Math.max(0, inv.total),
    amount_paid_cents: inv.amount_paid,
    amount_due_cents: inv.amount_remaining,
    description: inv.description,
    due_date: day(inv.due_date),
    hosted_invoice_url: inv.hosted_invoice_url ?? null,
    invoice_pdf_url: inv.invoice_pdf ?? null,
    finalized_at: iso(inv.status_transitions?.finalized_at),
    paid_at: iso(inv.status_transitions?.paid_at),
    voided_at: iso(inv.status_transitions?.voided_at),
  };
  if (extra.createdBy) row.created_by = extra.createdBy;
  // A paid or voided invoice has nothing on its way any more.
  if (status === "paid" || status === "void") row.payment_processing = false;
  const invoiceId = await store.upsertInvoice(row);

  // The lines (the event carries the first ones; fetch all when there are more).
  const lines = inv.lines?.has_more
    ? (await deps.stripe.invoices.listLineItems(inv.id, { limit: 100 })).data
    : inv.lines?.data ?? [];
  const items: InvoiceItemRow[] = [];
  for (const [position, line] of lines.entries()) {
    const lm = line.metadata ?? {};
    let offerId = uuidOrNull(lm.offer_id);
    let isExpense = lm.is_expense === "true";
    // A care plan line has no metadata of ours: find its offer by price.
    const price = idOf(line.pricing?.price_details?.price ?? null);
    if (!offerId && price) {
      const offer = await store.offerByPrice(price);
      offerId = offer?.id ?? null;
      isExpense = offer?.offer_type === "expense";
    }
    const amount = Math.max(0, line.amount);
    const lineCredit = creditId ? (line.discount_amounts ?? []).reduce((s, d) => s + d.amount, 0) : 0;
    items.push({
      invoice_id: invoiceId,
      org_id: orgId,
      offer_id: offerId,
      stripe_line_id: line.id,
      description: line.description ? line.description.slice(0, 500) : null,
      quantity: Math.max(1, line.quantity ?? 1),
      amount_cents: amount,
      tax_cents: sumTaxes(line.taxes),
      credit_applied_cents: Math.min(amount, Math.max(0, lineCredit)),
      is_expense: isExpense,
      position,
    });
  }
  await store.replaceInvoiceItems(invoiceId, items);
  return invoiceId;
}

// ---------------------------------------------------------------------
// Team actions on one invoice (the caller checked invoices.manage)
// ---------------------------------------------------------------------

// Voids an open or draft invoice. A draft is deleted in Stripe instead of
// voided (Stripe only voids finalized invoices); our row then shows "void".
export async function voidInvoice(deps: BillingDeps, invoiceId: string): Promise<void> {
  const row = await deps.store.invoice(invoiceId);
  if (!row) throw new BillingError("notFound");
  // A portal-only record (a paid proposal payment) has no Stripe invoice and is never voided here.
  if ((row.status !== "open" && row.status !== "draft") || !row.stripe_invoice_id) throw new BillingError("notPayable");
  if (row.status === "draft") {
    await deps.stripe.invoices.del(row.stripe_invoice_id);
    await deps.store.upsertInvoice({ ...row, status: "void", voided_at: deps.now().toISOString() });
    return;
  }
  await mirrorInvoice(deps, await deps.stripe.invoices.voidInvoice(row.stripe_invoice_id));
}

// Records a payment made outside Stripe (a check, a wire): Stripe marks
// the invoice paid "out of band", and a payments row says who recorded it.
export async function recordOfflinePayment(deps: BillingDeps, invoiceId: string, note: string, recordedBy: string): Promise<void> {
  const row = await deps.store.invoice(invoiceId);
  if (!row) throw new BillingError("notFound");
  if (row.status !== "open" || !row.stripe_invoice_id) throw new BillingError("notPayable");
  const paid = await deps.stripe.invoices.pay(row.stripe_invoice_id, { paid_out_of_band: true });
  await mirrorInvoice(deps, paid);
  await deps.store.insertPayment({
    org_id: row.org_id, invoice_id: invoiceId, kind: "offline", status: "succeeded", method: "offline",
    amount_cents: row.amount_due_cents, fee_cents: null, failure_reason: null, note: note.slice(0, 500) || null,
    stripe_payment_intent_id: null, stripe_charge_id: null, stripe_refund_id: null, stripe_dispute_id: null,
    stripe_event_id: null, recorded_by: recordedBy,
  });
}

// What the client's browser needs to pay an open invoice in the portal
// with Stripe's Payment Element: the client secret of the invoice's
// payment, and the order to show card and bank transfer in.
export async function preparePayment(deps: BillingDeps, invoiceId: string): Promise<{ clientSecret: string; amountDueCents: number; bankFirst: boolean }> {
  const row = await deps.store.invoice(invoiceId);
  if (!row) throw new BillingError("notFound");
  if (row.status !== "open" || row.amount_due_cents <= 0 || row.payment_processing || !row.stripe_invoice_id) {
    throw new BillingError("notPayable");
  }
  const inv = await deps.stripe.invoices.retrieve(row.stripe_invoice_id, { expand: ["confirmation_secret"] });
  const secret = inv.confirmation_secret?.client_secret;
  if (inv.status !== "open" || !secret) throw new BillingError("notPayable");
  const { bankTransferFirstFromCents } = await deps.store.settings();
  return { clientSecret: secret, amountDueCents: inv.amount_remaining, bankFirst: inv.amount_remaining >= bankTransferFirstFromCents };
}
