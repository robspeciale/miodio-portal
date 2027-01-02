// The billing alerts: who hears about each billing event, and what it says.
// The words live in messages/en.json under "billing.alerts".
//
// The general alert sender (src/lib/alerts/dispatch.ts) calls
// billingAlertPlan() for the three billing events, so billing alerts go out
// the same way as every other alert (in the portal, and by email / push /
// text as each person chose). Rules as everywhere: say WHAT happened and
// link to the page; never an amount, a card number or a reason from the bank.
//
//   billingPaymentFailed  a care plan renewal could not be charged: the
//                         company's Owners (they hold billing.pay). Stripe
//                         retries by itself; the portal shows a banner.
//   billingPlanOffered    the team set up a care plan: the Owners agree to it.
//   billingPaymentReturned  the bank took a payment back: Owners and managers.
//   billingPlanPastDue    Stripe's last automatic retry failed too: the
//                         company's assigned managers get a task (flow 6).
//                         Nothing is switched off automatically.
//   billingConfirmFailed  a Strategy Session was paid but Cal.com did not
//                         confirm it: the deal's owner or the session's host
//                         confirms it by hand (the visitor has paid).
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import type { AlertContent } from "../alerts/content";
import type { RecipientDb } from "../alerts/recipients";

const t = createTranslator({ locale: "en", messages, namespace: "billing.alerts" });

export type BillingAlertEvent =
  | { type: "billingPaymentFailed"; orgId: string }
  | { type: "billingPlanOffered"; orgId: string; offerKey: string }
  | { type: "billingPaymentReturned"; orgId: string; invoiceId: string | null }
  | { type: "billingPlanPastDue"; orgId: string }
  | { type: "billingConfirmFailed"; bookingId: string; orgId: string | null };

async function rpc(db: RecipientDb, fn: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw Object.assign(new Error("billing alert recipients"), { code: error.code ?? "db_error" });
  return data;
}

// The people of one company in that audience who hold one of the keys
// (public.alert_audience, migration 20261208002000).
async function audience(db: RecipientDb, orgId: string, who: "owners" | "managers", keys: string[]) {
  const rows = (await rpc(db, "alert_audience", { p_org: orgId, p_audience: who, p_perms: keys })) as { user_id: string }[] | null;
  return [...new Set((rows ?? []).map((r) => r.user_id).filter(Boolean))];
}

export async function billingAlertPlan(event: BillingAlertEvent, db: RecipientDb): Promise<{ userId: string; alert: AlertContent }[]> {
  switch (event.type) {
    case "billingPaymentFailed": {
      const alert: AlertContent = { kind: "billing", title: t("paymentFailed.title"), body: t("paymentFailed.body"), link: "/billing", orgId: event.orgId };
      return (await audience(db, event.orgId, "owners", ["billing.pay"])).map((userId) => ({ userId, alert }));
    }
    case "billingPlanOffered": {
      const alert: AlertContent = { kind: "billing", title: t("planOffered.title"), body: t("planOffered.body"), link: `/billing/plans/${event.offerKey}`, orgId: event.orgId };
      return (await audience(db, event.orgId, "owners", ["billing.manage_plan"])).map((userId) => ({ userId, alert }));
    }
    case "billingPaymentReturned": {
      // Their bank took a payment back after it had cleared: the Owners pay it
      // again, and the team decides what to pause (the legal answer A14).
      const link = event.invoiceId ? `/billing/invoices/${event.invoiceId}` : "/billing";
      const [owners, managers] = await Promise.all([audience(db, event.orgId, "owners", ["billing.pay"]), audience(db, event.orgId, "managers", ["billing.view"])]);
      const words = (who: "client" | "team", to: string): AlertContent => ({ kind: "billing", title: t(`paymentReturned.${who}.title`), body: t(`paymentReturned.${who}.body`), link: to, orgId: event.orgId });
      return [
        ...owners.map((userId) => ({ userId, alert: words("client", link) })),
        ...managers.map((userId) => ({ userId, alert: words("team", `/team/billing?org=${event.orgId}`) })),
      ];
    }
    case "billingPlanPastDue": {
      const alert: AlertContent = {
        kind: "billing", title: t("planPastDue.title"), body: t("planPastDue.body"),
        link: `/team/billing?org=${event.orgId}`, orgId: event.orgId,
      };
      return (await audience(db, event.orgId, "managers", ["billing.view"])).map((userId) => ({ userId, alert }));
    }
    case "billingConfirmFailed": {
      const id = await rpc(db, "alert_booking_recipient", { p_booking: event.bookingId });
      if (typeof id !== "string") return [];
      const alert: AlertContent = {
        kind: "projects", title: t("confirmFailed.title"), body: t("confirmFailed.body"),
        link: event.orgId ? `/team/leads/${event.orgId}` : "/team/leads", orgId: event.orgId ?? undefined,
      };
      return [{ userId: id, alert }];
    }
  }
}
