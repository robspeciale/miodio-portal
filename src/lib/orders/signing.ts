// MioDio's own signature on an online order, and cancelling one (Rob,
// 2027-01-02). MioDio signs only after the first payment clears:
//   * by itself when "MioDio signs automatically" is on (Team settings >
//     Online orders), which waits for the legal expert's approval;
//   * otherwise the team is told, and someone presses "Sign for MioDio" on
//     the order.
// Then the signed copy, with both signatures, goes to the customer and to us.
// The database decides all of this (20270102115000_order_signing.sql).
// The outside world comes in through `deps`: tests/orders-signing.test.ts.
import "server-only";
import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterContractSigned, realAfterSignDeps } from "../agreements/after-sign";
import { alertAfter } from "../alerts/dispatch";
import { sendEmail, type Email } from "../email/resend";
import { brandedEmail } from "../email/templates/brand";

// Makes the signed copy and emails it, after the answer has gone back. (If
// this is lost, "Finish signing steps" on the proposal runs it again.)
export function finishSigned(contractId: string) {
  after(async () => {
    try {
      await afterContractSigned(contractId, realAfterSignDeps());
    } catch (e) {
      console.error("after-sign failed", e instanceof Error ? e.name : "error");
    }
  });
}

type Answer = { status: "signed" | "waiting" | "none"; contract_id?: string; order_id?: string | null; org_id?: string };

// Right after a payment cleared. `tell`: the first time only, so the team
// gets one alert. A database error fails Stripe's message, which then comes again.
export async function signPaidOrder(
  db: SupabaseClient, quoteId: string, tell: boolean,
  deps = { finish: finishSigned, alert: alertAfter },
): Promise<void> {
  const { data, error } = await db.rpc("order_paid", { p_quote: quoteId });
  if (error) throw new Error(`order_paid: ${error.code ?? "failed"}`);
  const answer = data as Answer;
  if (answer.status === "signed" && answer.contract_id) deps.finish(answer.contract_id);
  if (answer.status === "waiting" && answer.order_id && tell) {
    deps.alert({ type: "orderPlaced", orderId: answer.order_id, orgId: answer.org_id ?? null, what: "toSign" });
  }
}

export type Cancelled = { fresh: boolean; checkouts: string[]; payments: string[] };

// Gives back every payment of an order that order_cancel() just stopped.
// False: a payment page couldn't be closed or a refund didn't go through;
// running it again finishes the rest.
export async function refundOrder(
  c: Cancelled,
  deps: { closeCheckout: (id: string) => Promise<unknown>; refund: (paymentId: string) => Promise<unknown> },
): Promise<boolean> {
  // A payment page that is still open somewhere must not take money any more.
  let ok = true;
  for (const id of c.checkouts) {
    try {
      await deps.closeCheckout(id);
    } catch (e) {
      console.error("order checkout not closed", (e as { code?: string })?.code ?? (e instanceof Error ? e.name : "error"));
      ok = false;
    }
  }
  for (const id of c.payments) {
    try {
      await deps.refund(id);
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === "charge_already_refunded") continue; // done the last time
      console.error("order refund failed", code ?? (e instanceof Error ? e.name : "error"));
      ok = false;
    }
  }
  return ok;
}

// Closes a Stripe payment page. Stripe refuses to close one that is already
// closed, which is fine. Any other answer means it may still take money.
export async function closeCheckoutPage(
  sessions: { expire: (id: string) => Promise<unknown>; retrieve: (id: string) => Promise<{ status: string | null }> }, id: string,
): Promise<void> {
  try {
    await sessions.expire(id);
  } catch (e) {
    if ((await sessions.retrieve(id)).status !== "expired") throw e;
  }
}

export function cancelledEmail(o: { to: string; name: string | null; label: string; title: string; quoteId: string; refunded: boolean }): Email {
  const { html, text } = brandedEmail({
    preview: o.refunded ? "We cancelled your order and refunded everything you paid." : "We cancelled your order.",
    eyebrow: `Order ${o.label}`,
    heading: "We cancelled your order",
    greeting: o.name ? `Hi ${o.name.trim().split(/\s+/)[0]},` : "Hi,",
    paragraphs: [
      `We're sorry. We can't deliver your order as it was written, so we've cancelled it: ${o.title}.`,
      o.refunded
        ? "We've refunded everything you paid, to the same card or bank account. Banks usually take 5 to 10 business days to show it."
        : "You hadn't paid anything yet, so there is nothing to refund.",
      "You don't owe us anything. If you'd like to talk about another way to do this, reply to this email.",
    ],
  });
  return { to: o.to, html, text, subject: `We cancelled your order ${o.label}`, idempotencyKey: `order-cancelled-${o.quoteId}` };
}

export const sendCancelled = (o: Parameters<typeof cancelledEmail>[0]) => sendEmail(cancelledEmail(o));
