"use server";
// Server actions for the CLIENT Billing page (/billing).
//
// Each action:
//   1. refuses while a superadmin is viewing the portal as a client (these
//      actions write with the server's secret key, which skips the
//      database's own "read-only while viewing as" lock, so the check is
//      made here);
//   2. refuses when Stripe is not set up;
//   3. checks the person's permission for THEIR company (the database's
//      has_permission, through can()), and that the invoice or plan they
//      name is one they can see (read with their own session);
//   4. only then calls Stripe and writes the mirror rows.
// Answers carry an error KEY (words in messages/en.json "billing.errors"),
// never raw text.
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { getAuth } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";
import { saveBankConsent, tickedAt, type BankTick } from "./bank-consent";
import { billingDeps, BillingError, errorCode, type BillingErrorKey } from "./deps";
import { isBillingConfigured } from "./config";
import { cancelledEmail } from "@/lib/care-plans/life";
import { clientRights, getInvoice, isUuid, invoiceBankBox, isRunning, listMethods, listSubscriptions, planBankBox, planEndsOn } from "./queries";
import { parseAddress, saveBillingAddress } from "./customers";
import { preparePayment } from "./invoices";
import { removeMethod, startSetup } from "./payment-methods";
import { setCancelAtPeriodEnd, choosePlanMethod } from "./subscriptions";

export type ActionResult = { ok: true } | { ok: false; error: BillingErrorKey };

// Steps 1 and 2, and the signed-in person's company rights (step 3).
async function guard(orgId: unknown) {
  if (!isUuid(orgId)) throw new BillingError("badInput");
  const { state } = await getAuth();
  if (!state.signedIn || state.viewingAs || state.staffRole) throw new BillingError("notAllowed");
  if (!isBillingConfigured()) throw new BillingError("notConfigured");
  return clientRights(orgId);
}

// Turns any failure into a safe key, logging only a short code.
function fail(error: unknown): { ok: false; error: BillingErrorKey } {
  if (error instanceof BillingError) return { ok: false, error: error.key };
  console.error("billing action failed", errorCode(error));
  return { ok: false, error: "generic" };
}

