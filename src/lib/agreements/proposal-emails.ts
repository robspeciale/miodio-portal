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
    notes: [
      "Paying by card adds the card processing fee. Paying by bank transfer (ACH) is the agreed price, with no fee.",
      "This link is just for you. Please don't forward it.",
    ],
  });
  return {
    to: input.to,
    subject: `Your MioDio proposal ${label(input.proposalNumber)}: ${input.title}`,
    html, text,
  };
}

// Adds ?pay=ach or ?pay=card to the proposal link, so the pay card starts
// on that way to pay.
const withPay = (url: string, pay: "ach" | "card") => `${url}${url.includes("?") ? "&" : "?"}pay=${pay}`;

// A payment request. Rob (2026-12-15): the card price is the agreed price
// plus the card processing fee, so the email shows the agreed amount, the
// fee and the card total, a button to pay by card, and under it a text link
// to pay just the agreed amount by bank transfer (ACH), with no fee.
export function paymentRequestEmail(input: {
  to: string; signerName: string | null; proposalNumber: number; title: string;
  amountCents: number; cardCents: number; remainingCents: number; note: string | null; url: string; requestId: string;
  // The payment's name, such as "Second installment" (the team picks it).
  paymentName?: string | null;
}): Email {
  const partial = input.amountCents < input.remainingCents;
  const amount = formatCents(input.amountCents);
  const card = formatCents(input.cardCents);
  const { html, text } = brandedEmail({
    preview: `${input.paymentName ? `${input.paymentName}: ` : ""}${amount} is due on MioDio proposal ${label(input.proposalNumber)}.`,
    eyebrow: `Proposal ${label(input.proposalNumber)}`,
    heading: "Payment request",
    greeting: hello(input.signerName),
    paragraphs: [
      `Your next payment for ${input.title} is ready. You can pay securely using the link below.`,
      ...(input.note ? [input.note] : []),
      ...(partial ? [`After this payment, ${formatCents(input.remainingCents - input.amountCents)} of the balance is left.`] : []),
      "We'll email you a one-time code to open your proposal page.",
    ],
    // Rob's layout: one centered box with the card price and its button,
    // then one line to pay the agreed price by bank instead.
    payBox: {
      title: input.paymentName || undefined,
      label: partial ? "Payment due" : "Balance due",
      amount: card,
      caption: "Pay by card",
      button: { label: "Click to Pay", url: withPay(input.url, "card") },
    },
    alternative: {
      text: "Prefer to pay by bank transfer (ACH)?",
      linkLabel: `Pay ${amount} by ACH here`,
      url: withPay(input.url, "ach"),
    },
    notes: ["This link is just for you. Please don't forward it."],
  });
  return {
    to: input.to,
    subject: input.paymentName
      ? `${input.paymentName} for MioDio proposal ${label(input.proposalNumber)}`
      : `Payment request for MioDio proposal ${label(input.proposalNumber)}: ${amount}`,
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
