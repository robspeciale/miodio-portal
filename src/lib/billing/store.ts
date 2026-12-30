// The billing code's one door to the database.
//
// Every billing step (webhooks, invoices, Checkout, the hold job) reads and
// writes through a BillingStore. The real one (supabaseStore, below) uses
// the server's secret key, because the money tables are "Write: Server"
// (supabase/migrations/20261212100100_billing_tables.sql): browsers can
// only read them. Callers that act for a signed-in person check that
// person's permission FIRST (src/lib/billing/actions.ts, team-actions.ts).
//
// Keeping the database behind this small interface lets the unit tests
// pass a pretend store held in memory (tests/billing-fakes.ts), so the
// money logic is tested without a database or the network.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { creditRemaining } from "./money";

// ---------------------------------------------------------------------
// Row shapes (column names as in the database)
// ---------------------------------------------------------------------
export type BillingAddress = {
  line1: string;
  line2?: string | null;
  city: string;
  state: string;
  postal_code: string;
  country: string;
};

export type OrgRow = {
  id: string;
  name: string;
  status: "lead" | "client" | "past";
  stripe_customer_id: string | null;
  billing_address: BillingAddress | null;
};

export type OfferRow = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  offer_type: "service" | "care_plan" | "expense";
  pricing: "listed" | "quoted";
  list_price_cents: number | null;
  founding_price_cents: number | null;
  deposit_percent: number;
  billing_interval: "month" | null;
  buy_online: boolean;
  stripe_product_id: string | null;
  stripe_price_id: string | null;
  // Care plans only: the price charged when paying by card (card-fee.ts).
  stripe_card_price_id: string | null;
  tax_code: string | null;
  active: boolean;
  sort_order: number;
};

export type BookingRow = {
  id: string;
  org_id: string | null;
  booking_type: "clarity_remote" | "clarity_onsite" | "kickoff" | "plan_review";
  cal_booking_uid: string;
  cal_event_type_id?: string | null; // "portal": booked on our own calendar
  starts_at: string;
  attendee_email: string;
  attendee_name: string;
  host_id: string | null;
  status: "held" | "confirmed" | "released" | "cancelled";
  hold_expires_at: string | null;
  stripe_checkout_session_id: string | null;
  paid_at: string | null;
  approved_at: string | null;
  approved_by?: string | null;
  travel_included: boolean;
};

export type InvoiceStatus = "draft" | "open" | "paid" | "uncollectible" | "void";
export type InvoiceKind = "clarity_session" | "deposit" | "milestone" | "care_plan" | "one_off";

export type InvoiceRow = {
  id?: string;
  org_id: string | null;
  booking_id: string | null;
  quote_id: string | null;
  credit_id: string | null;
  // Null for a portal-only paid record of a proposal payment (no Stripe invoice).
  stripe_invoice_id: string | null;
  stripe_customer_id: string | null;
  number: string | null;
  kind: InvoiceKind;
  status: InvoiceStatus;
  subtotal_cents: number;
  credit_applied_cents: number;
  tax_cents: number;
  total_cents: number;
  amount_paid_cents: number;
  amount_due_cents: number;
  description: string | null;
  due_date: string | null;
  hosted_invoice_url: string | null;
  invoice_pdf_url: string | null;
  finalized_at: string | null;
  paid_at: string | null;
  voided_at: string | null;
  created_by?: string | null;
  payment_processing?: boolean;
};

export type BookingPaidLine = { offer_id: string | null; description: string; amount_cents: number; is_expense: boolean };

export type InvoiceItemRow = {
  invoice_id: string;
  org_id: string | null;
  offer_id: string | null;
  stripe_line_id: string | null; // null on a portal-only record
  description: string | null;
  quantity: number;
  amount_cents: number;
  tax_cents: number;
  credit_applied_cents: number;
  is_expense: boolean;
  position: number;
};

