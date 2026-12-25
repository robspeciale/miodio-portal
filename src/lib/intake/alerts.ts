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

export type IntakeAlertEvent =
  | { type: "leadBrief"; orgId: string }
  // A website visitor left their name and email and is waiting to hear from
  // us. Every admin is told, because the chat may not belong to anyone yet.
  | { type: "chatContact"; sessionId: string; orgId: string | null };

export async function intakeAlertPlan(event: IntakeAlertEvent, db: RecipientDb): Promise<{ userId: string; alert: AlertContent }[]> {
  if (event.type === "chatContact") {
    const team = await db.rpc("intake_contact_team", {});
    if (team.error) throw Object.assign(new Error("chat contact recipients"), { code: team.error.code ?? "db_error" });
    return ((team.data ?? []) as { user_id: string }[]).map((r) => ({
      userId: r.user_id,
      alert: {
        kind: "projects", title: t("chatContact.title"), body: t("chatContact.body"),
        link: `/team/leads/chats/${event.sessionId}`, orgId: event.orgId ?? undefined,
      },
    }));
  }
  const { data, error } = await db.rpc("intake_brief_recipient", { p_org: event.orgId });
  if (error) throw Object.assign(new Error("brief alert recipient"), { code: error.code ?? "db_error" });
  if (typeof data !== "string") return [];
  const alert: AlertContent = {
    kind: "projects", title: t("briefReady.title"), body: t("briefReady.body"),
    link: `/team/leads/${event.orgId}`, orgId: event.orgId,
  };
  return [{ userId: data, alert }];
}
