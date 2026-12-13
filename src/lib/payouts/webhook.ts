// The Stripe Global Payouts webhook's work (POST /api/webhooks/stripe-payouts).
// Webhook rules (Build spec "Webhook rules"): check the signature before
// reading anything, process each event once (private.stripe_events, the
// same table as the billing webhook), answer fast.
//
//   outbound payment posted    -> the payout is paid; its rewards are paid
//   outbound payment failed /
//   returned                   -> the payout failed; its rewards are payable
//                                 again and the team is alerted (step 10)
//   recipient capability       -> the referrer's bank account is ready (or not)
//
// Everything outside comes in through WebhookDeps (tests use pretend ones).
import "server-only";
import type { AlertEvent } from "../alerts/dispatch";
import type { PayoutProvider } from "./provider";

export type WebhookDeps = {
  provider: Pick<PayoutProvider, "parseEvent">;
  claim(eventId: string, type: string): Promise<"process" | "duplicate" | "busy">;
  finish(eventId: string, error: string | null): Promise<void>;
  markResult(stripePayoutId: string, result: "paid" | "failed" | "returned", reason: string | null):
    Promise<{ referrer_id: string; status: string; changed: boolean } | null>;
  recipientStatus(recipientId: string, status: "pending" | "ready"): Promise<void>;
  alert(event: AlertEvent): void;
};

export type WebhookAnswer = { status: number; body: { ok: boolean; error?: string } };

export async function processPayoutWebhook(raw: string, signature: string | null, deps: WebhookDeps): Promise<WebhookAnswer> {
  let event;
  try {
    event = await deps.provider.parseEvent(raw, signature);
  } catch {
    return { status: 400, body: { ok: false, error: "bad_signature" } };
  }
  const claim = await deps.claim(event.eventId, event.type);
  if (claim === "duplicate") return { status: 200, body: { ok: true } };
  if (claim === "busy") return { status: 409, body: { ok: false, error: "busy" } };
  try {
    if (event.kind === "payout") {
      const r = await deps.markResult(event.stripePayoutId, event.result, event.reason);
      if (r?.changed && r.status === "failed") deps.alert({ type: "payoutFailed" });
    } else if (event.kind === "recipient") {
      await deps.recipientStatus(event.recipientId, event.ready ? "ready" : "pending");
    }
    await deps.finish(event.eventId, null);
    return { status: 200, body: { ok: true } };
  } catch (error) {
    const code = (error as { code?: string })?.code ?? "error";
    await deps.finish(event.eventId, code).catch(() => undefined);
    console.error("payout webhook failed", code);
    return { status: 500, body: { ok: false, error: "server_error" } };
  }
}
