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
import { getAuth } from "@/lib/auth/session";
import { billingDeps, BillingError, errorCode, type BillingErrorKey } from "./deps";
import { isBillingConfigured } from "./config";
import { clientRights, getInvoice, isUuid, listSubscriptions } from "./queries";
import { parseAddress, saveBillingAddress } from "./customers";
import { preparePayment } from "./invoices";
import { removeMethod, startSetup } from "./payment-methods";
import { changeCarePlan, setCancelAtPeriodEnd, choosePlanMethod } from "./subscriptions";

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
    await choosePlanMethod(billingDeps(), orgId as string, pm);
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// The plan must be one of this company's own (read as this person).
async function ownPlan(orgId: string, stripeSubscriptionId: string) {
  const plans = await listSubscriptions(orgId);
  if (!plans.some((p) => p.stripe_subscription_id === stripeSubscriptionId)) throw new BillingError("notFound");
}

export async function changePlanAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  try {
    const orgId = form.get("org");
    const sub = String(form.get("subscription") ?? "");
    const offer = form.get("offer");
    const rights = await guard(orgId);
    if (!rights.canManagePlan) throw new BillingError("notAllowed");
    if (!isUuid(offer)) throw new BillingError("badInput");
    await ownPlan(orgId as string, sub);
    await changeCarePlan(billingDeps(), orgId as string, sub, offer);
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// cancel=true: the plan ends at the next renewal; cancel=false: keep it.
export async function cancelPlanAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  try {
    const orgId = form.get("org");
    const sub = String(form.get("subscription") ?? "");
    const rights = await guard(orgId);
    if (!rights.canManagePlan) throw new BillingError("notAllowed");
    await ownPlan(orgId as string, sub);
    await setCancelAtPeriodEnd(billingDeps(), orgId as string, sub, form.get("cancel") === "true");
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}
