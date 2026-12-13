// Reads for the Results dashboard: the client's own page (/results) and the
// team's copy of it for one client (/team/clients/<id>/results).
//
// Everything is read with the signed-in person's own session, so row-level
// security decides what they see: without results.view for the company the
// runs and reports simply come back empty (and the pages check
// results.view before calling this).
//
// The numbers come from the logged runs (public.value_report_totals, the
// same function the monthly email uses), worked out NOW at the company's
// CURRENT hourly rate, so late runs and a changed rate show at once. The
// list of past reports shows what was emailed, as it was emailed.
import "server-only";
import { getAuth } from "@/lib/auth/session";
import { buildReport, type ReportOrg } from "@/lib/reports/job";
import { DEFAULT_TIME_ZONE, monthKey, monthNumbers, monthRange, type Month, type ReportRow, type TotalsRow } from "@/lib/reports/math";
import { PAST_REPORTS, TREND_MONTHS, currentMonthAt, lastMonths, trendBars, type TrendBar } from "./math";

// One past report, as it was emailed.
export type PastReport = {
  month: string; tasks_done: number; minutes_saved: number; value_cents: number; hourly_rate_cents: number; sent_at: string;
};

export type ResultsData = {
  // This month so far, and the picked month (each with the month before, for
  // the comparison line). The same object twice when the picked month is
  // this month.
  current: ReportRow;
  chosen: ReportRow;
  // The last TREND_MONTHS months, oldest first, this month included.
  trend: TrendBar[];
  past: PastReport[];
};

export async function getResults(org: ReportOrg, picked: Month, now = new Date()): Promise<ResultsData> {
  const { supabase } = await getAuth();
  const zone = org.timeZone || DEFAULT_TIME_ZONE;
  const current = currentMonthAt(now, zone);

  // The runs of one time window added up per automation. Several parts of
  // the page need the same month (the trend, this month, the month before),
  // so each window is asked for once.
  const asked = new Map<string, Promise<TotalsRow[]>>();
  const totals = (orgId: string, from: Date, to: Date) => {
    const key = `${from.toISOString()}/${to.toISOString()}`;
    let rows = asked.get(key);
    if (!rows) {
      rows = (async () => {
        const { data, error } = await supabase.rpc("value_report_totals", {
          p_org: orgId, p_from: from.toISOString(), p_to: to.toISOString(),
        });
        if (error) throw new Error(`results: ${error.message}`);
        return (data ?? []) as TotalsRow[];
      })();
      asked.set(key, rows);
    }
    return rows;
  };

  const months = lastMonths(current, TREND_MONTHS);
  const sameMonth = monthKey(picked) === monthKey(current);
  const [currentRow, chosenRow, trendRows, pastRes] = await Promise.all([
    buildReport(org, current, { totals }, now),
    sameMonth ? null : buildReport(org, picked, { totals }, now),
    Promise.all(months.map((m) => {
      const { from, to } = monthRange(m, zone);
      return totals(org.id, from, to);
    })),
    // Only reports that were really emailed (sent_at set), newest first.
    supabase.from("value_reports")
      .select("month, tasks_done, minutes_saved, value_cents, hourly_rate_cents, sent_at")
      .eq("org_id", org.id).not("sent_at", "is", null)
      .order("month", { ascending: false }).limit(PAST_REPORTS),
  ]);
  if (pastRes.error) throw new Error(`results: ${pastRes.error.message}`);

  // Each trend month valued at today's rate, like the rest of the page.
  const trend = trendBars(months.map((m, i) => {
    const n = monthNumbers(trendRows[i], org.hourlyRateCents);
    return { month: monthKey(m), tasksDone: n.tasksDone, minutesHundredths: n.minutesHundredths, valueCents: n.valueCents };
  }));

  // Numbers from the database can arrive as strings (bigint, numeric).
  const past = ((pastRes.data ?? []) as Record<string, unknown>[]).map((r) => ({
    month: String(r.month),
    tasks_done: Number(r.tasks_done),
    minutes_saved: Number(r.minutes_saved),
    value_cents: Number(r.value_cents),
    hourly_rate_cents: Number(r.hourly_rate_cents),
    sent_at: String(r.sent_at),
  }));

  return { current: currentRow, chosen: chosenRow ?? currentRow, trend, past };
}
