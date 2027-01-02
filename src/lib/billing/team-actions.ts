"use server";
// Server actions for the TEAM billing pages (/team/billing and
// /team/billing/settings).
//
// Each action refuses while viewing as a client and when Stripe is not set
// up, then checks the permission key the Build spec names, for the company
// concerned, BEFORE it touches Stripe or the database:
//   invoices.manage   create, send, void an invoice; record an offline payment
//   refunds.issue     refund a payment (never automatic)
//   crm.manage        approve an on-site Strategy Session request
//   billing.manage_plan  start a care plan for a client
//   billing.settings  the sales tax switch (superadmins)
//   offers.manage     the offer catalog (superadmins)
// Which company an invoice or payment belongs to is read with the person's
// own session, so a manager cannot act on a client they cannot see.
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { portalUrl } from "@/lib/email/templates/layout";
import { billingDeps, BillingError, errorCode, type BillingErrorKey } from "./deps";
import { isBillingConfigured } from "./config";
import { getInvoice, isUuid, listSubscriptions } from "./queries";
import { createInvoice, mirrorInvoice, recordOfflinePayment, sendInvoice, voidInvoice } from "./invoices";
import { issueRefund } from "./refunds";
import { approveOnsite } from "./checkout";
import { applyTaxToRunningPlans } from "./subscriptions";
import { createAdminClient } from "@/lib/supabase/admin";
import { syncOffer } from "./offers";
import { canTurnOnSalesTax } from "./tax";
import { parseDollars } from "./money";

export type TeamActionResult = { ok: true; link?: string } | { ok: false; error: BillingErrorKey };

// Signed-in team member, not viewing as a client, Stripe set up, and the key.
async function guard(key: string, orgId: string | null): Promise<string> {
  const { state, claims } = await getAuth();
  if (!state.signedIn || !state.staffRole || state.viewingAs) throw new BillingError("notAllowed");
  if (!isBillingConfigured()) throw new BillingError("notConfigured");
  if (!(await can(key, orgId))) throw new BillingError("notAllowed");
  return claims?.sub as string;
}

function fail(error: unknown): { ok: false; error: BillingErrorKey } {
  if (error instanceof BillingError) return { ok: false, error: error.key };
  console.error("team billing action failed", errorCode(error));
  return { ok: false, error: "generic" };
}

// The invoice as this team member sees it (null: not theirs to see).
async function visibleInvoice(id: unknown) {
  const invoice = isUuid(id) ? await getInvoice(id) : null;
  if (!invoice) throw new BillingError("notFound");
  return invoice;
}

