// The branded emails a client gets about a one-link proposal, all built
// with the same frame (src/lib/email/templates/brand.ts):
//   * proposalEmail()        the team's "Email the proposal": the link to review, sign and pay;
//   * paymentRequestEmail()  the team's "Send payment request": the amount due and the link;
//   * codeEmail()            the one-time code to open the proposal.
// The "payment received" email (proposal-paid.ts) and the signed copy
// (email.ts) use the same frame.
// These emails are in English, like the rest of the proposal pages.
import "server-only";
import { brandedEmail } from "@/lib/email/templates/brand";
import type { Email } from "@/lib/email/resend";
import { formatCents } from "@/lib/billing/money";

const label = (n: number) => `MD-${n}`;
const hello = (name: string | null | undefined) => (name ? `Hi ${name.trim().split(/\s+/)[0]},` : "Hi,");

// "January 13, 2027" from "2027-01-13" (read as a calendar day, no time zone).
function longDate(day: string | null | undefined): string | null {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

// The proposal itself: what it is, its total, until when it is open, and
// the button to review, sign and pay.
export function proposalEmail(input: {
  to: string; signerName: string | null; proposalNumber: number; title: string; clientName: string | null;
  totalCents: number; validUntil: string | null; url: string; quoteId: string;
}): Email {
  const until = longDate(input.validUntil);
  const { html, text } = brandedEmail({
    preview: `Your MioDio proposal ${label(input.proposalNumber)} is ready to review and sign.`,
    eyebrow: `Proposal ${label(input.proposalNumber)}`,
    heading: input.title,
    greeting: hello(input.signerName),
    paragraphs: [
      `Your proposal${input.clientName ? ` for ${input.clientName}` : ""} is ready. Open it to read the scope, sign, and pay the deposit, all on one secure page.`,
      "We'll email you a one-time code to open it, so only you can see it.",
    ],
    summary: [
      { label: "Proposal", value: label(input.proposalNumber) },
      ...(until ? [{ label: "Open until", value: until }] : []),
      { label: "Total", value: formatCents(input.totalCents), strong: true },
    ],
    button: { label: "Review and sign", url: input.url },
    notes: ["This link is just for you. Please don't forward it."],
  });
  return {
    to: input.to,
    subject: `Your MioDio proposal ${label(input.proposalNumber)}: ${input.title}`,
    html, text,
  };
}

// A payment request: the amount asked for (bank price, and the card price
// with its fee), what is left after it, an optional note, and the button.
export function paymentRequestEmail(input: {
  to: string; signerName: string | null; proposalNumber: number; title: string;
  amountCents: number; cardCents: number; remainingCents: number; note: string | null; url: string; requestId: string;
}): Email {
  const partial = input.amountCents < input.remainingCents;
  const amount = formatCents(input.amountCents);
  const { html, text } = brandedEmail({
    preview: `${amount} is due on MioDio proposal ${label(input.proposalNumber)}.`,
    eyebrow: `Proposal ${label(input.proposalNumber)}`,
    heading: "Payment request",
    greeting: hello(input.signerName),
    paragraphs: [
      `A payment of ${amount} is now due on ${input.title}.`,
      ...(input.note ? [input.note] : []),
      "Open your proposal to pay by bank transfer (ACH) or by card. We'll email you a one-time code to open it.",
    ],
    summary: [
      { label: "Bank transfer (ACH)", value: amount },
      { label: "Card (includes card fee)", value: formatCents(input.cardCents) },
      ...(partial ? [{ label: "Balance left after this payment", value: formatCents(input.remainingCents - input.amountCents) }] : []),
      { label: "Amount due", value: amount, strong: true },
    ],
    button: { label: `Pay ${amount}`, url: input.url },
    notes: ["This link is just for you. Please don't forward it."],
  });
  return {
    to: input.to,
    subject: `Payment request for MioDio proposal ${label(input.proposalNumber)}: ${amount}`,
    html, text,
    // One email per request, even if the send is retried.
    idempotencyKey: `payment-request-${input.requestId}`,
  };
}

// The one-time code to open a proposal.
export function codeEmail(input: { to: string; signerName: string | null; proposalNumber: number; code: string }): Email {
  const { html, text } = brandedEmail({
    preview: `Your code is ${input.code}. It works for 10 minutes.`,
    eyebrow: `Proposal ${label(input.proposalNumber)}`,
    heading: "Your one-time code",
    greeting: hello(input.signerName),
    paragraphs: [`Enter this code to open MioDio proposal ${label(input.proposalNumber)}. It works for 10 minutes.`],
    summary: [{ label: "Your code", value: input.code, strong: true }],
    notes: ["If you didn't ask for this code, you can ignore this email."],
  });
  return { to: input.to, subject: `Your MioDio code: ${input.code}`, html, text };
}
