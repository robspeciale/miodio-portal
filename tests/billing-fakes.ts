// Pretend outside world for the billing unit tests. No network, no database.
//
//   fakeStripe()  a REAL Stripe client (the npm package) whose HTTP layer is
//                 replaced by a function: every request is recorded (method,
//                 path, decoded form body) and answered from a small router
//                 that keeps invoices, sessions and plans in memory. Nothing
//                 ever reaches api.stripe.com.
//   memoryStore() a BillingStore held in plain arrays.
//   fakeDeps()    both, plus a Cal.com stand-in, and recorded alerts and emails.
import Stripe from "stripe";
import type { BillingDeps } from "../src/lib/billing/deps";
import type {
  BillingSettings, BillingStore, BookingRow, CreditRow, InvoiceItemRow, InvoiceRow, OfferRow, OrgRow,
  PaymentMethodRow, PaymentRow, SubscriptionRow,
} from "../src/lib/billing/store";
import type { CalcomResult } from "../src/lib/billing/calcom-api";

export const ORG_A = "a0000000-0000-4000-8000-00000000000a";
export const ORG_LEAD = "c0000000-0000-4000-8000-00000000000c";
export const OFFER_MCC = "0f000000-0000-4000-8000-000000000001";
export const OFFER_TRAVEL = "0f000000-0000-4000-8000-000000000002";
export const OFFER_REMOTE = "0f000000-0000-4000-8000-000000000003";
export const OFFER_ONSITE = "0f000000-0000-4000-8000-000000000004";
export const OFFER_CARE = "0f000000-0000-4000-8000-000000000005";
export const BOOKING_ID = "b0000000-0000-4000-8000-000000000001";

export type StripeRequest = { method: string; path: string; body: Record<string, string>; raw: string };

