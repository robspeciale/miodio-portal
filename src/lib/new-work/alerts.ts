// The "new work request" alert (Build spec flow 5 step 3): a client sent a
// request to the team. Who: the company's assigned managers who may draft
// quotes; when it has none, every admin and superadmin who may
// (public.new_work_alert_recipients decides, migration 20261212106000).
// What: like every alert, it says what happened and links the request's
// team page; it never copies the client's words. Words: messages/en.json
// "newWork.alerts".
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import type { AlertContent } from "../alerts/content";
import type { RecipientDb } from "../alerts/recipients";

const t = createTranslator({ locale: "en", messages, namespace: "newWork.alerts" });

export type NewWorkAlertEvent = { type: "newWorkSubmitted"; orgId: string; requestId: string; actorId: string | null };

export async function newWorkAlertPlan(
  event: NewWorkAlertEvent, db: RecipientDb, orgName: (orgId: string) => Promise<string | null>,
): Promise<{ userId: string; alert: AlertContent }[]> {
  const { data, error } = await db.rpc("new_work_alert_recipients", { p_org: event.orgId });
  if (error) throw Object.assign(new Error("new work alert recipients"), { code: error.code ?? "db_error" });
  const ids = [...new Set(((data ?? []) as { user_id: string }[]).map((r) => r.user_id))].filter((id) => id !== event.actorId);
  if (!ids.length) return [];
  // The company name says which client it is (team alerts only).
  const org = ((await orgName(event.orgId))?.trim() || t("someClient")).slice(0, 120);
  const alert: AlertContent = {
    kind: "projects", title: t("submitted.title", { org }), body: t("submitted.body"),
    link: `/team/new-work/${event.requestId}`, orgId: event.orgId,
  };
  return ids.map((userId) => ({ userId, alert }));
}
