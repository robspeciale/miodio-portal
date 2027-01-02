// What a customer hears about the payment of an order they placed online:
// while a bank payment clears, when it didn't go through, and (added to the
// "payment received" email) what happens next. Ordinary proposals, made by
// the team, keep their own emails only.
// The outside world comes in through `deps`: tests/orders-after.test.ts.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminLinkReader, openProposalLink } from "../agreements/proposal-issue";
import { sendEmail, type Email } from "../email/resend";
import { brandedEmail } from "../email/templates/brand";
import { portalUrl } from "../email/templates/layout";

export type PlacedOrder = {
  label: string; // "MD-1001"
  title: string; email: string; name: string | null;
  timeline: string[]; // when it will be ready, as written in their agreement
  link: string | null; // their page to sign and pay
};

// The free call stays open to everyone, also to who skipped it.
export const callOffer = () => ({
  text: "Want to talk it through with us first?", linkLabel: "Book your free Clarity Call", url: portalUrl("/book"),
});

// "What happens next", for the payment received email.
export const nextSteps = (o: Pick<PlacedOrder, "timeline">): string[] => [
  "What happens next: the team checks your order, then gets in touch to plan it with you. Building takes time, and we'll keep you posted along the way.",
  ...o.timeline,
];

export function bankEmail(o: PlacedOrder, status: "processing" | "failed", checkoutId: string): Email {
  const waiting = status === "processing";
  const { html, text } = brandedEmail({
    preview: waiting ? "Your bank payment is on its way." : "Your bank payment didn't go through.",
    eyebrow: `Order ${o.label}`,
    heading: waiting ? "Your bank payment is on its way" : "Your bank payment didn't go through",
    greeting: o.name ? `Hi ${o.name.trim().split(/\s+/)[0]},` : "Hi,",
    paragraphs: waiting
      ? [`Thank you for your order: ${o.title}.`,
        "Bank payments take up to 4 business days to clear. We'll email you as soon as yours does, and start the work you've ordered then. There's nothing else you need to do."]
      : [`Your bank couldn't complete the payment for your order: ${o.title}. Nothing was charged, and your order is still here.`,
        "You can try again with your bank, or pay by card to have us start sooner."],
    ...(!waiting && o.link ? { button: { label: "Try again", url: o.link } } : {}),
    ...(waiting ? { alternative: callOffer() } : {}),
    notes: !waiting && o.link ? ["This link is just for you. Please don't forward it."] : [],
  });
  return {
    to: o.email, html, text,
    subject: waiting ? `Your bank payment for order ${o.label} is on its way` : `Your bank payment for order ${o.label} didn't go through`,
    idempotencyKey: `order-bank-${status}-${checkoutId}`,
  };
}

// The order behind an agreement. Null: this agreement is not an online order.
export async function loadPlacedOrder(db: SupabaseClient, quoteId: string): Promise<PlacedOrder | null> {
  const { data, error } = await db.from("quotes").select("source, title, proposal_number, timeline, signer_email, signer_name")
    .eq("id", quoteId).maybeSingle();
  if (error) throw Object.assign(new Error("order read"), { code: error.code });
  if (!data || data.source !== "buy_online" || !data.signer_email) return null;
  return {
    label: `MD-${data.proposal_number}`, title: data.title, email: data.signer_email, name: data.signer_name,
    timeline: String(data.timeline ?? "").split("\n").map((l) => l.trim()).filter(Boolean),
    link: await openProposalLink(adminLinkReader(db), quoteId).catch(() => null),
  };
}

// Runs once for each step of a payment (proposal_pay_update answers only the
// first time). An email that fails never fails Stripe's message to us.
export async function orderPaymentMoved(
  db: SupabaseClient, move: { status: string; quoteId: string; checkoutId: string },
  deps: { load: typeof loadPlacedOrder; email: (e: Email) => Promise<unknown> } = { load: loadPlacedOrder, email: sendEmail },
): Promise<void> {
  if (move.status !== "processing" && move.status !== "failed") return;
  try {
    const order = await deps.load(db, move.quoteId);
    if (order) await deps.email(bankEmail(order, move.status, move.checkoutId));
  } catch (e) {
    console.error("order bank email failed", (e as { code?: string })?.code ?? (e instanceof Error ? e.name : "error"));
  }
}
