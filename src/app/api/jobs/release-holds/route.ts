// GET /api/jobs/release-holds: every 5 minutes, ends Strategy Session holds
// whose time ran out unpaid (flow 2, step 7), after checking in Stripe that
// the Checkout Session is not complete. A paid hold is never released: it
// is confirmed instead (and confirming is retried here if Cal.com failed).
// The work: releaseExpiredHolds in src/lib/billing/checkout.ts.
//
// Called by Vercel with "Authorization: Bearer <CRON_SECRET>"
// (src/lib/jobs/cron-auth.ts), from "schedules" in vercel.json, like the
// calendar job: the older "crons" may run only once a day on the Hobby plan.
// Stripe's own checkout.session.expired event usually releases an unpaid hold
// first; this job covers a hold that never got a payment page, or a lost event.
// Safe to run twice: a released booking is no longer held.
// It also reminds who paid for a session by bank and has not picked a time
// after 3 days (src/lib/session-orders/pay.ts).
// And it finishes the signed copies that did not go out yet (session-orders/sign.ts).
// And it tries the refund of a cancelled order again (orders/life.ts).
// Answers: 200 { ok, released, confirmed, reminded, signed, settled } | 401 | 503 (not set up) | 500.
import { isCronRequest, jobAnswer } from "@/lib/jobs/cron-auth";
import { isBillingConfigured } from "@/lib/billing/config";
import { billingDeps } from "@/lib/billing/deps";
import { releaseExpiredHolds } from "@/lib/billing/checkout";
import { remindUnbooked } from "@/lib/session-orders/pay";
import { finishUnsent } from "@/lib/session-orders/sign";
import { lifeDeps, settleCancels } from "@/lib/orders/life";
import { createAdminClient } from "@/lib/supabase/admin";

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
    const reminded = await remindUnbooked(deps);
    const signed = await finishUnsent(deps);
    const settled = await settleCancels(lifeDeps(createAdminClient()));
    return jobAnswer(200, { ok: true, released, confirmed, reminded, signed, settled });
  } catch {
    console.error("release holds job failed");
    return jobAnswer(500, { ok: false, error: "server_error" });
  }
}
