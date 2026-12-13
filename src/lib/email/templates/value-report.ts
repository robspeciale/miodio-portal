// The monthly value report email (Build spec, flow 7, step 5): last month's
// tasks done, hours saved and what that time was worth, one line per
// automation, and a comparison with the month before. Sent by the monthly
// job and by the team's "Send again" (src/lib/reports/job.ts).
//
// Same plain-HTML frame as every other email (./layout.ts). Automation and
// company names are escaped, so they cannot add links or markup. Only
// numbers and automation names go in: never run details or client data.
import "server-only";
import { createTranslator } from "next-intl";
import messages from "../../../../messages/en.json";
import { escapeHtml, type Email } from "../resend";
import { buttonHtml, portalUrl, renderLayout } from "./layout";
import { changePercent, hoursFrom, parseMonth, toHundredths, type ReportRow } from "../../reports/math";

const t = createTranslator({ locale: "en", messages, namespace: "valueReport.email" });

// "$1,234.56"
export const money = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
// "1,234" and "12.5"
const count = (n: number) => new Intl.NumberFormat("en-US").format(n);
const hours = (minutes: number) =>
  new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(hoursFrom(toHundredths(minutes)));

// "November 2026" for "2026-11-01".
export function monthLabel(month: string): string {
  const m = parseMonth(month);
  if (!m) return month;
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(m.year, m.month - 1, 1)));
}
function previousLabel(month: string): string {
  const m = parseMonth(month);
  if (!m) return "";
  return new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(m.year, m.month - 2, 1)));
}

// The words of the comparison line, shared by the email and the team preview.
export function comparisonLine(row: Pick<ReportRow, "month" | "value_cents" | "prev_value_cents" | "prev_minutes_saved">): string {
  const prevMonth = previousLabel(row.month);
  if (row.prev_value_cents <= 0) return t("compareNone", { month: prevMonth });
  const pct = changePercent(row.value_cents, row.prev_value_cents) ?? 0;
  const base = { month: prevMonth, hours: hours(row.prev_minutes_saved), value: money(row.prev_value_cents) };
  if (pct > 0) return t("compareUp", { ...base, percent: pct });
  if (pct < 0) return t("compareDown", { ...base, percent: -pct });
  return t("compareSame", base);
}

export type ValueReportEmailInput = {
  to: string;
  orgName: string;
  report: ReportRow;
  // Same key = same email if a send is retried (Resend keeps keys 24 hours).
  idempotencyKey: string;
};

export function valueReportEmail({ to, orgName, report, idempotencyKey }: ValueReportEmailInput): Email {
  const month = monthLabel(report.month);
  const subject = t("subject", { month, company: orgName });
  // The button opens the client's Results dashboard (the same numbers).
  const url = portalUrl("/results");
  const totals: [string, string][] = [
    [t("tasks"), count(report.tasks_done)],
    [t("hours"), hours(report.minutes_saved)],
    [t("value"), money(report.value_cents)],
  ];
  const cell = "padding:6px 8px;border-bottom:1px solid #e3e6eb;font-size:14px";
  const num = `${cell};text-align:right;white-space:nowrap`;
  const rate = money(report.hourly_rate_cents);

  const html = [
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.5">${escapeHtml(t("intro", { company: orgName, month }))}</p>`,
    // The three headline numbers.
    '<table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 16px"><tr>',
    ...totals.map(([label, value]) =>
      `<td style="padding:8px;text-align:center"><div style="font-size:22px;font-weight:700">${escapeHtml(value)}</div><div style="font-size:12px;color:#5f6673">${escapeHtml(label)}</div></td>`),
    "</tr></table>",
    `<p style="margin:0 0 16px;font-size:14px;line-height:1.5">${escapeHtml(comparisonLine(report))}</p>`,
    // One line per automation.
    '<table style="width:100%;border-collapse:collapse;margin:0 0 12px">',
    `<tr><th style="${cell};text-align:left">${escapeHtml(t("automation"))}</th><th style="${num}">${escapeHtml(t("tasks"))}</th><th style="${num}">${escapeHtml(t("hours"))}</th><th style="${num}">${escapeHtml(t("value"))}</th></tr>`,
    ...report.by_automation.map((a) =>
      `<tr><td style="${cell}">${escapeHtml(a.name)}</td><td style="${num}">${escapeHtml(count(a.tasks_done))}</td><td style="${num}">${escapeHtml(hours(a.minutes_saved))}</td><td style="${num}">${escapeHtml(money(a.value_cents))}</td></tr>`),
    "</table>",
    `<p style="margin:0;font-size:13px;color:#5f6673;line-height:1.5">${escapeHtml(t("how", { rate }))}</p>`,
    buttonHtml(t("open"), url),
  ].join("\n");

  const text = [
    t("intro", { company: orgName, month }),
    "",
    ...totals.map(([label, value]) => `${label}: ${value}`),
    "",
    comparisonLine(report),
    "",
    ...report.by_automation.map((a) =>
      `- ${a.name}: ${count(a.tasks_done)} ${t("tasks").toLowerCase()}, ${hours(a.minutes_saved)} ${t("hours").toLowerCase()}, ${money(a.value_cents)}`),
    "",
    t("how", { rate }),
    `${t("open")}: ${url}`,
  ].join("\n");

  const page = renderLayout({ heading: t("heading", { month }), html, text });
  return { to, subject, html: page.html, text: page.text, idempotencyKey };
}
