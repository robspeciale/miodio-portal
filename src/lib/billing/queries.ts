// Data for the billing screens (client Billing page, team Billing pages).
//
// Every function reads through the signed-in person's OWN Supabase session
// (the publishable key), so the database's row-level security decides what
// comes back (supabase/migrations/20261212100100_billing_tables.sql):
// a client sees only their own company's invoices, a manager only assigned
// clients, nobody on the team anything before two-factor. The secret key is
// never used here.
//
// A failed query throws instead of returning nothing: an empty invoice list
// when the real answer is unknown would be misleading about money.
import "server-only";
import { cache } from "react";
import { bankMonthlyBox, bankOnceBox } from "@/lib/legal/words";
import { formatCents } from "./money";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { creditRemaining } from "./money";
import type { BillingAddress, InvoiceKind, InvoiceStatus, OfferRow } from "./store";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

function must<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error) throw new Error(`Billing query failed: ${r.error.message}`);
  return r.data as T;
}

export type InvoiceListItem = {
  id: string;
  org_id: string | null;
  number: string | null;
  kind: InvoiceKind;
  status: InvoiceStatus;
  total_cents: number;
  tax_cents: number;
  amount_due_cents: number;
  amount_paid_cents: number;
  payment_processing: boolean;
  due_date: string | null;
  created_at: string;
};

export type InvoiceDetail = InvoiceListItem & {
  subtotal_cents: number;
  credit_applied_cents: number;
  description: string | null;
  invoice_pdf_url: string | null;
  hosted_invoice_url: string | null;
  paid_at: string | null;
  items: {
    id: string; description: string | null; quantity: number; amount_cents: number;
    tax_cents: number; credit_applied_cents: number; is_expense: boolean;
  }[];
  payments: PaymentListItem[];
};

export type PaymentListItem = {
  id: string;
  org_id: string | null;
  invoice_id: string | null;
  kind: "payment" | "offline" | "refund" | "dispute";
  status: string;
  method: string;
  amount_cents: number;
  failure_reason: string | null;
  created_at: string;
};

export type SubscriptionItem = {
  id: string;
  org_id: string;
  offer_id: string | null;
  stripe_subscription_id: string;
  // The plan's Stripe price: its offer's bank or card price.
  stripe_price_id: string | null;
  pay_method: "ach" | "card" | null;
  amount_cents: number | null;
  status: string;
  current_period_end: string | null;
  trial_end: string | null;
  cancel_at_period_end: boolean;
  payment_failed_at: string | null;
  retries_exhausted_at: string | null;
};

export type MethodItem = { id: string; stripe_payment_method_id: string; type: "card" | "us_bank_account"; brand: string | null; last4: string | null; exp_month: number | null; exp_year: number | null };
export type CreditItem = { id: string; kind: string; amount_cents: number; remaining_cents: number; ends_at: string | null };

const LIST_COLS = "id, org_id, number, kind, status, total_cents, tax_cents, amount_due_cents, amount_paid_cents, payment_processing, due_date, created_at";
const PAYMENT_COLS = "id, org_id, invoice_id, kind, status, method, amount_cents, failure_reason, created_at";

// What the signed-in person may do on the client Billing page.
export const clientRights = cache(async (orgId: string) => {
  const [view, pay, methods, plan, buy, settings] = await Promise.all([
    can("billing.view", orgId), can("billing.pay", orgId), can("billing.manage_methods", orgId),
    can("billing.manage_plan", orgId), can("offers.buy", orgId), can("org.settings", orgId),
  ]);
  // A lead company reads and pays its own invoices through offers.buy
  // (it buys online before it is a client; it has no billing.view).
  return {
    canView: view || buy,
    canPay: pay || buy,
    canManageMethods: methods,
    canManagePlan: plan,
    // The billing address: whoever may pay, or edit the company profile.
    canEditAddress: pay || buy || settings,
  };
});

export const listInvoices = cache(async (orgId: string | null, limit = 100): Promise<InvoiceListItem[]> => {
  const { supabase } = await getAuth();
  let q = supabase.from("invoices").select(LIST_COLS).neq("status", "draft").order("created_at", { ascending: false }).limit(limit);
  if (orgId) q = q.eq("org_id", orgId);
  return must(await q) as InvoiceListItem[];
});

// The team's list: drafts included, optionally one status only.
export const listTeamInvoices = cache(async (status: InvoiceStatus | null): Promise<InvoiceListItem[]> => {
  const { supabase } = await getAuth();
  let q = supabase.from("invoices").select(LIST_COLS).order("created_at", { ascending: false }).limit(200);
  if (status) q = q.eq("status", status);
  return must(await q) as InvoiceListItem[];
});

export const getInvoice = cache(async (invoiceId: string): Promise<InvoiceDetail | null> => {
  if (!isUuid(invoiceId)) return null;
  const { supabase } = await getAuth();
  const inv = must(await supabase.from("invoices")
    .select(`${LIST_COLS}, subtotal_cents, credit_applied_cents, description, invoice_pdf_url, hosted_invoice_url, paid_at`)
    .eq("id", invoiceId).maybeSingle()) as Omit<InvoiceDetail, "items" | "payments"> | null;
  if (!inv) return null;
  const [items, payments] = await Promise.all([
    supabase.from("invoice_items").select("id, description, quantity, amount_cents, tax_cents, credit_applied_cents, is_expense")
      .eq("invoice_id", invoiceId).order("position"),
    supabase.from("payments").select(PAYMENT_COLS).eq("invoice_id", invoiceId).order("created_at", { ascending: false }),
  ]);
  return { ...inv, items: must(items) as InvoiceDetail["items"], payments: must(payments) as PaymentListItem[] };
});

