// POST /api/webhooks/stripe-payouts: Stripe Global Payouts tells us what
// happened to a payout, or that a referrer's bank account is ready.
//
// Set up in Stripe (Workbench > Event destinations, "thin" events) once the
// financial account is switched on:
//   URL:     https://app.miodiollc.com/api/webhooks/stripe-payouts
//   Events:  v2.money_management.outbound_payment.posted / .failed / .returned,
//            v2.core.account[configuration.recipient].capability_status_updated
//   Secret:  saved on Vercel as STRIPE_PAYOUTS_WEBHOOK_SECRET.
// The work: processPayoutWebhook (src/lib/payouts/webhook.ts).
// Answers: 200 (also for repeats and events we do not use), 400 bad
// signature, 409 while the same event is handled, 413 too big, 500 server
// error (Stripe retries), 503 while payouts are not switched on.
import { readCapped } from "@/lib/capture/public-route";
import { isPayoutsConfigured, stripePayoutProvider } from "@/lib/payouts/provider";
import { processPayoutWebhook } from "@/lib/payouts/webhook";
import { createAdminClient } from "@/lib/supabase/admin";
import { alertAfter } from "@/lib/alerts/dispatch";

const answer = (status: number, body: object) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request) {
  if (!isPayoutsConfigured()) return answer(503, { ok: false, error: "not_configured" });
  const raw = await readCapped(request, 256 * 1024);
  if (raw === null) return answer(413, { ok: false, error: "payload_too_large" });
  let db;
  try {
    db = createAdminClient();
  } catch {
    return answer(503, { ok: false, error: "not_configured" });
  }
  // Each database step throws its short error code only.
  const call = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await db.rpc(fn, args);
    if (error) throw Object.assign(new Error("payout webhook"), { code: error.code ?? "db_error" });
    return data;
  };
  const result = await processPayoutWebhook(raw, request.headers.get("stripe-signature"), {
    provider: stripePayoutProvider(),
    claim: async (id, type) => (await call("billing_claim_stripe_event", { p_id: id, p_type: type })) as "process" | "duplicate" | "busy",
    finish: async (id, error) => { await call("billing_finish_stripe_event", { p_id: id, p_error: error }); },
    markResult: async (stripeId, result, reason) =>
      (await call("payout_mark_result", { p_stripe_id: stripeId, p_result: result, p_reason: reason })) as
        { referrer_id: string; status: string; changed: boolean } | null,
    recipientStatus: async (recipient, status) => { await call("referrer_recipient_status", { p_recipient: recipient, p_status: status }); },
    alert: alertAfter,
  });
  return answer(result.status, result.body);
}