export type PaymentRow = {
  org_id: string | null;
  invoice_id: string | null;
  kind: "payment" | "offline" | "refund" | "dispute";
  status: "processing" | "succeeded" | "failed" | "pending" | "open" | "won" | "lost";
  method: "card" | "us_bank_account" | "offline" | "other";
  amount_cents: number;
  fee_cents: number | null;
  failure_reason: string | null;
  note: string | null;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  stripe_refund_id: string | null;
  stripe_dispute_id: string | null;
  stripe_event_id: string | null;
  recorded_by: string | null;
};

export type SubscriptionRow = {
  org_id: string;
  offer_id: string | null;
  stripe_subscription_id: string;
  stripe_price_id: string | null;
  status: string;
  current_period_end: string | null;
  trial_end: string | null;
  cancel_at_period_end: boolean;
  automatic_tax: boolean;
  // How it is paid and its monthly price before tax, from Stripe (card fee).
  pay_method?: "ach" | "card" | null;
  amount_cents?: number | null;
  payment_failed_at?: string | null;
  retries_exhausted_at?: string | null;
};

export type PaymentMethodRow = {
  org_id: string;
  stripe_payment_method_id: string;
  type: "card" | "us_bank_account";
  brand: string | null;
  last4: string | null;
  exp_month: number | null;
  exp_year: number | null;
};

export type CreditRow = {
  id?: string;
  org_id: string | null;
  booking_id: string | null;
  kind: "clarity_session" | "referral" | "goodwill";
  amount_cents: number;
  ends_at: string | null;
  status?: "open" | "void";
};

export type BillingSettings = {
  salesTaxEnabled: boolean;
  bankTransferFirstFromCents: number;
  invoiceDueDays: number;
  clarityCreditDays: number;
};

export type EventClaim = "process" | "duplicate" | "busy";

// ---------------------------------------------------------------------
// What the billing code needs from the database
// ---------------------------------------------------------------------
export interface BillingStore {
  settings(): Promise<BillingSettings>;

  org(orgId: string): Promise<OrgRow | null>;
  orgByCustomer(customerId: string): Promise<OrgRow | null>;
  setOrgCustomer(orgId: string, customerId: string): Promise<void>;
  setOrgBillingAddress(orgId: string, address: BillingAddress): Promise<void>;
  // A lead company becomes a client when its first deposit is paid (flow 2).
  markOrgClient(orgId: string): Promise<void>;

  offer(offerId: string): Promise<OfferRow | null>;
  offerByKey(key: string): Promise<OfferRow | null>;
  offerByPrice(priceId: string): Promise<OfferRow | null>;
  setOfferStripeIds(
    offerId: string, ids: { stripe_product_id: string; stripe_price_id: string | null; stripe_card_price_id: string | null },
  ): Promise<void>;

  booking(bookingId: string): Promise<BookingRow | null>;
  updateBooking(bookingId: string, patch: Partial<BookingRow>): Promise<void>;
  // Held bookings whose hold ended before `now` (the hold job).
  expiredHolds(now: Date): Promise<BookingRow[]>;

  invoiceByStripeId(stripeInvoiceId: string): Promise<InvoiceRow | null>;
  // The deposit invoice already made for a quote that is still open or paid
  // (not void), so asking twice never bills the client twice.
  // A Stripe deposit invoice only (a portal-only proposal record is not one).
  depositInvoiceForQuote(quoteId: string): Promise<(InvoiceRow & { id: string; stripe_invoice_id: string }) | null>;
  invoice(invoiceId: string): Promise<InvoiceRow | null>;
  // Inserts or updates by stripe_invoice_id. Returns the row's id.
  upsertInvoice(row: InvoiceRow): Promise<string>;
  // The portal's own paid record of a booking paid at Checkout (no Stripe
  // invoice). Returns its id; the same id again on a second call.
  recordBookingPaid(bookingId: string, lines: BookingPaidLine[]): Promise<string>;
  setInvoiceProcessing(invoiceId: string, processing: boolean): Promise<void>;
  // Replaces the stored lines of one invoice with these.
  replaceInvoiceItems(invoiceId: string, items: InvoiceItemRow[]): Promise<void>;
  invoiceItems(invoiceId: string): Promise<InvoiceItemRow[]>;

