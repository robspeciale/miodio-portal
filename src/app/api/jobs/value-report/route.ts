// GET /api/jobs/value-report: once a day, emails last month's value report
// to each client company on the 1st of the month (Build spec, flow 7). The
// 2nd and 3rd catch up if the 1st's run failed. A report already sent is
// never sent again, so running this twice is safe. Companies with no runs
// last month get nothing. The work: runMonthlyReports in src/lib/reports/job.ts.
//
// Called by Vercel Cron (vercel.json, daily at 14:00 UTC, which is 9 or 10
// AM in New York, the zone months are counted in), with "Authorization:
// Bearer <CRON_SECRET>" (src/lib/jobs/cron-auth.ts). Anyone else gets 401.
// Answers: 200 { ok, due, sent, skippedNoRuns, alreadySent, failed } | 401 |
// 503 (server key missing) | 500.
import { isCronRequest, jobAnswer } from "@/lib/jobs/cron-auth";
import { runMonthlyReports } from "@/lib/reports/job";
import { reportDeps } from "@/lib/reports/store";

export async function GET(request: Request) {
  if (!isCronRequest(request)) return jobAnswer(401, { ok: false, error: "unauthorized" });
  let deps;
  try {
    deps = reportDeps();
  } catch {
    return jobAnswer(503, { ok: false, error: "unavailable" });
  }
  try {
    const result = await runMonthlyReports(new Date(), deps);
    return jobAnswer(200, { ok: true, ...result });
  } catch {
    console.error("value report job failed");
    return jobAnswer(500, { ok: false, error: "server_error" });
  }
}
