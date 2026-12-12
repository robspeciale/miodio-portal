// The referral alerts (Build spec flow 8, step 17): who hears about each
// event, and what it says. Words: messages/en.json "referrals.alerts".
// They go through the general alert sender (src/lib/alerts/dispatch.ts), so
// each person gets them in the portal and by email (or push / text) as they
// chose. Like every alert: say WHAT happened and link the page; never an
// amount, a name or contact details of the referred person.
//
//   referralJoined         someone the company referred created their
//                          account: the referrer company's people who hold
//                          referrals.share
//   referralRewardEarned   a referred client paid and a reward was earned:
//                          the same people
//   referralLeadRegistered a referrer registered a lead by hand: the team
//                          members who review it (affiliates.manage)
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import type { AlertContent } from "../alerts/content";
import type { RecipientDb } from "../alerts/recipients";

const t = createTranslator({ locale: "en", messages, namespace: "referrals.alerts" });

export type ReferralAlertEvent =
  | { type: "referralJoined"; referrerOrgId: string }
  | { type: "referralRewardEarned"; referrerOrgId: string }
  | { type: "referralLeadRegistered" };

async function rpc(db: RecipientDb, fn: string, args: Record<string, unknown>): Promise<{ user_id: string }[]> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw Object.assign(new Error("referral alert recipients"), { code: error.code ?? "db_error" });
  return (data ?? []) as { user_id: string }[];
}

const unique = (rows: { user_id: string }[]) => [...new Set(rows.map((r) => r.user_id).filter(Boolean))];

export async function referralAlertPlan(event: ReferralAlertEvent, db: RecipientDb): Promise<{ userId: string; alert: AlertContent }[]> {
  if (event.type === "referralLeadRegistered") {
    const alert: AlertContent = { kind: "projects", title: t("registered.title"), body: t("registered.body"), link: "/team/affiliates" };
    return unique(await rpc(db, "referral_alert_team", {})).map((userId) => ({ userId, alert }));
  }
  const key = event.type === "referralJoined" ? "joined" : "earned";
  const alert: AlertContent = {
    kind: "billing", title: t(`${key}.title`), body: t(`${key}.body`), link: "/refer", orgId: event.referrerOrgId,
  };
  const people = await rpc(db, "alert_audience", { p_org: event.referrerOrgId, p_audience: "client", p_perms: ["referrals.share"] });
  return unique(people).map((userId) => ({ userId, alert }));
}