export async function saveAddressAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  try {
    const orgId = form.get("org");
    const rights = await guard(orgId);
    if (!rights.canEditAddress) throw new BillingError("notAllowed");
    const address = parseAddress(Object.fromEntries(form));
    if (!address) throw new BillingError("badAddress");
    await saveBillingAddress(billingDeps(), orgId as string, address);
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// Gets what the Payment Element needs to pay one open invoice.
export async function startInvoicePayment(invoiceId: string): Promise<
  { ok: true; clientSecret: string; bankFirst: boolean } | { ok: false; error: BillingErrorKey }
> {
  try {
    const invoice = await getInvoice(invoiceId); // read as this person: null if not theirs
    if (!invoice?.org_id) throw new BillingError("notFound");
    const rights = await guard(invoice.org_id);
    if (!rights.canPay) throw new BillingError("notAllowed");
    const { clientSecret, bankFirst } = await preparePayment(billingDeps(), invoice.id);
    return { ok: true, clientSecret, bankFirst };
  } catch (error) {
    return fail(error);
  }
}

// The box beside a bank payment, saved before the payment: for one invoice
// (one debit) or for the care plan (every month). The words are made here
// again; anything else on the page is refused (the legal answer A14).
async function keepConsent(orgId: string, tick: BankTick, words: string, subject: "invoice" | "care_plan", subjectId: string) {
  const at = tickedAt(tick, words);
  if (!at) throw new BillingError("consent");
  const [{ claims, email }, h] = [await getAuth(), await headers()];
  await saveBankConsent(createAdminClient(), {
    subject, subjectId, orgId, userId: typeof claims?.sub === "string" ? claims.sub : null, email, words, tickedAt: at, ip: clientIpFrom(h), userAgent: h.get("user-agent"),
  });
}
export async function saveInvoiceConsent(invoiceId: string, tick: BankTick): Promise<ActionResult> {
  try {
    const invoice = await getInvoice(invoiceId); // read as this person: null if not theirs
    if (!invoice?.org_id) throw new BillingError("notFound");
    if (!(await guard(invoice.org_id)).canPay) throw new BillingError("notAllowed");
    await keepConsent(invoice.org_id, tick, invoiceBankBox(invoice), "invoice", invoice.id);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}
export async function savePlanConsent(orgId: string, tick: BankTick): Promise<ActionResult> {
  try {
    if (!(await guard(orgId)).canManageMethods) throw new BillingError("notAllowed");
    const plan = (await listSubscriptions(orgId)).find(isRunning);
    const words = plan && planBankBox(plan);
    if (!plan || !words) throw new BillingError("notFound");
    await keepConsent(orgId, tick, words, "care_plan", plan.id);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// Gets what the Payment Element needs to save a new card or bank account.
export async function startAddMethod(orgId: string): Promise<{ ok: true; clientSecret: string } | { ok: false; error: BillingErrorKey }> {
  try {
    const rights = await guard(orgId);
    if (!rights.canManageMethods) throw new BillingError("notAllowed");
    return { ok: true, clientSecret: await startSetup(billingDeps(), orgId) };
  } catch (error) {
    return fail(error);
  }
}

export async function removeMethodAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  try {
    const orgId = form.get("org");
    const pm = String(form.get("method") ?? "");
    const rights = await guard(orgId);
    if (!rights.canManageMethods) throw new BillingError("notAllowed");
    if (!/^pm_[A-Za-z0-9_]{1,200}$/.test(pm)) throw new BillingError("badInput");
    await removeMethod(billingDeps(), orgId as string, pm);
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// The client picks which saved card or bank account pays the care plan
// (the Owner: billing.manage_methods). By card the plan costs the card
// price from the next renewal; by bank, the listed price.
export async function choosePlanMethodAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  try {
    const orgId = form.get("org");
    const pm = String(form.get("method") ?? "");
    const rights = await guard(orgId);
    if (!rights.canManageMethods) throw new BillingError("notAllowed");
    if (!/^pm_[A-Za-z0-9_]{1,200}$/.test(pm)) throw new BillingError("badInput");
    // A bank account also needs their OK for the monthly debit.
    const bank = (await listMethods(orgId as string)).some((m) => m.stripe_payment_method_id === pm && m.type !== "card");
    const words = form.get("bank_words");
    if (bank) {
      const saved = await savePlanConsent(orgId as string, { text: form.get("bank_ok") === "on" && typeof words === "string" ? words : "", at: new Date().toISOString() });
      if (!saved.ok) return saved;
    }
    await choosePlanMethod(billingDeps(), orgId as string, pm);
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// The plan must be one of this company's own (read as this person).
async function ownPlan(orgId: string, stripeSubscriptionId: string) {
  const plan = (await listSubscriptions(orgId)).find((p) => p.stripe_subscription_id === stripeSubscriptionId);
  if (!plan) throw new BillingError("notFound");
  return plan;
}

// cancel=true: the plan ends at the next renewal; cancel=false: keep it.
export async function cancelPlanAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  try {
    const orgId = form.get("org");
    const sub = String(form.get("subscription") ?? "");
    const rights = await guard(orgId);
    if (!rights.canManagePlan) throw new BillingError("notAllowed");
    const plan = await ownPlan(orgId as string, sub);
    const cancel = form.get("cancel") === "true";
    const deps = billingDeps();
    await setCancelAtPeriodEnd(deps, orgId as string, sub, cancel);
    if (cancel && !plan.cancel_at_period_end) {
      // The confirmation goes to who cancelled, and to who agreed to the plan.
      // The plan is cancelled either way, so a failed email doesn't undo it.
      const endsOn = planEndsOn(plan);
      const { email } = await getAuth();
      const agreed = await deps.plans?.newest(sub).catch(() => null);
      for (const to of new Set([email?.toLowerCase(), agreed?.email])) {
        if (to) await deps.email(cancelledEmail(to, sub, endsOn)).catch((e) => console.error("care plan cancelled email failed", errorCode(e)));
      }
    }
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}
