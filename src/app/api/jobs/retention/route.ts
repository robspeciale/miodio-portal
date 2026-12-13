// GET /api/jobs/retention: once a day, the data-retention run (warnings 30
// days ahead, deletions that are due, rows past their period, old export
// files). The work is in src/lib/retention/job.ts; the database checks
// every date itself (migration 20261213104000).
//
// Called by Vercel Cron (vercel.json), with "Authorization: Bearer
// <CRON_SECRET>" (src/lib/jobs/cron-auth.ts). Anyone else gets 401.
// Safe to run twice: a second run finds nothing left to do.
// Answers: 200 { ok, status, notices, counts } | 401 | 503 (server key missing).
// A run with errors still answers 200: its errors are in retention_runs and
// on the Data retention screen, and three failures in a row alert the
// superadmins.
import { isCronRequest, jobAnswer } from "@/lib/jobs/cron-auth";
import { retentionDeps } from "@/lib/retention/deps";
import { runRetention } from "@/lib/retention/job";

export async function GET(request: Request) {
  if (!isCronRequest(request)) return jobAnswer(401, { ok: false, error: "unauthorized" });
  let deps;
  try {
    deps = retentionDeps();
  } catch {
    return jobAnswer(503, { ok: false, error: "unavailable" });
  }
  const summary = await runRetention(deps, { trigger: "cron" });
  if (summary.status === "failed") console.error("retention run failed", summary.errors.map((e) => `${e.step}:${e.code}`).join(","));
  return jobAnswer(200, { ok: summary.status !== "failed", status: summary.status, notices: summary.notices, counts: summary.counts });
}