// ---------------------------------------------------------------------
// Stripe with a fake network
// ---------------------------------------------------------------------
export function fakeStripe() {
  const requests: StripeRequest[] = [];
  const invoices = new Map<string, Record<string, unknown>>();
  const sessions = new Map<string, Record<string, unknown>>();
  const subscriptions = new Map<string, Record<string, unknown>>();
  const prices = new Map<string, Record<string, unknown>>();
  let n = 0;
  const next = (prefix: string) => `${prefix}_${++n}`;
  // Values a test sets to steer the answers.
  const state = {
    taxStatus: "pending", defaultPaymentMethod: null as string | null,
    // What a Checkout Session's line items list returns (when the session itself has none).
    lineItems: [] as unknown[],
    // Payments the fake knows: id -> its status and how it was paid (a card unless said).
    paymentIntents: new Map<string, { status: string; type: "card" | "us_bank_account" }>(),
    // Saved payment methods the fake knows: id -> its type and customer.
    paymentMethods: new Map<string, { type: "card" | "us_bank_account"; customer: string }>(),
  };

  const invoice = (id: string, extra: Record<string, unknown> = {}) => ({
    id, object: "invoice", status: "draft", customer: "cus_1", metadata: {}, number: null,
    subtotal: 0, total: 0, amount_paid: 0, amount_remaining: 0, total_taxes: [], total_discount_amounts: [],
    description: null, due_date: null, hosted_invoice_url: null, invoice_pdf: null,
    status_transitions: {}, lines: { object: "list", data: [], has_more: false }, parent: null, ...extra,
  });

  // Adds one line to an invoice held in memory and updates its totals.
  function addLine(invoiceId: string, body: Record<string, string>, invoiceItem?: string) {
    const inv = invoices.get(invoiceId)!;
    const qty = Number(body.quantity ?? 1);
    const amount = body.amount ? Number(body.amount) : Number(body["price_data[unit_amount]"]) * qty;
    const meta = Object.fromEntries(Object.entries(body).filter(([k]) => k.startsWith("metadata[")).map(([k, v]) => [k.slice(9, -1), v]));
    const lines = inv.lines as { data: unknown[] };
    lines.data.push({ id: next("il"), amount, quantity: qty, description: body.description, metadata: meta, taxes: [], discount_amounts: [],
      parent: invoiceItem ? { type: "invoice_item_details", invoice_item_details: { invoice_item: invoiceItem } } : null });
    inv.subtotal = (inv.subtotal as number) + amount;
    inv.total = inv.subtotal;
    inv.amount_remaining = inv.total;
  }

  function route(method: string, path: string, body: Record<string, string>, u_customer: string | null = null): [number, unknown] {
    const meta = Object.fromEntries(Object.entries(body).filter(([k]) => /^metadata\[[^\]]+\]$/.test(k)).map(([k, v]) => [k.slice(9, -1), v]));
    let m: RegExpMatchArray | null;
    if (method === "POST" && path === "/v1/customers") return [200, { id: next("cus"), object: "customer" }];
    if ((m = path.match(/^\/v1\/customers\/([^/]+)$/))) {
      if (method === "POST" && body["invoice_settings[default_payment_method]"]) state.defaultPaymentMethod = body["invoice_settings[default_payment_method]"];
      return [200, { id: m[1], object: "customer", invoice_settings: { default_payment_method: state.defaultPaymentMethod } }];
    }
    if (method === "POST" && path === "/v1/products") return [200, { id: next("prod"), object: "product" }];
    if ((m = path.match(/^\/v1\/products\/([^/]+)$/))) return [200, { id: m[1], object: "product" }];
    if (method === "POST" && path === "/v1/prices") {
      const p = { id: next("price"), object: "price", active: true, product: body.product, currency: body.currency,
        unit_amount: Number(body.unit_amount), recurring: body["recurring[interval]"] ? { interval: body["recurring[interval]"] } : null,
        metadata: meta };
      prices.set(p.id, p);
      return [200, p];
    }
    if ((m = path.match(/^\/v1\/prices\/([^/]+)$/))) {
      const p = prices.get(m[1]);
      if (!p) return [404, { error: { type: "invalid_request_error", code: "resource_missing" } }];
      if (method === "POST" && body.active === "false") p.active = false;
      return [200, p];
    }
    if (method === "POST" && path === "/v1/coupons") return [200, { id: next("co"), object: "coupon" }];
    if (method === "POST" && path === "/v1/invoices") {
      const inv = invoice(next("in"), { customer: body.customer, metadata: meta, description: body.description ?? null });
      invoices.set(inv.id, inv);
      return [200, inv];
    }
    if (method === "GET" && path === "/v1/invoices") {
      const list = [...invoices.values()].filter((i) => (!body.status || i.status === body.status)
        && (!body.subscription || (i.parent as { subscription_details?: { subscription?: string } } | null)?.subscription_details?.subscription === body.subscription));
      return [200, { object: "list", has_more: false, data: list }];
    }
    if ((m = path.match(/^\/v1\/invoiceitems\/([^/]+)$/)) && method === "DELETE") {
      // Takes the line made from this invoice item off its invoice.
      for (const inv of invoices.values()) {
        const lines = inv.lines as { data: { parent?: { invoice_item_details?: { invoice_item?: string } }; amount: number }[] };
        const i = lines.data.findIndex((l) => l.parent?.invoice_item_details?.invoice_item === m![1]);
        if (i >= 0) { inv.total = (inv.total as number) - lines.data[i].amount; lines.data.splice(i, 1); }
      }
      return [200, { id: m[1], deleted: true }];
    }
    if (method === "POST" && path === "/v1/invoiceitems") {
      const ii = next("ii");
      if (invoices.has(body.invoice)) addLine(body.invoice, body, ii);
      return [200, { id: ii, object: "invoiceitem" }];
    }
    if ((m = path.match(/^\/v1\/invoices\/([^/]+)\/(finalize|send|void|pay)$/))) {
      const inv = invoices.get(m[1])!;
      if (m[2] === "finalize") Object.assign(inv, { status: "open", number: "MD-0001" });
      if (m[2] === "void") Object.assign(inv, { status: "void", amount_remaining: 0 });
      if (m[2] === "pay") Object.assign(inv, { status: "paid", amount_paid: inv.total, amount_remaining: 0 });
      return [200, inv];
    }
    if ((m = path.match(/^\/v1\/invoices\/([^/]+)$/))) {
      const inv = invoices.get(m[1]);
      if (!inv) return [404, { error: { type: "invalid_request_error", code: "resource_missing" } }];
      if (method === "DELETE") { invoices.delete(m[1]); return [200, { id: m[1], deleted: true }]; }
      return [200, { ...inv, confirmation_secret: { client_secret: `${m[1]}_secret_x`, type: "payment_intent" } }];
    }
    if (method === "POST" && path === "/v1/checkout/sessions") {
      const s = { id: next("cs"), object: "checkout.session", status: "open", url: "https://checkout.stripe.test/pay", metadata: meta };
      sessions.set(s.id, s);
      return [200, s];
    }
    if ((m = path.match(/^\/v1\/checkout\/sessions\/([^/]+)\/line_items$/))) {
      const s = sessions.get(m[1]) as { line_items?: unknown[] } | undefined;
      return [200, { object: "list", data: s?.line_items ?? state.lineItems, has_more: false, url: path }];
    }
    if ((m = path.match(/^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/))) {
      const s = sessions.get(m[1]);
      if (!s) return [404, { error: { type: "invalid_request_error", code: "resource_missing" } }];
      if (m[2]) s.status = "expired";
      return [200, s];
    }
    if (method === "POST" && path === "/v1/subscriptions") {
      const s = { id: next("sub"), object: "subscription", status: "incomplete", customer: body.customer, metadata: meta,
        cancel_at_period_end: false, trial_end: null, automatic_tax: { enabled: body["automatic_tax[enabled]"] === "true" },
        items: { data: [{ id: next("si"), price: { id: body["items[0][price]"] }, current_period_end: 1800000000 }] } };
      subscriptions.set(s.id, s);
      return [200, s];
    }
    if ((m = path.match(/^\/v1\/subscriptions\/([^/]+)$/))) {
      const s = subscriptions.get(m[1]) ?? { id: m[1], object: "subscription", status: "active", customer: "cus_1", metadata: {},
        cancel_at_period_end: false, trial_end: null, automatic_tax: { enabled: false }, items: { data: [{ id: "si_x", price: { id: "price_x" } }] } };
      if (method === "POST" && body["automatic_tax[enabled]"]) s.automatic_tax = { enabled: body["automatic_tax[enabled]"] === "true" };
      if (method === "POST" && body["items[0][price]"]) {
        const items = s.items as { data: { price: { id: string } }[] };
        items.data[0].price = { id: body["items[0][price]"] };
      }
      if (method === "POST" && body["items[0][price_data][unit_amount]"]) {
        // An inline price: Stripe makes a price just for this plan.
        const p = { id: next("price"), object: "price", active: false, product: body["items[0][price_data][product]"], currency: "usd",
          unit_amount: Number(body["items[0][price_data][unit_amount]"]), recurring: { interval: "month" }, metadata: {} };
        prices.set(p.id, p);
        (s.items as { data: { price: { id: string } }[] }).data[0].price = { id: p.id };
      }
      if (method === "POST" && body.default_payment_method) s.default_payment_method = body.default_payment_method;
      if (method === "POST" && Object.keys(meta).length) s.metadata = meta;
      if (method === "POST" && body["payment_settings[payment_method_types][0]"]) {
        s.payment_settings = { payment_method_types: Object.entries(body).filter(([k]) => k.startsWith("payment_settings[payment_method_types]")).map(([, v]) => v) };
      }
      subscriptions.set(m[1], s);
      return [200, s];
    }
    if ((m = path.match(/^\/v1\/payment_methods\/([^/]+)$/))) {
      const pm = state.paymentMethods.get(m[1]);
      if (!pm) return [404, { error: { type: "invalid_request_error", code: "resource_missing" } }];
      return [200, { id: m[1], object: "payment_method", type: pm.type, customer: pm.customer }];
    }
    if (method === "GET" && path === "/v1/subscriptions") {
      return [200, { object: "list", has_more: false, data: [...subscriptions.values()].filter((x) => !u_customer || x.customer === u_customer) }];
    }
    if ((m = path.match(/^\/v1\/payment_intents\/([^/]+)$/))) {
      const pi = state.paymentIntents.get(m[1]) ?? { status: "succeeded", type: "card" };
      return [200, { id: m[1], object: "payment_intent", status: pi.status, latest_charge: { id: `ch_${m[1]}`, payment_method_details: { type: pi.type } } }];
    }
    if (method === "POST" && path === "/v1/setup_intents") return [200, { id: next("seti"), client_secret: "seti_secret_x" }];
    if (path === "/v1/tax/settings") return [200, { object: "tax.settings", status: state.taxStatus }];
    return [404, { error: { type: "invalid_request_error", message: `fake Stripe: no route for ${method} ${path}` } }];
  }

  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const method = (init?.method ?? "GET").toUpperCase();
    const raw = typeof init?.body === "string" ? init.body : method === "GET" ? u.search.slice(1) : "";
    const body = Object.fromEntries(new URLSearchParams(raw));
    requests.push({ method, path: u.pathname, body, raw: decodeURIComponent(raw) });
    const [status, json] = route(method, u.pathname, body, u.searchParams.get("customer"));
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json", "request-id": "req_fake" } });
  }) as typeof fetch;

  const stripe = new Stripe("sk_test_fake_never_used", {
    httpClient: Stripe.createFetchHttpClient(fetchFn),
    maxNetworkRetries: 0,
  });
  return { stripe, requests, invoices, sessions, subscriptions, prices, state, invoice };
}

