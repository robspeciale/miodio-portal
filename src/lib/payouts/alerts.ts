// The partner and payout alerts (Build spec flow 8, step 17): who hears
// about each event and what it says. Words: messages/en.json
// "partners.alerts". They go through the general alert sender
// (src/lib/alerts/dispatch.ts), so each person gets them in the portal and
// by email (or push / text) as they chose. Like every alert: say WHAT
// happened and link the page; never an amount or details of a client.
//
//   partnerReferralJoined  a partner's referral created their account: the partner
//   partnerRewardEarned    a partner's referred client paid: the partner
//   payoutSent             a payout left for the bank: the partner, or the
//                          client company's people who share the link
//   partnerApplied         someone applied: team members with affiliates.manage
//   payoutsWaiting         the monthly run left payouts waiting: superadmins
//                          (payouts.approve)
//   payoutFailed           Stripe reported a failed or returned payout:
//                          payouts.approve and affiliates.manage
//   codeRequest            someone asked that a code is never reused:
//                          affiliates.manage
//   accountClosing         someone confirmed closing their account:
//                          affiliates.manage
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import type { AlertContent } from "../alerts/content";
import type { RecipientDb } from "../alerts/recipients";

const t = createTranslator({ locale: "en", messages, namespace: "partners.alerts" });

export type PartnerAlertEvent =
  | { type: "partnerReferralJoined"; referrerId: string }
  | { type: "partnerRewardEarned"; referrerId: string }
  | { type: "payoutSent"; referrerId: string }
  | { type: "partnerApplied" }
  | { type: "payoutsWaiting" }
  | { type: "payoutFailed" }
  | { type: "accountClosing" }
  | { type: "codeRequest" };

async function rpc<T>(db: RecipientDb, fn: string, args: Record<string, unknown>): Promise<T[]> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw Object.assign(new Error("partner alert recipients"), { code: error.code ?? "db_error" });
  return (data ?? []) as T[];
}

// Team members who hold one of these keys (no one twice).
async function team(db: RecipientDb, perms: string[]): Promise<string[]> {
  const ids = new Set<string>();
  for (const p of perms) for (const r of await rpc<{ user_id: string }>(db, "partner_alert_team", { p_perm: p })) ids.add(r.user_id);
  return [...ids];
}

export async function partnerAlertPlan(event: PartnerAlertEvent, db: RecipientDb): Promise<{ userId: string; alert: AlertContent }[]> {
  const toTeam = async (perms: string[], key: "applied" | "waiting" | "failed" | "closing" | "codeRequest", link: string) => {
    const alert: AlertContent = { kind: "projects", title: t(`${key}.title`), body: t(`${key}.body`), link };
    return (await team(db, perms)).map((userId) => ({ userId, alert }));
  };
  switch (event.type) {
    case "partnerApplied":
      return toTeam(["affiliates.manage"], "applied", "/team/affiliates/partners");
    case "payoutsWaiting":
      return toTeam(["payouts.approve"], "waiting", "/team/affiliates/payouts");
    case "payoutFailed":
      return toTeam(["payouts.approve", "affiliates.manage"], "failed", "/team/affiliates/payouts");
    case "accountClosing":
      return toTeam(["affiliates.manage"], "closing", "/team/affiliates/program");
    case "codeRequest":
      return toTeam(["affiliates.manage"], "codeRequest", "/team/affiliates/program");
    default: {
      const key = event.type === "partnerReferralJoined" ? "joined" : event.type === "partnerRewardEarned" ? "earned" : "sent";
      const people = await rpc<{ user_id: string; org_id: string | null; link: string }>(db, "referrer_alert_people", { p_referrer: event.referrerId });
      const seen = new Set<string>();
      return people.filter((p) => p.user_id && !seen.has(p.user_id) && seen.add(p.user_id)).map((p) => ({
        userId: p.user_id,
        alert: { kind: "billing", title: t(`${key}.title`), body: t(`${key}.body`), link: p.link, orgId: p.org_id ?? undefined },
      }));
    }
  }
}
