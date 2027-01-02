// GET /api/jobs/order-reminders: once a day, reminds customers who still owe
// the rest of an order, after its ready notice or after they cancelled it
// (src/lib/orders/life.ts). The database decides who and when.
// It also tells customers that their free care plan month ends, at least 7
// days before the first charge (src/lib/care-plans/life.ts).
// Called by Vercel Cron (vercel.json), with "Authorization: Bearer
// <CRON_SECRET>". Safe to run twice: each reminder goes out once.
// Answers: 200 { ok, sent, freeMonths } | 401 | 503 (not set up) | 500.
import { isCronRequest, jobAnswer } from "@/lib/jobs/cron-auth";
import { isBillingConfigured } from "@/lib/billing/config";
import { billingDeps } from "@/lib/billing/deps";
import { remindFreeMonths } from "@/lib/care-plans/life";
import { lifeDeps, remindUnpaid } from "@/lib/orders/life";
import { createAdminClient } from "@/lib/supabase/admin";

export async function GET(request: Request) {
  if (!isCronRequest(request)) return jobAnswer(401, { ok: false, error: "unauthorized" });
  if (!isBillingConfigured()) return jobAnswer(503, { ok: false, error: "unavailable" });
  try {
    return jobAnswer(200, { ok: true, sent: await remindUnpaid(lifeDeps(createAdminClient())), freeMonths: await remindFreeMonths(billingDeps()) });
  } catch {
    console.error("order reminders job failed");
    return jobAnswer(500, { ok: false, error: "server_error" });
  }
}