// ---------------------------------------------------------------------
// A BillingStore held in memory
// ---------------------------------------------------------------------
// Reads hand out copies, as a real database does: changing a row read
// earlier never changes the stored one.
const copy = <T>(v: T): T => (v === null ? v : structuredClone(v));

export function memoryStore(seed: { settings?: Partial<BillingSettings> } = {}) {
  let id = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++id).padStart(12, "0")}`;
  const db = {
    settings: { salesTaxEnabled: false, bankTransferFirstFromCents: 100_000, invoiceDueDays: 14, clarityCreditDays: 30, ...seed.settings },
    orgs: [] as OrgRow[],
    offers: [] as OfferRow[],
    bookings: [] as BookingRow[],
    invoices: [] as (InvoiceRow & { id: string })[],
    items: [] as InvoiceItemRow[],
    payments: [] as (PaymentRow & { id: string })[],
    subscriptions: [] as (SubscriptionRow & { id: string })[],
    methods: [] as PaymentMethodRow[],
    credits: [] as (CreditRow & { id: string })[],
    events: new Map<string, { processed: boolean; error: string | null }>(),
    audits: [] as string[],
  };
  const store: BillingStore = {
    async settings() { return db.settings; },
    async org(orgId) { return copy(db.orgs.find((o) => o.id === orgId) ?? null); },
    async orgByCustomer(c) { return copy(db.orgs.find((o) => o.stripe_customer_id === c) ?? null); },
    async setOrgCustomer(orgId, c) { const o = db.orgs.find((x) => x.id === orgId); if (o && !o.stripe_customer_id) o.stripe_customer_id = c; },
    async setOrgBillingAddress(orgId, a) { const o = db.orgs.find((x) => x.id === orgId); if (o) o.billing_address = a; },
    async markOrgClient(orgId) { const o = db.orgs.find((x) => x.id === orgId); if (o?.status === "lead") o.status = "client"; },
    async offer(offerId) { return copy(db.offers.find((o) => o.id === offerId) ?? null); },
    async offerByKey(key) { return copy(db.offers.find((o) => o.key === key) ?? null); },
    async offerByPrice(p) { return copy(db.offers.find((o) => o.stripe_price_id === p || o.stripe_card_price_id === p) ?? null); },
    async setOfferStripeIds(offerId, ids) { Object.assign(db.offers.find((o) => o.id === offerId)!, ids); },
    async booking(b) { return copy(db.bookings.find((x) => x.id === b) ?? null); },
    async updateBooking(b, patch) { Object.assign(db.bookings.find((x) => x.id === b)!, patch); },
    async expiredHolds(now) {
      return db.bookings.filter((b) => b.status === "held" && b.hold_expires_at && new Date(b.hold_expires_at) <= now);
    },
    async depositInvoiceForQuote(q) {
      return copy((db.invoices.find((i) => i.quote_id === q && i.kind === "deposit" && i.status !== "void") ?? null) as never);
    },
    async invoiceByStripeId(s) { return copy(db.invoices.find((i) => i.stripe_invoice_id === s) ?? null); },
    async invoice(i) { return copy(db.invoices.find((x) => x.id === i) ?? null); },
    async upsertInvoice(row) {
      const existing = db.invoices.find((i) => i.stripe_invoice_id === row.stripe_invoice_id);
      if (existing) { Object.assign(existing, row, { id: existing.id }); return existing.id; }
      const created = { ...row, id: row.id ?? uuid() };
      db.invoices.push(created);
      return created.id;
    },
    async recordBookingPaid(bookingId, lines) {
      const found = db.invoices.find((i) => i.booking_id === bookingId && !i.stripe_invoice_id);
      if (found) return found.id!;
      const total = lines.reduce((s, l) => s + l.amount_cents, 0);
      const id = uuid();
      db.invoices.push({
        id, org_id: db.bookings.find((b) => b.id === bookingId)?.org_id ?? null, booking_id: bookingId, quote_id: null, credit_id: null,
        stripe_invoice_id: null, stripe_customer_id: null, number: null, kind: "clarity_session", status: "paid",
        subtotal_cents: total, credit_applied_cents: 0, tax_cents: 0, total_cents: total, amount_paid_cents: total, amount_due_cents: 0,
        description: lines[0]?.description ?? null, due_date: null, hosted_invoice_url: null, invoice_pdf_url: null,
        finalized_at: null, paid_at: new Date().toISOString(), voided_at: null,
      });
      lines.forEach((l, position) => db.items.push({
        invoice_id: id, org_id: null, offer_id: l.offer_id, stripe_line_id: null, description: l.description, quantity: 1,
        amount_cents: l.amount_cents, tax_cents: 0, credit_applied_cents: 0, is_expense: l.is_expense, position,
      }));
      return id;
    },
    async setInvoiceProcessing(i, p) { const x = db.invoices.find((r) => r.id === i); if (x) x.payment_processing = p; },
    async replaceInvoiceItems(invoiceId, items) {
      db.items = db.items.filter((i) => i.invoice_id !== invoiceId).concat(items);
    },
    async invoiceItems(invoiceId) { return db.items.filter((i) => i.invoice_id === invoiceId); },
    async insertPayment(row) {
      if (row.stripe_event_id && db.payments.some((p) => p.stripe_event_id === row.stripe_event_id)) return false;
      db.payments.push({ ...row, id: uuid() });
      return true;
    },
    async hasPayment(pi, kind, status) { return db.payments.some((p) => p.stripe_payment_intent_id === pi && p.kind === kind && p.status === status); },
    async paymentByIntent(pi) { return copy(db.payments.find((p) => p.stripe_payment_intent_id === pi && p.kind === "payment") ?? null); },
    async payment(i) { return copy(db.payments.find((p) => p.id === i) ?? null); },
    async subscriptionByStripeId(s) { return copy(db.subscriptions.find((x) => x.stripe_subscription_id === s) ?? null); },
    async upsertSubscription(row) {
      const existing = db.subscriptions.find((x) => x.stripe_subscription_id === row.stripe_subscription_id);
      if (existing) Object.assign(existing, row); else db.subscriptions.push({ ...row, id: uuid() });
    },
    async updateSubscription(s, patch) { const x = db.subscriptions.find((r) => r.stripe_subscription_id === s); if (x) Object.assign(x, patch); },
    async runningSubscriptions() { return db.subscriptions.filter((s) => ["trialing", "active", "past_due", "unpaid"].includes(s.status)); },
    async upsertPaymentMethod(row) {
      db.methods = db.methods.filter((m) => m.stripe_payment_method_id !== row.stripe_payment_method_id).concat(row);
    },
    async deletePaymentMethod(pm) { db.methods = db.methods.filter((m) => m.stripe_payment_method_id !== pm); },
    async openCredits(orgId, now) {
      return db.credits
        .filter((c) => c.org_id === orgId && (c.status ?? "open") === "open" && (!c.ends_at || new Date(c.ends_at) > now))
        .map((c) => {
          const used = db.invoices.filter((i) => i.credit_id === c.id && i.status !== "void").reduce((s, i) => s + i.credit_applied_cents, 0);
          return { id: c.id, kind: c.kind, remaining_cents: c.amount_cents - used };
        })
        .filter((c) => c.remaining_cents > 0);
    },
    async insertCredit(row) {
      if (row.kind === "clarity_session" && db.credits.some((c) => c.kind === "clarity_session" && c.booking_id === row.booking_id)) return false;
      db.credits.push({ ...row, id: row.id ?? uuid() });
      return true;
    },
    async claimEvent(eventId) {
      const e = db.events.get(eventId);
      if (!e) { db.events.set(eventId, { processed: false, error: null }); return "process"; }
      if (e.processed) return "duplicate";
      return e.error ? "process" : "busy";
    },
    async finishEvent(eventId, error) { db.events.set(eventId, { processed: error === null, error }); },
    async audit(action) { db.audits.push(action); },
  };
  return { store, db };
}

// ---------------------------------------------------------------------
// Sample catalog rows
// ---------------------------------------------------------------------
export function offer(over: Partial<OfferRow> & Pick<OfferRow, "id" | "key">): OfferRow {
  return {
    name: over.key, description: null, offer_type: "service", pricing: "listed", list_price_cents: 100_000,
    founding_price_cents: null, deposit_percent: 50, billing_interval: null, buy_online: false,
    stripe_product_id: null, stripe_price_id: null, stripe_card_price_id: null, tax_code: null, active: true, sort_order: 0, ...over,
  };
}

export const ADDRESS = { line1: "1 Main St", city: "Austin", state: "TX", postal_code: "78701", country: "US" };

// The usual sample world: client A with an address, a lead company, the
// catalog, and one held remote Strategy Session.
export function fakeDeps(opts: { taxOn?: boolean; calcom?: (uid: string) => CalcomResult } = {}) {
  const s = fakeStripe();
  const { store, db } = memoryStore({ settings: { salesTaxEnabled: opts.taxOn ?? false } });
  db.orgs.push(
    { id: ORG_A, name: "Client A", status: "client", stripe_customer_id: null, billing_address: ADDRESS },
    { id: ORG_LEAD, name: "Lead Co", status: "lead", stripe_customer_id: "cus_lead", billing_address: ADDRESS },
  );
  db.offers.push(
    offer({ id: OFFER_MCC, key: "mcc_full", list_price_cents: 300_000 }),
    offer({ id: OFFER_TRAVEL, key: "onsite_travel", offer_type: "expense", list_price_cents: 25_000 }),
    offer({ id: OFFER_REMOTE, key: "clarity_remote", list_price_cents: 49_700, buy_online: true }),
    offer({ id: OFFER_ONSITE, key: "clarity_onsite", list_price_cents: 99_700, buy_online: true }),
    offer({ id: OFFER_CARE, key: "care_plan", offer_type: "care_plan", list_price_cents: 29_900, billing_interval: "month" }),
  );
  db.bookings.push({
    id: BOOKING_ID, org_id: null, booking_type: "clarity_remote", cal_booking_uid: "calUid1", starts_at: "2027-01-10T15:00:00.000Z",
    attendee_email: "pat@example.test", attendee_name: "Pat", host_id: null, status: "held",
    hold_expires_at: null, stripe_checkout_session_id: null, paid_at: null, approved_at: null, travel_included: false,
  });
  const calls = { confirm: [] as string[], decline: [] as string[] };
  const alerts: unknown[] = [];
  const emails: unknown[] = [];
  const now = { value: new Date("2027-01-01T12:00:00.000Z") };
  const deps: BillingDeps = {
    stripe: s.stripe,
    store,
    calcom: {
      async confirm(uid) { calls.confirm.push(uid); return opts.calcom ? opts.calcom(uid) : { ok: true }; },
      async decline(uid) { calls.decline.push(uid); return { ok: true }; },
    },
    alert: (e) => { alerts.push(e); },
    email: async (e) => { emails.push(e); return { ok: true }; },
    now: () => now.value,
  };
  return { deps, db, stripe: s, calls, alerts, emails, now };
}
