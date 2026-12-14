// GET /api/jobs/release-holds: every 5 minutes, ends Strategy Session holds
// whose time ran out unpaid (flow 2, step 7), after checking in Stripe that
// the Checkout Session is not complete. A paid hold is never released: it
// is confirmed instead (and confirming is retried here if Cal.com failed).
// The work: releaseExpiredHolds in src/lib/billing/checkout.ts.
//
// Called by Vercel Cron (vercel.json) with "Authorization: Bearer
// <CRON_SECRET>" (src/lib/jobs/cron-auth.ts).
// Schedule: the Build spec asks for every 5 minutes ("*/5 * * * *"). Today
// (Vercel Hobby plan) a cron job may run only once a day, and a more
// frequent schedule makes the deployment FAIL, so vercel.json runs it daily
// ("30 8 * * *") as a safety net. On Vercel Pro, change it to "*/5 * * * *".
// Meanwhile Stripe's own checkout.session.expired event releases each
// unpaid hold on time (the Checkout Session ends when the hold does).
// Safe to run twice: a released booking is no longer held.
// Answers: 200 { ok, released, confirmed } | 401 | 503 (not set up) | 500.
import { isCronRequest, jobAnswer } from "@/lib/jobs/cron-auth";
import { isBillingConfigured } from "@/lib/billing/config";
import { billingDeps } from "@/lib/billing/deps";
import { releaseExpiredHolds } from "@/lib/billing/checkout";

export async function GET(request: Request) {
  if (!isCronRequest(request)) return jobAnswer(401, { ok: false, error: "unauthorized" });
  if (!isBillingConfigured()) return jobAnswer(503, { ok: false, error: "unavailable" });
  let deps;
  try {
    deps = billingDeps();
  } catch {
    return jobAnswer(503, { ok: false, error: "unavailable" });
  }
  try {
    const { released, confirmed } = await releaseExpiredHolds(deps);
    return jobAnswer(200, { ok: true, released, confirmed });
  } catch {
    console.error("release holds job failed");
    return jobAnswer(500, { ok: false, error: "server_error" });
  }
}
