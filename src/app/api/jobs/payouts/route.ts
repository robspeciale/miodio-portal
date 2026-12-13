// GET /api/jobs/payouts: once a day, after the referral job (vercel.json:
// referrals at 09:00 UTC turns held rewards payable; this runs at 09:30).
// On the 1st of the month (2nd and 3rd catch up) it builds the month's
// payout run and emails the monthly statements; every day it sends the
// payouts that are approved, when Stripe Global Payouts is switched on.
// The work: runPayoutJob in src/lib/payouts/run.ts. Safe to run twice.
//
// Called by Vercel Cron with "Authorization: Bearer <CRON_SECRET>"
// (src/lib/jobs/cron-auth.ts). Anyone else gets 401.
// Answers: 200 { ok, built, payouts, waiting, skipped, failed, sent,
// sendFailed, statements, switchedOn } | 401 | 503 (server key missing) | 500.
import { isCronRequest, jobAnswer } from "@/lib/jobs/cron-auth";
import { runPayoutJob } from "@/lib/payouts/run";
import { payoutDeps } from "@/lib/payouts/store";

export async function GET(request: Request) {
  if (!isCronRequest(request)) return jobAnswer(401, { ok: false, error: "unauthorized" });
  let deps;
  try {
    deps = payoutDeps();
  } catch {
    return jobAnswer(503, { ok: false, error: "unavailable" });
  }
  try {
    return jobAnswer(200, { ok: true, ...(await runPayoutJob(new Date(), deps)) });
  } catch (error) {
    console.error("payout job failed", (error as { code?: string })?.code ?? "unknown");
    return jobAnswer(500, { ok: false, error: "server_error" });
  }
}