// A new invoice for a client, saved as a draft in Stripe. The form sends
// one or more lines: offer (optional), description, amount in dollars.
export async function createInvoiceAction(_prev: TeamActionResult | null, form: FormData): Promise<TeamActionResult> {
  try {
    const orgId = form.get("org");
    if (!isUuid(orgId)) throw new BillingError("badInput");
    const userId = await guard("invoices.manage", orgId);
    const offers = form.getAll("line_offer").map(String);
    const descriptions = form.getAll("line_description").map(String);
    const amounts = form.getAll("line_amount").map(String);
    const lines = descriptions
      .map((description, i) => ({ offerId: isUuid(offers[i]) ? offers[i] : null, description, amountCents: parseDollars(amounts[i]) }))
      .filter((l) => l.description.trim() || l.amountCents !== null);
    if (!lines.length || lines.some((l) => l.amountCents === null || !l.description.trim())) throw new BillingError("badInput");
    await createInvoice(billingDeps(), {
      orgId, kind: "one_off", createdBy: userId, applyCredit: form.get("apply_credit") === "on",
      description: String(form.get("description") ?? "").trim() || null,
      lines: lines.map((l) => ({ offerId: l.offerId, description: l.description, amountCents: l.amountCents! })),
    });
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function sendInvoiceAction(_prev: TeamActionResult | null, form: FormData): Promise<TeamActionResult> {
  try {
    const invoice = await visibleInvoice(form.get("invoice"));
    await guard("invoices.manage", invoice.org_id);
    const deps = billingDeps();
    const row = await deps.store.invoice(invoice.id);
    if (!row || row.status !== "draft" || !row.stripe_invoice_id) throw new BillingError("notPayable");
    await mirrorInvoice(deps, await sendInvoice(deps, row.stripe_invoice_id));
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function voidInvoiceAction(_prev: TeamActionResult | null, form: FormData): Promise<TeamActionResult> {
  try {
    const invoice = await visibleInvoice(form.get("invoice"));
    await guard("invoices.manage", invoice.org_id);
    await voidInvoice(billingDeps(), invoice.id);
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function recordOfflineAction(_prev: TeamActionResult | null, form: FormData): Promise<TeamActionResult> {
  try {
    const invoice = await visibleInvoice(form.get("invoice"));
    const userId = await guard("invoices.manage", invoice.org_id);
    const note = String(form.get("note") ?? "").trim();
    if (!note) throw new BillingError("badInput");
    await recordOfflinePayment(billingDeps(), invoice.id, note, userId);
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// A refund, asked for by a person. Leave the amount empty for a full refund.
export async function refundAction(_prev: TeamActionResult | null, form: FormData): Promise<TeamActionResult> {
  try {
    const paymentId = form.get("payment");
    if (!isUuid(paymentId)) throw new BillingError("badInput");
    // Read as this person: a payment they cannot see does not exist for them.
    const { supabase } = await getAuth();
    const { data } = await supabase.from("payments").select("id, org_id").eq("id", paymentId).maybeSingle();
    if (!data) throw new BillingError("notFound");
    const userId = await guard("refunds.issue", (data as { org_id: string | null }).org_id);
    const amountText = String(form.get("amount") ?? "").trim();
    const amount = amountText ? parseDollars(amountText) : null;
    if (amountText && amount === null) throw new BillingError("badInput");
    const reason = String(form.get("reason") ?? "").trim();
    if (!reason) throw new BillingError("badInput");
    await issueRefund(billingDeps(), { paymentId, amountCents: amount, reason, requestedBy: userId });
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// Approves an on-site Strategy Session request and sends the payment link.
export async function approveOnsiteAction(_prev: TeamActionResult | null, form: FormData): Promise<TeamActionResult> {
  try {
    const bookingId = form.get("booking");
    if (!isUuid(bookingId)) throw new BillingError("badInput");
    const { supabase } = await getAuth();
    const { data } = await supabase.from("bookings").select("id, org_id").eq("id", bookingId).maybeSingle();
    if (!data) throw new BillingError("notFound");
    const userId = await guard("crm.manage", (data as { org_id: string | null }).org_id);
    const link = await approveOnsite(billingDeps(), bookingId, form.get("travel") === "on", userId, portalUrl(""));
    refresh();
    return { ok: true, link };
  } catch (error) {
    return fail(error);
  }
}

// Sets a care plan up for a client. It starts only once their Owner agrees to
// the price, the renewal and the documents in the portal (the legal answer A9).
export async function offerCarePlanAction(_prev: TeamActionResult | null, form: FormData): Promise<TeamActionResult> {
  try {
    const orgId = form.get("org");
    const offerId = form.get("offer");
    if (!isUuid(orgId) || !isUuid(offerId)) throw new BillingError("badInput");
    const userId = await guard("billing.manage_plan", orgId);
    const trialDays = Number(form.get("trial_days") || 0);
    const deps = billingDeps();
    const offer = await deps.store.offer(offerId);
    if (!offer?.key || offer.offer_type !== "care_plan" || !offer.active) throw new BillingError("notFound");
    if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > 90) throw new BillingError("badInput");
    if ((await listSubscriptions(orgId)).some((p) => !["canceled", "incomplete_expired"].includes(p.status))) throw new BillingError("hasPlan");
    // The newest offer replaces an older one they have not agreed to.
    const db = createAdminClient();
    const old = await db.from("care_plan_agreements").delete().eq("org_id", orgId).eq("status", "offered");
    const made = old.error ? old : await db.from("care_plan_agreements").insert({ org_id: orgId, offer_id: offerId, status: "offered", trial_days: trialDays, offered_by: userId });
    if (made.error) throw made.error;
    deps.alert({ type: "billingPlanOffered", orgId, offerKey: offer.key });
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// The sales tax switch (superadmins). Turning it ON needs Stripe's tax
// settings to report "active" AND the tick that the registrations are
// added in Stripe. The database's own guard (20261212100000) also refuses
// anyone without billing.settings.
export async function setSalesTaxAction(_prev: TeamActionResult | null, form: FormData): Promise<TeamActionResult> {
  try {
    const userId = await guard("billing.settings", null);
    const enable = form.get("enabled") === "true";
    const deps = billingDeps();
    if (enable) {
      const settings = await deps.stripe.tax.settings.retrieve();
      if (settings.status !== "active") throw new BillingError("taxNotActive");
      if (!canTurnOnSalesTax(settings.status, form.get("confirm") === "on")) throw new BillingError("taxNotConfirmed");
    }
    // Written as the superadmin (their own session), so the audit log names them.
    const { supabase } = await getAuth();
    const { data, error } = await supabase.from("settings").update({ value: enable }).eq("key", "sales_tax_enabled").select("key");
    if (error || !data?.length) throw new BillingError("notAllowed");
    const plans = await applyTaxToRunningPlans(deps, enable);
    await deps.store.audit("billing.sales_tax", null, "settings", "sales_tax_enabled",
      enable ? "Sales tax switched on" : "Sales tax switched off", { running_plans_updated: plans, changed_by: userId });
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// Saves one offer of the catalog (superadmins), then copies it to Stripe.
// A changed price makes a NEW Stripe price (prices cannot be edited).
export async function saveOfferAction(_prev: TeamActionResult | null, form: FormData): Promise<TeamActionResult> {
  try {
    const offerId = form.get("offer");
    if (!isUuid(offerId)) throw new BillingError("badInput");
    await guard("offers.manage", null);
    const quoted = form.get("pricing") === "quoted";
    const list = quoted ? null : parseDollars(String(form.get("list_price") ?? ""));
    const foundingText = String(form.get("founding_price") ?? "").trim();
    const founding = quoted || !foundingText ? null : parseDollars(foundingText);
    const taxCode = String(form.get("tax_code") ?? "").trim() || null;
    if ((!quoted && list === null) || (foundingText && !quoted && founding === null)) throw new BillingError("badInput");
    if (taxCode && !/^txcd_[0-9]{8}$/.test(taxCode)) throw new BillingError("badInput");
    // Written as the superadmin: row-level security (offers.manage) and the
    // audit trigger apply.
    const { supabase } = await getAuth();
    const { data, error } = await supabase.from("offers")
      .update({ list_price_cents: list, founding_price_cents: founding, tax_code: taxCode, active: form.get("active") === "on" })
      .eq("id", offerId).select("id");
    if (error) throw new BillingError(error.code === "23514" ? "badInput" : "generic");
    if (!data?.length) throw new BillingError("notAllowed");
    await syncOffer(billingDeps(), offerId);
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}
