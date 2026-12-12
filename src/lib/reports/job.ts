// The monthly value report: building it, saving it and emailing it.
//
//   runMonthlyReports(now, deps)  the daily job (/api/jobs/value-report).
//       On the 1st of the month (or the 2nd or 3rd, to catch up after a
//       failed run), for every company: adds up last month's runs, skips a
//       company with no runs, saves the numbers in public.value_reports and
//       emails them. A report already sent is never sent again by the job,
//       so running it twice is safe.
//   buildReport(...)               the numbers for one company and month
//       (also the team's preview).
//   sendReport(...)                emails a saved report to the company's
//       people who hold results.view, through notify(), so each person's
//       "Results and reports" alert choices apply: with its email switched
//       off they get no email. The report is never held for the daily digest
//       (it is a monthly summary already).
//
// Everything outside (database, notify) comes in through ReportDeps, so the
// tests run with pretend ones (tests/value-report.test.ts). The real ones are
// in ./store.ts.
import "server-only";
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import { valueReportEmail, monthLabel } from "../email/templates/value-report";
import {
  DEFAULT_TIME_ZONE, buildReportRow, isSendDay, monthKey, monthRange, previousMonth, reportMonthAt,
  type Month, type ReportRow, type TotalsRow,
} from "./math";

export type ReportOrg = {
  id: string;
  name: string;
  hourlyRateCents: number;
  // The company's own time zone, when companies get one. Null: New York.
  timeZone: string | null;
};

export type SavedReport = { id: string; sent_at: string | null; send_count: number };

export interface ReportDeps {
  listOrgs(): Promise<ReportOrg[]>;
  getOrg(orgId: string): Promise<ReportOrg | null>;
  // Last month's runs added up per automation (public.value_report_totals).
  totals(orgId: string, from: Date, to: Date): Promise<TotalsRow[]>;
  findReport(orgId: string, month: string): Promise<SavedReport | null>;
  // Saves the numbers (insert, or replace the numbers of the same month).
  saveReport(row: ReportRow): Promise<SavedReport>;
  // Marks the first send. False when another run already marked it, so two
  // runs at once never both send.
  claimFirstSend(reportId: string, at: Date): Promise<boolean>;
  // Records a later send by the team.
  recordResend(reportId: string, at: Date, sendCount: number): Promise<void>;
  setRecipients(reportId: string, count: number): Promise<void>;
  // The company's own people who hold results.view.
  recipients(orgId: string): Promise<string[]>;
  // notify() with the report's own email (see sendReport).
  notify(userId: string, payload: { title: string; body: string; link: string; orgId: string },
    email: (to: string, notificationId: string) => import("../email/resend").Email): Promise<string | null>;
}

const t = createTranslator({ locale: "en", messages, namespace: "valueReport.alert" });

const zoneOf = (org: ReportOrg) => org.timeZone || DEFAULT_TIME_ZONE;

// The numbers for one company and month, compared with the month before.
export async function buildReport(org: ReportOrg, month: Month, deps: Pick<ReportDeps, "totals">, now = new Date()): Promise<ReportRow> {
  const zone = zoneOf(org);
  const cur = monthRange(month, zone);
  const prev = monthRange(previousMonth(month), zone);
  const [current, previous] = await Promise.all([
    deps.totals(org.id, cur.from, cur.to),
    deps.totals(org.id, prev.from, prev.to),
  ]);
  return buildReportRow({ orgId: org.id, month, timeZone: zone, hourlyRateCents: org.hourlyRateCents, current, previous, now });
}

// Emails one saved report to everyone who should get it. Returns how many
// people it went to (an alert in the portal and, unless switched off, the email).
export async function sendReport(org: ReportOrg, report: ReportRow, reportId: string, sendCount: number, deps: ReportDeps): Promise<number> {
  const people = await deps.recipients(org.id);
  const month = monthLabel(report.month);
  let reached = 0;
  for (const userId of people) {
    // The alert's title and line hold no private detail (they may be texted).
    const id = await deps.notify(
      userId,
      { title: t("title", { month }), body: t("body", { company: org.name, month }), link: "/projects", orgId: org.id },
      // The idempotency key changes with each send, so "Send again" really sends.
      (to) => valueReportEmail({ to, orgName: org.name, report, idempotencyKey: `value-report/${reportId}/${sendCount}/${userId}` }),
    );
    if (id) reached++;
  }
  await deps.setRecipients(reportId, reached);
  return reached;
}

export type JobResult = { due: boolean; sent: number; skippedNoRuns: number; alreadySent: number; failed: number };

// The daily job. Safe to run any number of times a day.
export async function runMonthlyReports(now: Date, deps: ReportDeps): Promise<JobResult> {
  const result: JobResult = { due: false, sent: 0, skippedNoRuns: 0, alreadySent: 0, failed: 0 };
  for (const org of await deps.listOrgs()) {
    const zone = zoneOf(org);
    // Each company's own calendar decides whether today is a report day.
    if (!isSendDay(now, zone)) continue;
    result.due = true;
    const month = reportMonthAt(now, zone);
    try {
      const existing = await deps.findReport(org.id, monthKey(month));
      if (existing?.sent_at) {
        result.alreadySent++;
        continue;
      }
      const report = await buildReport(org, month, deps, now);
      // No runs last month: nothing to report, nothing saved.
      if (report.runs === 0) {
        result.skippedNoRuns++;
        continue;
      }
      const saved = await deps.saveReport(report);
      if (!(await deps.claimFirstSend(saved.id, now))) {
        result.alreadySent++;
        continue;
      }
      await sendReport(org, report, saved.id, 1, deps);
      result.sent++;
    } catch {
      // One company's failure must not stop the others. No details in the
      // log: they could hold a company's numbers.
      console.error("value report failed for one company");
      result.failed++;
    }
  }
  return result;
}

// The team's "Send again" (or a first send the job missed): recomputes the
// month, so late runs are included, saves the new numbers and sends them.
// The caller has already checked the person's rights and written the audit
// entry (public.value_report_record_resend).
export async function resendReport(orgId: string, month: Month, deps: ReportDeps, now = new Date()):
  Promise<{ status: "sent"; recipients: number } | { status: "no_runs" } | { status: "not_found" }> {
  const org = await deps.getOrg(orgId);
  if (!org) return { status: "not_found" };
  const report = await buildReport(org, month, deps, now);
  if (report.runs === 0) return { status: "no_runs" };
  const saved = await deps.saveReport(report);
  const sendCount = saved.send_count + 1;
  await deps.recordResend(saved.id, now, sendCount);
  const recipients = await sendReport(org, report, saved.id, sendCount, deps);
  return { status: "sent", recipients };
}
