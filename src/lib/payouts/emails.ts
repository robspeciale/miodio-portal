// The two partner/payout emails (Build spec flow 8, step 17):
//   statementEmail  the monthly statement on the 1st: last month's rewards,
//                   credit and cash, what is still on hold or payable, and
//                   this month's payout. Numbers only: never a client's name
//                   or anything about their business.
//   approvedEmail   "you are a partner": the code and how to sign in.
// Same plain-HTML frame as every other email (src/lib/email/templates/layout.ts);
// every value is escaped there or here.
import "server-only";
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import { escapeHtml, type Email } from "../email/resend";
import { buttonHtml, portalUrl, renderLayout } from "../email/templates/layout";

const t = createTranslator({ locale: "en", messages, namespace: "partners.email" });

const money = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

// "November 2026" for the statement period's first day.
export function monthName(from: Date): string {
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(from);
}

// The numbers of one statement (public.referrer_statement).
export type StatementNumbers = {
  earned_cents: number; credited_cents: number; cash_paid_cents: number; pending_cents: number;
  payable_cents: number; payout_cents: number | null; payout_status: string | null;
  reward_form: "credit" | "cash"; w9_on_file: boolean;
};

export function statementEmail(input: { to: string; month: string; link: string; numbers: StatementNumbers; idempotencyKey: string }): Email {
  const { numbers: s, month } = input;
  const url = portalUrl(input.link);
  const rows: [string, string][] = [
    [t("earned"), money(s.earned_cents)],
    [t("credited"), money(s.credited_cents)],
    [t("cashPaid"), money(s.cash_paid_cents)],
    [t("pending"), money(s.pending_cents)],
    [t("payable"), money(s.payable_cents)],
    [t("payout"), s.payout_cents ? money(s.payout_cents) : t("payoutNone")],
  ];
  const needW9 = s.reward_form === "cash" && !s.w9_on_file;
  const cell = "padding:6px 8px;border-bottom:1px solid #e3e6eb;font-size:14px";
  const html = [
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.5">${escapeHtml(t("statementIntro", { month }))}</p>`,
    '<table style="width:100%;border-collapse:collapse;margin:0 0 12px">',
    ...rows.map(([label, value]) => `<tr><td style="${cell}">${escapeHtml(label)}</td><td style="${cell};text-align:right">${escapeHtml(value)}</td></tr>`),
    "</table>",
    needW9 ? `<p style="margin:0;font-size:14px;color:#b45309">${escapeHtml(t("needW9"))}</p>` : "",
    buttonHtml(t("open"), url),
  ].join("\n");
  const text = [
    t("statementIntro", { month }), "",
    ...rows.map(([label, value]) => `${label}: ${value}`),
    ...(needW9 ? ["", t("needW9")] : []),
    "", `${t("open")}: ${url}`,
  ].join("\n");
  const page = renderLayout({ heading: t("statementHeading", { month }), html, text });
  return { to: input.to, subject: t("statementSubject", { month }), html: page.html, text: page.text, idempotencyKey: input.idempotencyKey };
}

export function approvedEmail(input: { to: string; code: string; idempotencyKey: string }): Email {
  const url = portalUrl("/partner");
  const body = t("approvedBody", { code: input.code });
  const page = renderLayout({
    heading: t("approvedHeading"),
    html: `<p style="margin:0 0 16px;font-size:15px;line-height:1.5">${escapeHtml(body)}</p>${buttonHtml(t("approvedOpen"), url)}`,
    text: `${body}\n\n${t("approvedOpen")}: ${url}`,
  });
  return { to: input.to, subject: t("approvedSubject"), html: page.html, text: page.text, idempotencyKey: input.idempotencyKey };
}