export const listPayments = cache(async (limit = 100): Promise<PaymentListItem[]> => {
  const { supabase } = await getAuth();
  return must(await supabase.from("payments").select(PAYMENT_COLS).order("created_at", { ascending: false }).limit(limit)) as PaymentListItem[];
});

export const listSubscriptions = cache(async (orgId: string): Promise<SubscriptionItem[]> => {
  const { supabase } = await getAuth();
  return must(await supabase.from("subscriptions")
    .select("id, org_id, offer_id, stripe_subscription_id, stripe_price_id, pay_method, amount_cents, status, current_period_end, trial_end, cancel_at_period_end, payment_failed_at, retries_exhausted_at")
    .eq("org_id", orgId).order("created_at", { ascending: false })) as SubscriptionItem[];
});

// The box beside a bank payment, for one invoice and for a care plan.
export const invoiceBankBox = (i: { number: string | null; id: string; amount_due_cents: number }) =>
  bankOnceBox(formatCents(i.amount_due_cents), i.number ?? i.id.slice(0, 8).toUpperCase());
export const isRunning = (p: Pick<SubscriptionItem, "status">) => p.status !== "canceled" && p.status !== "incomplete_expired";
export const planBankBox = (p: Pick<SubscriptionItem, "amount_cents">) => (p.amount_cents ? bankMonthlyBox(formatCents(p.amount_cents)) : null);

// The day a plan ends when it is cancelled now: the end of the free month or
// of the month they paid for; today when it was never paid.
export const planEndsOn = (p: Pick<SubscriptionItem, "status" | "trial_end" | "current_period_end">): string =>
  (p.status === "incomplete" ? null : p.status === "trialing" ? p.trial_end : p.current_period_end) ?? new Date().toISOString();

export const listMethods = cache(async (orgId: string): Promise<MethodItem[]> => {
  const { supabase } = await getAuth();
  return must(await supabase.from("payment_methods").select("id, stripe_payment_method_id, type, brand, last4, exp_month, exp_year")
    .eq("org_id", orgId).order("created_at")) as MethodItem[];
});

// Open credits with what is left on each (amount minus non-void invoices that used it).
export const listCredits = cache(async (orgId: string): Promise<CreditItem[]> => {
  const { supabase } = await getAuth();
  const credits = must(await supabase.from("credits").select("id, kind, amount_cents, status, ends_at").eq("org_id", orgId).eq("status", "open")
    .order("created_at")) as { id: string; kind: string; amount_cents: number; status: string; ends_at: string | null }[];
  if (!credits.length) return [];
  const used = must(await supabase.from("invoices").select("credit_id, credit_applied_cents")
    .in("credit_id", credits.map((c) => c.id)).neq("status", "void")) as { credit_id: string; credit_applied_cents: number }[];
  const now = new Date();
  return credits
    .map((c) => ({
      id: c.id, kind: c.kind, amount_cents: c.amount_cents, ends_at: c.ends_at,
      remaining_cents: creditRemaining(c, used.filter((u) => u.credit_id === c.id).reduce((s, u) => s + u.credit_applied_cents, 0), now),
    }))
    .filter((c) => c.remaining_cents > 0);
});

export const getBillingAddress = cache(async (orgId: string): Promise<BillingAddress | null> => {
  const { supabase } = await getAuth();
  const row = must(await supabase.from("organizations").select("billing_address").eq("id", orgId).maybeSingle()) as { billing_address: BillingAddress | null } | null;
  return row?.billing_address ?? null;
});

// The catalog: everyone signed in reads active offers; the team reads all.
export const listOffers = cache(async (): Promise<OfferRow[]> => {
  const { supabase } = await getAuth();
  return must(await supabase.from("offers")
    .select("id, key, name, description, offer_type, pricing, list_price_cents, founding_price_cents, deposit_percent, billing_interval, buy_online, stripe_product_id, stripe_price_id, stripe_card_price_id, tax_code, active, sort_order")
    .order("sort_order")) as OfferRow[];
});

// Company names for the team lists (the ones this person may see).
export const orgNames = cache(async (): Promise<Map<string, string>> => {
  const { supabase } = await getAuth();
  const rows = must(await supabase.from("organizations").select("id, name").order("name")) as { id: string; name: string }[];
  return new Map(rows.map((r) => [r.id, r.name]));
});

// On-site Strategy Session requests waiting for a decision (crm.manage).
export const listOnsiteRequests = cache(async () => {
  const { supabase } = await getAuth();
  return must(await supabase.from("bookings").select("id, org_id, attendee_name, starts_at, approved_at, status")
    .eq("booking_type", "clarity_onsite").eq("status", "held").is("approved_at", null).order("starts_at")) as
    { id: string; org_id: string | null; attendee_name: string; starts_at: string; approved_at: string | null; status: string }[];
});

// The sales tax switch, read by the team (settings are staff-only).
export const salesTaxEnabled = cache(async (): Promise<boolean> => {
  const { supabase } = await getAuth();
  const row = must(await supabase.from("settings").select("value").eq("key", "sales_tax_enabled").maybeSingle()) as { value: unknown } | null;
  return row?.value === true;
});

// The key of the care plan the team set up for this company, waiting for the
// Owner's OK. The table is for the server only, so ask only after checking
// that this person belongs to the company and may see its billing.
export async function offeredPlan(orgId: string): Promise<string | null> {
  const row = must(await createAdminClient().from("care_plan_agreements").select("offers(key)").eq("org_id", orgId).eq("status", "offered").maybeSingle());
  return (row as { offers: { key: string | null } | null } | null)?.offers?.key ?? null;
}
