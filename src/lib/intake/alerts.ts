// The "brief is ready" alert (Build spec flow 1 step 8): once a lead's
// brief is written, and again when their Strategy Session is confirmed.
// Who: the host of the confirmed session; until a session is confirmed, and
// when there is no booking, the owner of the lead's deal
// (public.intake_brief_recipient decides, migration 20261212105000).
// Nobody when the lead has no brief yet.
// What: like every alert, it says what happened and links the lead's page;
// it never copies the brief itself. Words: messages/en.json "intake.alerts".
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import type { AlertContent } from "../alerts/content";
import type { RecipientDb } from "../alerts/recipients";

const t = createTranslator({ locale: "en", messages, namespace: "intake.alerts" });

export type IntakeAlertEvent = { type: "leadBrief"; orgId: string };

export async function intakeAlertPlan(event: IntakeAlertEvent, db: RecipientDb): Promise<{ userId: string; alert: AlertContent }[]> {
  const { data, error } = await db.rpc("intake_brief_recipient", { p_org: event.orgId });
  if (error) throw Object.assign(new Error("brief alert recipient"), { code: error.code ?? "db_error" });
  if (typeof data !== "string") return [];
  const alert: AlertContent = {
    kind: "projects", title: t("briefReady.title"), body: t("briefReady.body"),
    link: `/team/leads/${event.orgId}`, orgId: event.orgId,
  };
  return [{ userId: data, alert }];
}
