// GET /api/jobs/referrals: once a day (Build spec flow 8, steps 3 and 6-7).
//   * Rewards whose 30-day hold ended become payable. A credit reward is
//     added to the referrer company's credits right away (plus the rule's
//     credit bonus) and comes off their next invoice. Rewards of a referral
//     held for review wait.
//   * Registered-lead reservations that ran out without a purchase end, so
//     the lead is open again.
//   * The 60-day notices about unused credit go out (after a program ended,
//     or after MioDio closed an account): src/lib/referrals/notices.ts.
// The first two are one database function, public.referral_release_rewards
// (migration 20261212109000), so a run is all or nothing.
//
// Called by Vercel Cron (vercel.json) with "Authorization: Bearer
// <CRON_SECRET>" (src/lib/jobs/cron-auth.ts). Anyone else gets 401.
// Safe to run twice: a reward is released once.
// Answers: 200 { ok: true, credited, payable, ended, notices } | 401 | 503 | 500.
import { isCronRequest, jobAnswer } from "@/lib/jobs/cron-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendCreditNotices } from "@/lib/referrals/notices";

export async function GET(request: Request) {
  if (!isCronRequest(request)) return jobAnswer(401, { ok: false, error: "unauthorized" });
  let db;
  try {
    db = createAdminClient();
  } catch {
    return jobAnswer(503, { ok: false, error: "unavailable" });
  }
  const { data, error } = await db.rpc("referral_release_rewards");
  if (error) {
    console.error("referral job failed", error.code ?? "unknown");
    return jobAnswer(500, { ok: false, error: "server_error" });
  }
  try {
    const notices = await sendCreditNotices(db);
    return jobAnswer(200, { ok: true, ...(data as Record<string, number>), notices: notices.sent });
  } catch (e) {
    console.error("credit notices failed", (e as { code?: string })?.code ?? "unknown");
    return jobAnswer(500, { ok: false, error: "server_error" });
  }
}