  // Inserts one payment row. A row with the same stripe_event_id already
  // there is not an error: the answer is false ("nothing new").
  insertPayment(row: PaymentRow): Promise<boolean>;
  hasPayment(paymentIntentId: string, kind: PaymentRow["kind"], status: PaymentRow["status"]): Promise<boolean>;
  paymentByIntent(paymentIntentId: string): Promise<(PaymentRow & { id: string }) | null>;
  payment(paymentId: string): Promise<(PaymentRow & { id: string }) | null>;

  subscriptionByStripeId(id: string): Promise<(SubscriptionRow & { id: string }) | null>;
  upsertSubscription(row: SubscriptionRow): Promise<void>;
  updateSubscription(stripeSubscriptionId: string, patch: Partial<SubscriptionRow>): Promise<void>;
  // Care plans Stripe still bills (trialing, active, past_due, unpaid).
  runningSubscriptions(): Promise<(SubscriptionRow & { id: string })[]>;

  upsertPaymentMethod(row: PaymentMethodRow): Promise<void>;
  deletePaymentMethod(stripePaymentMethodId: string): Promise<void>;

  // Open credits of a company with what is left on each, oldest first.
  openCredits(orgId: string, now: Date): Promise<{ id: string; remaining_cents: number; kind: string }[]>;
  // Inserts a credit. One Strategy Session credit per booking: a second one
  // for the same booking is ignored (answer false).
  insertCredit(row: CreditRow): Promise<boolean>;

  claimEvent(eventId: string, type: string): Promise<EventClaim>;
  finishEvent(eventId: string, errorCode: string | null): Promise<void>;

  // An audit entry for a server event (a refund asked for, the tax switch).
  audit(action: string, orgId: string | null, table: string, target: string | null, summary: string, details?: Record<string, unknown>): Promise<void>;
}

// ---------------------------------------------------------------------
// The real store: Supabase with the server's secret key.
// ---------------------------------------------------------------------
type Result<T> = { data: T | null; error: { message: string; code?: string } | null };

// A database error stops the step with its short code only (never the
// message, which could carry data), so the webhook answers 500 and Stripe
// delivers the event again.
export class StoreError extends Error {
  constructor(public readonly code: string) {
    super(`billing store: ${code}`);
  }
}

function must<T>(r: Result<T>): T | null {
  if (r.error) throw new StoreError(r.error.code ?? "db_error");
  return r.data;
}

const ORG_COLS = "id, name, status, stripe_customer_id, billing_address";
const OFFER_COLS =
  "id, key, name, description, offer_type, pricing, list_price_cents, founding_price_cents, deposit_percent, " +
  "billing_interval, buy_online, stripe_product_id, stripe_price_id, stripe_card_price_id, tax_code, active, sort_order";
const BOOKING_COLS =
  "id, org_id, booking_type, cal_booking_uid, cal_event_type_id, starts_at, attendee_email, attendee_name, host_id, status, " +
  "hold_expires_at, stripe_checkout_session_id, paid_at, approved_at, travel_included";

