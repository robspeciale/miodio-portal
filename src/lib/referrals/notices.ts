// The 60-day notices about unused credit (program terms: partner 6.8 and
// 11.3, customer 6.5 and 10.3). Sent by the daily referral job after a
// program ended, or after MioDio closed an account for a reason other than
// fraud or a breach.
//
// The credit's last day is set only AFTER the email really left: no email,
// no deadline. A notice that could not be sent is tried again the next day.
import "server-only";
import { createTranslator } from "next-intl";
import type { SupabaseClient } from "@supabase/supabase-js";
import messages from "../../../messages/en.json";
import { escapeHtml, sendEmail, type Email, type SendResult } from "../email/resend";
import { buttonHtml, portalUrl, renderLayout } from "../email/templates/layout";

const t = createTranslator({ locale: "en", messages, namespace: "referrals.notice" });

type Due = { org_id: string; cause: "program_end" | "account_closed"; credit_ids: string[]; balance_cents: number; emails: string[] };

// 61 days: always at least the 60 promised, whatever the time zone.
const NOTICE_DAYS = 61;

export function noticeEmail(input: { to: string; cause: Due["cause"]; cents: number; endsAt: Date; idempotencyKey: string }): Email {
  const amount = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(input.cents / 100);
  const date = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "America/New_York" }).format(input.endsAt);
  const lines = [t(input.cause === "program_end" ? "programEnd" : "accountClosed"), t("balance", { amount, date }), t("after", { date })];
  const url = portalUrl("/billing");
  const page = renderLayout({
    heading: t("heading"),
    html: lines.map((l) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.5">${escapeHtml(l)}</p>`).join("\n") + buttonHtml(t("open"), url),
    text: [...lines, "", `${t("open")}: ${url}`].join("\n"),
  });
  return { to: input.to, subject: t("subject", { date }), html: page.html, text: page.text, idempotencyKey: input.idempotencyKey };
}

export async function sendCreditNotices(
  db: SupabaseClient, now = new Date(), send: (email: Email) => Promise<SendResult> = sendEmail,
): Promise<{ sent: number; waiting: number }> {
  const { data, error } = await db.rpc("credit_notices_due");
  if (error) throw Object.assign(new Error("credit notices"), { code: error.code });
  const out = { sent: 0, waiting: 0 };
  const endsAt = new Date(now.getTime() + NOTICE_DAYS * 86_400_000);
  for (const due of (data ?? []) as Due[]) {
    const answers = [];
    for (const to of due.emails) {
      answers.push(await send(noticeEmail({
        to, cause: due.cause, cents: Number(due.balance_cents), endsAt,
        idempotencyKey: `credit-notice/${due.org_id}/${due.cause}/${now.toISOString().slice(0, 10)}/${to}`,
      })));
    }
    if (!answers.some((a) => a.status === "sent")) {
      // Nobody could be told (no Owner email, or email is down): no deadline.
      console.error("credit notice not sent", due.cause);
      out.waiting++;
      continue;
    }
    const { error: saved } = await db.rpc("credit_notice_sent", { p_credits: due.credit_ids, p_ends_at: endsAt.toISOString() });
    if (saved) throw Object.assign(new Error("credit notice"), { code: saved.code });
    out.sent++;
  }
  return out;
}
