// The billing emails the portal sends itself (Stripe sends receipts and
// invoice emails on its own). Words: messages/en.json "billing.email".
//
//   releasedEmail   an unpaid Strategy Session hold ended: a link to pick a
//                   time again (flow 2, step 7)
//   bankFailedEmail the bank payment for a Strategy Session did not go
//                   through: the same link
//   onsiteLinkEmail an on-site Strategy Session was approved: the link to pay
//                   (flow 2, step 8; the link is good for 24 hours)
// Like every email, they never carry private content: no amounts of other
// people, no card data.
import "server-only";
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import { escapeHtml, type Email } from "@/lib/email/resend";
import { buttonHtml, renderLayout } from "@/lib/email/templates/layout";

const t = createTranslator({ locale: "en", messages, namespace: "billing.email" });

// Where a visitor picks a Strategy Session time: the website's booking page
// (CLARITY_BOOKING_URL), or the site's home page when it is not set.
export function bookingPageUrl(): string {
  const url = process.env.CLARITY_BOOKING_URL || "https://miodiollc.com";
  return /^https:\/\//.test(url) ? url : "https://miodiollc.com";
}

function build(to: string, subject: string, line: string, button: string, url: string, key: string): Email {
  const { html, text } = renderLayout({
    heading: subject,
    html: `<p style="margin:0;font-size:15px;line-height:1.5">${escapeHtml(line)}</p>\n${buttonHtml(button, url)}`,
    text: `${line}\n${button}: ${url}`,
  });
  return { to, subject, html, text, idempotencyKey: key };
}

// url: the page they bought it on, when there is one.
export const releasedEmail = (to: string, bookingId: string, url = bookingPageUrl()) =>
  build(to, t("released.subject"), t("released.body"), t("released.button"), url, `released-${bookingId}`);

export const bankFailedEmail = (to: string, bookingId: string, url = bookingPageUrl()) =>
  build(to, t("bankFailed.subject"), t("bankFailed.body"), t("bankFailed.button"), url, `bank-failed-${bookingId}`);

export const onsiteLinkEmail = (to: string, bookingId: string, payUrl: string) =>
  build(to, t("onsite.subject"), t("onsite.body"), t("onsite.button"), payUrl, `onsite-${bookingId}`);
