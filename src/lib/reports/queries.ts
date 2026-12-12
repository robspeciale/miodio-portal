// Reads for the team's value report preview (/team/clients/<id>/report) and
// the hourly rate on the client's Settings > Alerts page. Everything is read
// with the signed-in person's own session, so row-level security decides
// what they see: a person without results.view gets no runs and no reports.
import "server-only";
import { cache } from "react";
import { getAuth } from "@/lib/auth/session";
import { buildReport, type ReportOrg } from "./job";
import type { Month, ReportRow, TotalsRow } from "./math";

export type SavedReportInfo = {
  sent_at: string | null; last_sent_at: string | null; send_count: number; last_recipients: number; value_cents: number;
};

// The company as the report needs it, or null when the person cannot read it.
export const getReportOrg = cache(async (orgId: string): Promise<ReportOrg | null> => {
  const { supabase } = await getAuth();
  const { data } = await supabase.from("organizations").select("id, name, hourly_rate_cents").eq("id", orgId).maybeSingle();
  const row = data as { id: string; name: string; hourly_rate_cents: number } | null;
  return row ? { id: row.id, name: row.name, hourlyRateCents: row.hourly_rate_cents, timeZone: null } : null;
});

// The month's numbers, worked out now (the preview), and what was saved and
// sent for that month, if anything.
export async function previewReport(org: ReportOrg, month: Month, monthKey: string):
  Promise<{ report: ReportRow; saved: SavedReportInfo | null }> {
  const { supabase } = await getAuth();
  const totals = async (orgId: string, from: Date, to: Date) => {
    const { data, error } = await supabase.rpc("value_report_totals", { p_org: orgId, p_from: from.toISOString(), p_to: to.toISOString() });
    if (error) throw new Error(`value report: ${error.message}`);
    return (data ?? []) as TotalsRow[];
  };
  const [report, savedRes] = await Promise.all([
    buildReport(org, month, { totals }),
    supabase.from("value_reports").select("sent_at, last_sent_at, send_count, last_recipients, value_cents")
      .eq("org_id", org.id).eq("month", monthKey).maybeSingle(),
  ]);
  return { report, saved: (savedRes.data as SavedReportInfo | null) ?? null };
}
