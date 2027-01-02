// The emails around a Strategy Session bought on its own page. The invitation
// with the time and the video link comes from the calendar, not from here.
import "server-only";
import { timeWords } from "../calendar/words";
import type { Email } from "../email/resend";
import { brandedEmail, type BrandEmailInput } from "../email/templates/brand";
import { portalUrl } from "../email/templates/layout";
import { SESSION_PRICE_WORDS, SESSION_REFUND_SUMMARY } from "../legal/words";
import type { SessionOrder } from "./order";
import { PREP_POINTS, PREP_TITLE } from "./prep";

const pageOf = (order: SessionOrder) => portalUrl(`/strategy-session/${order.code}`);
const PRIVATE = ["This link is just for you. Please don't forward it."];

function build(order: SessionOrder, subject: string, key: string, input: Omit<BrandEmailInput, "eyebrow" | "greeting">): Email {
  const { html, text } = brandedEmail({
    eyebrow: "Strategy Session", greeting: order.name ? `Hi ${order.name.trim().split(/\s+/)[0]},` : "Hi,", ...input,
  });
  return { to: order.email ?? "", subject, html, text, idempotencyKey: `session-${key}` };
}

// A bank payment is on its way.
export const clearingEmail = (order: SessionOrder, checkoutId: string) =>
  build(order, "Your bank payment for your Strategy Session is on its way", `clearing-${checkoutId}`, {
    preview: "We'll email you a link to book once it clears.",
    heading: "Your bank payment is on its way",
    paragraphs: [
      "Thank you for buying a Strategy Session.",
      "Bank payments take up to 4 business days to clear. We'll email you a link to book your time once yours does. There's nothing else you need to do.",
    ],
    alternative: { text: "Want to talk to us first? You can book a free Clarity Call any time.", linkLabel: "Book a Clarity Call", url: portalUrl("/book") },
  });

// It didn't go through.
export const failedEmail = (order: SessionOrder, checkoutId: string) =>
  build(order, "Your bank payment for your Strategy Session didn't go through", `failed-${checkoutId}`, {
    preview: "You can try again, or pay by card.",
    heading: "Your bank payment didn't go through",
    paragraphs: [
      "Your bank couldn't complete the payment for your Strategy Session, so you haven't paid and nothing is booked.",
      "You can try again with your bank, or pay by card and pick your time right away.",
    ],
    button: { label: "Try again", url: pageOf(order) }, notes: PRIVATE,
  });

// It cleared: the link to book. Three days later once more, if they haven't yet.
export const linkEmail = (order: SessionOrder, again = false) =>
  build(order, again ? "Your Strategy Session is waiting for a time" : "Your payment cleared. Pick a time for your Strategy Session", `${again ? "remind" : "link"}-${order.id}`, {
    preview: "Pick the time that suits you best.",
    heading: again ? "Your Strategy Session still needs a time" : "You're paid. Now pick your time",
    paragraphs: again
      ? ["You've paid for your Strategy Session, but you haven't picked a time yet.", "It takes less than a minute. If none of the times work for you, reply to us and we'll find one together."]
      : ["Your bank payment for your Strategy Session cleared. Thank you!", "Pick the time that suits you, and we'll send you the invitation right away."],
    button: { label: "Pick your time", url: pageOf(order) }, notes: PRIVATE,
  });

// The preparation page, for everyone who booked.
export function prepEmail(order: SessionOrder, booking: { id: string; starts_at: string }): Email {
  return build(order, PREP_TITLE, `prep-${booking.id}`, {
    preview: "What to have ready, and what to expect.",
    heading: PREP_TITLE,
    paragraphs: [
      "Your session is booked. This is the preparation page you read before paying.",
      ...PREP_POINTS.map((p, i) => `${i + 1}. ${p.title}. ${p.text}`),
    ],
    summary: [{ label: "When", value: timeWords(booking.starts_at, order.time_zone) }],
  });
}

// The agreement, signed by both sides. One to them and one to us.
export function signedCopyEmail(order: SessionOrder, to: string, title: string, pdfBase64: string): Email {
  return {
    ...build(order, `Signed: ${title}`, `signed-${order.id}-${to}`, {
      preview: "Your signed copy is attached.",
      heading: "Your signed agreement",
      paragraphs: [
        "MioDio signed the agreement for your Strategy Session, so your order is now binding on both of us. The signed copy is attached. Please keep it.",
        // The refund rules belong in the confirmation too (the legal expert's answer A2).
        SESSION_REFUND_SUMMARY, SESSION_PRICE_WORDS,
      ],
      button: { label: "Open your session page", url: pageOf(order) }, notes: PRIVATE,
    }),
    to, attachments: [{ filename: `${title} - signed.pdf`, content: pdfBase64 }],
  };
}
