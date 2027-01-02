// "Someone placed an order": every admin is told, so each order is checked
// before anything is built (Rob, 2027-01-02). Like every alert it says what
// happened and links the page, never the customer's words or prices.
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import type { AlertContent } from "../alerts/content";
import type { RecipientDb } from "../alerts/recipients";

const t = createTranslator({ locale: "en", messages, namespace: "orders.alerts" });

// sessionUnbooked: someone paid for a Strategy Session 3 days ago and has not picked a time.
// sessionToSign: a Strategy Session is paid and waits for MioDio's signature.
// signedCopyFailed: MioDio signed by itself, but the signed copy could not be made or sent (it is tried again).
export type OrderAlertEvent = { type: "sessionUnbooked" | "sessionToSign" | "signedCopyFailed"; orgId: string | null } | { type: "orderPlaced"; orderId: string; orgId: string | null; // toSign: paid, and MioDio's signature is next.
  what: "placed" | "needs_price" | "toSign" }
  // The customer cancelled their order.
  | { type: "orderCancelled"; quoteId: string; orderId: string | null; orgId: string };

export async function orderAlertPlan(event: OrderAlertEvent, db: RecipientDb): Promise<{ userId: string; alert: AlertContent }[]> {
  const team = await db.rpc("intake_contact_team", {});
  if (team.error) throw Object.assign(new Error("order recipients"), { code: team.error.code ?? "db_error" });
  const ids = ((team.data ?? []) as { user_id: string }[]).map((r) => r.user_id);
  if (event.type === "orderCancelled") {
    const link = event.orderId ? `/team/orders#${event.orderId}` : `/team/quotes/${event.quoteId}`;
    return ids.map((userId) => ({ userId, alert: { kind: "projects", title: t("cancelled.title"), body: t("cancelled.body"), link, orgId: event.orgId } }));
  }
  if (event.type !== "orderPlaced") {
    const key = event.type === "sessionUnbooked" ? "unbooked" : event.type;
    const link = event.type !== "sessionUnbooked" ? "/team/orders" : event.orgId ? `/team/leads/${event.orgId}` : "/team/leads";
    return ids.map((userId) => ({
      userId, alert: { kind: "projects", title: t(`${key}.title`), body: t(`${key}.body`), link, orgId: event.orgId ?? undefined },
    }));
  }
  const words = event.what === "needs_price" ? "needsPrice" : event.what;
  return ids.map((userId) => ({
    userId,
    alert: { kind: "projects", title: t(`${words}.title`), body: t(`${words}.body`), link: `/team/orders#${event.orderId}`, orgId: event.orgId ?? undefined },
  }));
}