export function supabaseStore(db: SupabaseClient): BillingStore {
  return {
    async settings() {
      const rows = must(await db.from("settings").select("key, value").in("key", ["sales_tax_enabled", "billing"])) as
        { key: string; value: unknown }[] | null;
      const get = (k: string) => rows?.find((r) => r.key === k)?.value;
      const billing = (get("billing") ?? {}) as Record<string, unknown>;
      const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
      return {
        // Anything but a real true counts as off: the safe side.
        salesTaxEnabled: get("sales_tax_enabled") === true,
        bankTransferFirstFromCents: num(billing.bank_transfer_first_from_cents, 100000),
        invoiceDueDays: num(billing.invoice_due_days, 14),
        clarityCreditDays: num(billing.clarity_credit_days, 30),
      };
    },

    async org(orgId) {
      return must(await db.from("organizations").select(ORG_COLS).eq("id", orgId).maybeSingle()) as OrgRow | null;
    },
    async orgByCustomer(customerId) {
      return must(await db.from("organizations").select(ORG_COLS).eq("stripe_customer_id", customerId).maybeSingle()) as OrgRow | null;
    },
    async setOrgCustomer(orgId, customerId) {
      must(await db.from("organizations").update({ stripe_customer_id: customerId }).eq("id", orgId).is("stripe_customer_id", null));
    },
    async setOrgBillingAddress(orgId, address) {
      must(await db.from("organizations").update({ billing_address: address }).eq("id", orgId));
    },
    async markOrgClient(orgId) {
      must(await db.from("organizations").update({ status: "client" }).eq("id", orgId).eq("status", "lead"));
    },

    async offer(offerId) {
      return must(await db.from("offers").select(OFFER_COLS).eq("id", offerId).maybeSingle()) as OfferRow | null;
    },
    async offerByKey(key) {
      return must(await db.from("offers").select(OFFER_COLS).eq("key", key).maybeSingle()) as OfferRow | null;
    },
    async offerByPrice(priceId) {
      // Either of a care plan's two prices (bank or card) names its offer.
      // The id goes into a filter string, so only a real Stripe price id.
      if (!/^price_[A-Za-z0-9]{1,200}$/.test(priceId)) return null;
      const rows = must(await db.from("offers").select(OFFER_COLS)
        .or(`stripe_price_id.eq.${priceId},stripe_card_price_id.eq.${priceId}`).limit(1)) as OfferRow[] | null;
      return rows?.[0] ?? null;
    },
    async setOfferStripeIds(offerId, ids) {
      must(await db.from("offers").update(ids).eq("id", offerId));
    },

    async booking(bookingId) {
      return must(await db.from("bookings").select(BOOKING_COLS).eq("id", bookingId).maybeSingle()) as BookingRow | null;
    },
    async updateBooking(bookingId, patch) {
      must(await db.from("bookings").update(patch).eq("id", bookingId));
    },
    async expiredHolds(now) {
      return (must(await db.from("bookings").select(BOOKING_COLS).eq("status", "held")
        .lt("hold_expires_at", now.toISOString()).limit(100)) ?? []) as unknown as BookingRow[];
    },

    async invoiceByStripeId(id) {
      return must(await db.from("invoices").select("*").eq("stripe_invoice_id", id).maybeSingle()) as InvoiceRow | null;
    },
    async depositInvoiceForQuote(quoteId) {
      return must(await db.from("invoices").select("*").eq("quote_id", quoteId).eq("kind", "deposit")
        .not("stripe_invoice_id", "is", null).neq("status", "void").order("created_at", { ascending: false }).limit(1).maybeSingle()) as (InvoiceRow & { id: string; stripe_invoice_id: string }) | null;
    },
    async invoice(id) {
      return must(await db.from("invoices").select("*").eq("id", id).maybeSingle()) as InvoiceRow | null;
    },
    async upsertInvoice(row) {
      const data = must(await db.from("invoices").upsert(row, { onConflict: "stripe_invoice_id" }).select("id").single()) as { id: string };
      return data.id;
    },
    async recordBookingPaid(bookingId, lines) {
      const { data, error } = await db.rpc("server_record_booking_paid", { p_booking: bookingId, p_lines: lines });
      if (error) throw new StoreError(error.code ?? "rpc");
      return data as string;
    },
    async setInvoiceProcessing(invoiceId, processing) {
      must(await db.from("invoices").update({ payment_processing: processing }).eq("id", invoiceId));
    },
    async replaceInvoiceItems(invoiceId, items) {
      // Upsert by Stripe's line id; lines that disappeared from the invoice
      // (a draft edited in Stripe) are not deleted, since the server has no
      // delete right on invoice_items: Stripe only removes lines from drafts,
      // and drafts are never paid or rewarded.
      if (items.some((i) => i.invoice_id !== invoiceId)) throw new StoreError("wrong_invoice");
      if (items.length) must(await db.from("invoice_items").upsert(items, { onConflict: "stripe_line_id" }));
    },
    async invoiceItems(invoiceId) {
      return (must(await db.from("invoice_items").select("*").eq("invoice_id", invoiceId).order("position")) ?? []) as InvoiceItemRow[];
    },

    async insertPayment(row) {
      const { error } = await db.from("payments").insert(row);
      if (error?.code === "23505") return false; // this Stripe event was recorded already
      if (error) throw new StoreError(error.code ?? "db_error");
      return true;
    },
    async hasPayment(pi, kind, status) {
      const rows = must(await db.from("payments").select("id").eq("stripe_payment_intent_id", pi).eq("kind", kind).eq("status", status).limit(1)) as unknown[] | null;
      return (rows?.length ?? 0) > 0;
    },
    async paymentByIntent(pi) {
      const rows = must(await db.from("payments").select("*").eq("stripe_payment_intent_id", pi).eq("kind", "payment")
        .order("created_at", { ascending: false }).limit(1)) as (PaymentRow & { id: string })[] | null;
      return rows?.[0] ?? null;
    },
    async payment(id) {
      return must(await db.from("payments").select("*").eq("id", id).maybeSingle()) as (PaymentRow & { id: string }) | null;
    },

    async subscriptionByStripeId(id) {
      return must(await db.from("subscriptions").select("*").eq("stripe_subscription_id", id).maybeSingle()) as (SubscriptionRow & { id: string }) | null;
    },
    async upsertSubscription(row) {
      must(await db.from("subscriptions").upsert(row, { onConflict: "stripe_subscription_id" }));
    },
    async updateSubscription(id, patch) {
      must(await db.from("subscriptions").update(patch).eq("stripe_subscription_id", id));
    },
    async runningSubscriptions() {
      return (must(await db.from("subscriptions").select("*").in("status", ["trialing", "active", "past_due", "unpaid"])) ?? []) as (SubscriptionRow & { id: string })[];
    },

    async upsertPaymentMethod(row) {
      must(await db.from("payment_methods").upsert(row, { onConflict: "stripe_payment_method_id" }));
    },
    async deletePaymentMethod(id) {
      must(await db.from("payment_methods").delete().eq("stripe_payment_method_id", id));
    },

    async openCredits(orgId, now) {
      const credits = (must(await db.from("credits").select("id, kind, amount_cents, status, ends_at, created_at")
        .eq("org_id", orgId).eq("status", "open").order("created_at")) ?? []) as
        { id: string; kind: string; amount_cents: number; status: string; ends_at: string | null }[];
      if (!credits.length) return [];
      const used = (must(await db.from("invoices").select("credit_id, credit_applied_cents")
        .in("credit_id", credits.map((c) => c.id)).neq("status", "void")) ?? []) as { credit_id: string; credit_applied_cents: number }[];
      return credits
        .map((c) => ({
          id: c.id, kind: c.kind,
          remaining_cents: creditRemaining(c, used.filter((u) => u.credit_id === c.id).reduce((s, u) => s + u.credit_applied_cents, 0), now),
        }))
        .filter((c) => c.remaining_cents > 0);
    },
    async insertCredit(row) {
      const { error } = await db.from("credits").insert(row);
      if (error?.code === "23505") return false;
      if (error) throw new StoreError(error.code ?? "db_error");
      return true;
    },

    async claimEvent(eventId, type) {
      const data = must(await db.rpc("billing_claim_stripe_event", { p_id: eventId, p_type: type })) as EventClaim;
      return data;
    },
    async finishEvent(eventId, errorCode) {
      must(await db.rpc("billing_finish_stripe_event", { p_id: eventId, p_error: errorCode }));
    },

    async audit(action, orgId, table, target, summary, details = {}) {
      must(await db.rpc("log_audit_event", {
        p_action: action, p_org: orgId, p_target_table: table, p_target_id: target, p_summary: summary, p_details: details,
      }));
    },
  };
}
