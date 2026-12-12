// The database side of the monthly value report: small reads and writes
// with the server's secret key (the job runs with no signed-in person, and
// value_reports is "Write: Server"). Kept apart from job.ts so the rules
// there can be tested with pretend ones (tests/value-report.test.ts).
import "server-only";
import { createAdminClient } from "../supabase/admin";
import { notify } from "../notifications/notify";
import { supabaseStore } from "../notifications/store";
import type { ReportDeps, ReportOrg, SavedReport } from "./job";
import type { TotalsRow } from "./math";

// Stops on any database error, so a failure is never mistaken for "nothing there".
function check<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error || r.data === null) throw new Error(`value report: ${r.error?.message ?? "no data"}`);
  return r.data;
}

type OrgRow = { id: string; name: string; hourly_rate_cents: number };
const toOrg = (o: OrgRow): ReportOrg => ({ id: o.id, name: o.name, hourlyRateCents: o.hourly_rate_cents, timeZone: null });
const SAVED = "id, sent_at, send_count";

export function reportDeps(): ReportDeps {
  const db = createAdminClient();
  const notifyStore = supabaseStore();
  return {
    async listOrgs() {
      // Leads have no automations; companies whose work ended still get the
      // report for a month they had runs in.
      const rows = check(await db.from("organizations").select("id, name, hourly_rate_cents").neq("status", "lead")) as OrgRow[];
      return rows.map(toOrg);
    },
    async getOrg(orgId) {
      const { data, error } = await db.from("organizations").select("id, name, hourly_rate_cents").eq("id", orgId).maybeSingle();
      if (error) throw new Error(`value report: ${error.message}`);
      return data ? toOrg(data as OrgRow) : null;
    },
    async totals(orgId, from, to) {
      return check(await db.rpc("value_report_totals", { p_org: orgId, p_from: from.toISOString(), p_to: to.toISOString() })) as TotalsRow[];
    },
    async findReport(orgId, month) {
      const { data, error } = await db.from("value_reports").select(SAVED).eq("org_id", orgId).eq("month", month).maybeSingle();
      if (error) throw new Error(`value report: ${error.message}`);
      return data as SavedReport | null;
    },
    async saveReport(row) {
      return check(await db.from("value_reports").upsert(row, { onConflict: "org_id,month" }).select(SAVED).single()) as SavedReport;
    },
    async claimFirstSend(reportId, at) {
      // Only the run that changes sent_at from empty sends.
      const rows = check(await db.from("value_reports")
        .update({ sent_at: at.toISOString(), last_sent_at: at.toISOString(), send_count: 1 })
        .eq("id", reportId).is("sent_at", null).select("id")) as { id: string }[];
      return rows.length === 1;
    },
    async recordResend(reportId, at, sendCount) {
      const current = await db.from("value_reports").select("sent_at").eq("id", reportId).single();
      const sentAt = (current.data as { sent_at: string | null } | null)?.sent_at ?? at.toISOString();
      const { error } = await db.from("value_reports")
        .update({ sent_at: sentAt, last_sent_at: at.toISOString(), send_count: sendCount }).eq("id", reportId);
      if (error) throw new Error(`value report: ${error.message}`);
    },
    async setRecipients(reportId, count) {
      const { error } = await db.from("value_reports").update({ last_recipients: count }).eq("id", reportId);
      if (error) throw new Error(`value report: ${error.message}`);
    },
    async recipients(orgId) {
      // The company's own people (not its managers) who hold results.view,
      // through the same database function every other alert uses.
      const rows = check(await db.rpc("alert_audience", { p_org: orgId, p_audience: "client", p_perms: ["results.view"] })) as
        { user_id: string }[];
      return [...new Set(rows.map((r) => r.user_id))];
    },
    notify: (userId, payload, email) => notify(userId, "results", payload, notifyStore, { email, instant: true }),
  };
}
