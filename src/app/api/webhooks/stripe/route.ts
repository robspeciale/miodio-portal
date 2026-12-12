// POST /api/webhooks/stripe: Stripe tells us about payments.
//
// Set up in Stripe (Developers > Webhooks > Add endpoint):
//   URL:     https://app.miodiollc.com/api/webhooks/stripe
//   Events:  the list in HANDLED_EVENTS (src/lib/billing/webhook.ts):
//            checkout.session.completed / expired, invoice.finalized / paid /
//            payment_failed / voided / marked_uncollectible / updated,
//            payment_intent.succeeded / processing / payment_failed,
//            refund.created / updated, charge.dispute.created / closed,
//            customer.subscription.created / updated / deleted,
//            payment_method.attached / detached
//   Secret:  the endpoint's signing secret ("whsec_..."), saved on Vercel
//            as STRIPE_WEBHOOK_SECRET.
//
// The work is in processWebhook (src/lib/billing/webhook.ts): signature
// first, each event processed once (private.stripe_events), then mirrored.
// Answers: 200 { ok } (also for repeats and events we do not use), 400 for
// a bad signature, 409 while the same event is being handled, 413 when too
// big, 500 on a server error (Stripe retries), 503 when billing is not set up.
import { readCapped } from "@/lib/capture/public-route";
import { isBillingConfigured } from "@/lib/billing/config";
import { billingDeps } from "@/lib/billing/deps";
import { processWebhook } from "@/lib/billing/webhook";

const answer = (status: number, body: object) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request) {
  if (!isBillingConfigured()) return answer(503, { ok: false, error: "not_configured" });
  // The raw text exactly as sent: the signature is over these bytes.
  const raw = await readCapped(request, 512 * 1024);
  if (raw === null) return answer(413, { ok: false, error: "payload_too_large" });
  let deps;
  try {
    deps = billingDeps();
  } catch {
    return answer(503, { ok: false, error: "not_configured" });
  }
  const result = await processWebhook(raw, request.headers.get("stripe-signature"), process.env.STRIPE_WEBHOOK_SECRET, deps);
  return answer(result.status, result.body);
}
