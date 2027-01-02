// "Someone placed an order": every admin is told, so each order is checked
// before anything is built (Rob, 2027-01-02). Like every alert it says what
// happened and links the page, never the customer's words or prices.
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import type { AlertContent } from "../alerts/content";
import type { RecipientDb } from "../alerts/recipients";

const t = createTranslator({ locale: "en", messages, namespace: "orders.alerts" });

export type OrderAlertEvent = { type: "orderPlaced"; orderId: string; orgId: string | null; // toSign: paid, and MioDio's signature is next.
  what: "placed" | "needs_price" | "toSign" };

export async function orderAlertPlan(event: OrderAlertEvent, db: RecipientDb): Promise<{ userId: string; alert: AlertContent }[]> {
  const team = await db.rpc("intake_contact_team", {});
  if (team.error) throw Object.assign(new Error("order recipients"), { code: team.error.code ?? "db_error" });
  const words = event.what === "needs_price" ? "needsPrice" : event.what;
  return ((team.data ?? []) as { user_id: string }[]).map((r) => ({
    userId: r.user_id,
    alert: { kind: "projects", title: t(`${words}.title`), body: t(`${words}.body`), link: `/team/orders#${event.orderId}`, orgId: event.orgId ?? undefined },
  }));
}
