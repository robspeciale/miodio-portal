"use server";
// "Start free month", "Subscribe and pay" and "Change plan" on the care plan
// page. No plan starts or changes without what they agreed to being saved
// first, word for word (the legal answer A9).
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { saveBankConsent, tickedAt, type BankTick } from "@/lib/billing/bank-consent";
import { billingDeps, errorCode } from "@/lib/billing/deps";
import { mirrorInvoice } from "@/lib/billing/invoices";
import { changeCarePlan, startCarePlan } from "@/lib/billing/subscriptions";
import { underLimit } from "@/lib/capture/rate-limit";
import { LEGAL_WORDS_VERSION } from "@/lib/legal/words";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";
import { readPlanBuyer, type PlanBuyerInput } from "./buyer";
import { planMoved } from "./life";
import { planAgreement, planNumber, planWords } from "./plan";
import { loadPlan, type PlanRefusal } from "./view";

export type AgreeInput = PlanBuyerInput & { disclosure: string; boxes: BankTick[] };
export type AgreeAnswer = { status: "done"; path: string } | { status: PlanRefusal | "tooMany" | "invalid" | "unticked" | "changed" | "failed" };

export async function agreeToPlan(key: string, input: AgreeInput): Promise<AgreeAnswer> {
  const buyer = readPlanBuyer(input);
  if (!buyer || !Array.isArray(input.boxes)) return { status: "invalid" };
  const db = createAdminClient();
  try {
    const view = await loadPlan(db, String(key));
    if (typeof view === "string") return { status: view };
    const { who, offer, facts } = view;
    if (!(await underLimit(db, "portal_order", who.userId))) return { status: "tooMany" };
    if (!view.methods.includes(buyer.method)) return { status: "changed" };
    const t = await getTranslations("carePlan");
    const words = planWords(facts, buyer.method, t("change"));
    if (input.disclosure !== words.disclosure) return { status: "changed" };
    const now = new Date();
    const times = words.boxes.map((text) => tickedAt(input.boxes.find((b) => b?.text === text), text, now));
    if (times.some((at) => !at)) return { status: "unticked" };

    const h = await headers();
    const [ip, device] = [clientIpFrom(h), h.get("user-agent")?.slice(0, 400) ?? null];
    const { body, ...papers } = planAgreement({ ...facts, number: planNumber(buyer.id), name: buyer.name, email: who.email, business: buyer.business, words, at: now.toISOString() });
    const row = {
      id: buyer.id, org_id: who.orgId, offer_id: offer.id, status: "agreed", trial_days: view.trialDays, offered_by: view.offered?.by ?? null,
      user_id: who.userId, method: buyer.method, price_cents: facts.cents, name: buyer.name, email: who.email, business: buyer.business,
      disclosure: words.disclosure, agreement: body, agreed_at: now.toISOString(),
      terms: {
        plan: offer.name, change: Boolean(view.subscription), words: LEGAL_WORDS_VERSION, ip, device, language: facts.spanish ? "es" : "en",
        boxes: words.boxes.map((text, i) => ({ text, at: times[i] })), ...papers,
      },
    };
    // The page's own number: pressing twice can't start two plans.
    const saved = await db.from("care_plan_agreements").insert(row);
    if (saved.error) throw saved.error;

    const deps = billingDeps();
    const payMethod = buyer.method === "card" ? "card" as const : "ach" as const;
    let subId = view.subscription;
    try {
      if (subId) await changeCarePlan(deps, who.orgId, subId, offer.id);
      else subId = await startCarePlan(deps, { orgId: who.orgId, offerId: offer.id, trialDays: view.trialDays, payMethod });
    } catch (error) {
      // Nothing started, so nothing was agreed to: they can try again.
      await db.from("care_plan_agreements").delete().eq("id", buyer.id).is("stripe_subscription_id", null);
      throw error;
    }
    const linked = await db.from("care_plan_agreements").update({ stripe_subscription_id: subId }).eq("id", buyer.id);
    if (linked.error) throw linked.error;
    if (view.offered) await db.from("care_plan_agreements").delete().eq("id", view.offered.id);
    if (buyer.method === "bank") {
      const mine = await deps.store.subscriptionByStripeId(subId);
      if (mine) await saveBankConsent(db, { subject: "care_plan", subjectId: mine.id, orgId: who.orgId, userId: who.userId, email: who.email, words: words.boxes[1], tickedAt: times[1]!, ip, userAgent: device });
    }

    // Everything is saved. From here on, a hiccup only means they finish in Billing.
    return { status: "done", path: await nextStep(deps, subId, view.methods.length === 1).catch((e) => {
      console.error("care plan: next step failed", errorCode(e));
      return "/billing#care-plan";
    }) };
  } catch (error) {
    console.error("care plan failed", errorCode(error));
    return { status: "failed" };
  }
}

// The email that it is active, or the first payment: with the saved card or
// bank account at once, or on the invoice's own page.
async function nextStep(deps: ReturnType<typeof billingDeps>, subscriptionId: string, saved: boolean): Promise<string> {
  const sub = await deps.stripe.subscriptions.retrieve(subscriptionId, { expand: ["latest_invoice"] });
  if (sub.status !== "incomplete") {
    await planMoved(deps, sub);
    return saved ? "/billing#care-plan" : "/billing#methods";
  }
  let invoice = typeof sub.latest_invoice === "object" ? sub.latest_invoice : null;
  if (!invoice?.id) return "/billing#care-plan";
  if (saved) invoice = await deps.stripe.invoices.pay(invoice.id).catch(() => invoice!); // declined: they pay on the page
  const id = await mirrorInvoice(deps, invoice);
  return id && invoice.status === "open" ? `/billing/invoices/${id}` : "/billing#care-plan";
}
