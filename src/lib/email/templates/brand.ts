// The branded frame for client-facing proposal emails: sending the
// proposal, payment requests, "payment received", the signed copy and the
// sign-in code. Rob (2026-12-14) asked that these look as polished as the
// proposal itself, so they follow the brand kit: a Mio Ink header with the
// MioDio wordmark, Geist (falling back to the system font), one Cursor
// Blue accent, a small summary table and one clear button.
//
// Mail apps ignore page styles and many block images, so:
//   * every style sits on its own element, in a table layout;
//   * the logo is the brand kit's own "Reversed for dark" PNG (the kit says
//     never retype the name), with "MioDio" as its alt text, so a mail app
//     that blocks images still shows the name;
//   * every piece of text passed in is escaped here, so a client's own
//     words (a company name, say) can never add links or markup.
// The plain-text copy says the same, for mail apps that do not show HTML.
import "server-only";
import { escapeHtml } from "../resend";
import { CONTACT_EMAIL, portalUrl } from "./layout";

// Brand kit colors.
const INK = "#0D0E11";      // Mio Ink
const BLUE = "#0A84FF";     // Cursor Blue
const GREY = "#646A75";     // Dio Grey, for small print
const LINE = "#E1E2E6";     // thin lines
const SURFACE = "#F5F6F8";  // the page around the card
const FONT = "Geist,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const MONO = "'Geist Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";

export type BrandEmailInput = {
  // Shown by mail apps next to the subject, before the email is opened.
  preview: string;
  // A small label over the heading, such as "Proposal MD-1001".
  eyebrow: string;
  heading: string;
  greeting?: string;
  paragraphs: string[];
  // A short table of label / value rows, such as "Amount due  $50.00".
  // The last row may be marked strong (a total).
  summary?: { label: string; value: string; strong?: boolean }[];
  // The one button, and the address it opens (also printed below it, for
  // mail apps that hide buttons).
  button?: { label: string; url: string };
  // A centered payment box (Rob's layout, 2026-12-15): a small label, the
  // amount in large type, a short line under it, and its button. Used
  // instead of `button` for payment emails.
  // title: what the payment is, such as "Second installment" (shown first).
  payBox?: { title?: string; label: string; amount: string; caption: string; button: { label: string; url: string } };
  // A shaded box under the button with a second way to act, as a text
  // link, such as "Don't want to pay by card? ... Pay by bank transfer".
  // `text` is shown first, then the link (on the same line).
  alternative?: { text: string; linkLabel: string; url: string };
  // Small lines under the button, such as "This link is only for you".
  notes?: string[];
};

// Builds the HTML and plain-text copies of one branded email.
export function brandedEmail(input: BrandEmailInput): { html: string; text: string } {
  const e = escapeHtml;
  const p = (s: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${INK}">${e(s)}</p>`;

  // The summary table: label on the left, value on the right.
  const summary = input.summary?.length
    ? [
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 22px;border-collapse:collapse;border-top:1px solid ${LINE}">`,
        ...input.summary.map((row) => [
          "<tr>",
          `<td style="padding:12px 0;border-bottom:1px solid ${LINE};font-size:14px;color:${row.strong ? INK : GREY};font-weight:${row.strong ? 600 : 400}">${e(row.label)}</td>`,
          `<td align="right" style="padding:12px 0;border-bottom:1px solid ${LINE};font-family:${MONO};font-size:${row.strong ? 17 : 14}px;color:${INK};font-weight:${row.strong ? 600 : 400}">${e(row.value)}</td>`,
          "</tr>",
        ].join("")),
        "</table>",
      ].join("\n")
    : "";

  // The button, with the address in small print for mail apps that hide it.
  const button = input.button
    ? [
        `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 10px"><tr>`,
        `<td style="background:${BLUE};border-radius:10px">`,
        `<a href="${e(input.button.url)}" style="display:inline-block;padding:14px 26px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none">${e(input.button.label)}</a>`,
        "</td></tr></table>",
        `<p style="margin:0 0 18px;font-size:12px;line-height:1.5;color:${GREY};word-break:break-all">${e(input.button.url)}</p>`,
      ].join("")
    : "";

  const payBox = input.payBox
    ? [
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 18px"><tr><td align="center">`,
        `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:360px;border:1px solid ${LINE};border-radius:14px"><tr>`,
        `<td align="center" style="padding:24px 24px 26px">`,
        input.payBox.title
          ? `<p style="margin:0 0 14px;font-size:17px;line-height:1.35;font-weight:700;color:${INK}">${e(input.payBox.title)}</p>`
          : "",
        `<p style="margin:0 0 8px;font-size:14px;font-weight:600;color:${GREY}">${e(input.payBox.label)}</p>`,
        `<p style="margin:0 0 6px;font-size:34px;line-height:1.15;font-weight:700;letter-spacing:-0.02em;color:${INK}">${e(input.payBox.amount)}</p>`,
        `<p style="margin:0 0 18px;font-size:13px;color:${GREY}">${e(input.payBox.caption)}</p>`,
        `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:${BLUE};border-radius:10px">`,
        `<a href="${e(input.payBox.button.url)}" style="display:inline-block;padding:13px 28px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none">${e(input.payBox.button.label)}</a>`,
        "</td></tr></table>",
        "</td></tr></table>",
        "</td></tr></table>",
      ].join("")
    : "";

  const alternative = input.alternative
    ? [
        `<div style="margin:0 0 20px;padding:14px 16px;background:${SURFACE};border-radius:10px;font-size:14px;line-height:1.55;color:${INK}">`,
        `${e(input.alternative.text)} `,
        `<a href="${e(input.alternative.url)}" style="color:${BLUE};font-weight:600;text-decoration:underline">${e(input.alternative.linkLabel)}</a>.`,
        "</div>",
      ].join("")
    : "";

  const notes = (input.notes ?? [])
    .map((n) => `<p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:${GREY}">${e(n)}</p>`)
    .join("\n");

  const contact = `Questions? Write to <a href="mailto:${CONTACT_EMAIL}" style="color:${BLUE};text-decoration:none">${CONTACT_EMAIL}</a>.`;

  const html = [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"></head>',
    `<body style="margin:0;padding:0;background:${SURFACE};font-family:${FONT};color:${INK}">`,
    // The preview text: hidden in the email itself.
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${e(input.preview)}</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${SURFACE}"><tr><td align="center" style="padding:28px 14px">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;border-collapse:separate">`,
    // Header: the wordmark on Mio Ink.
    `<tr><td style="background:${INK};border-radius:14px 14px 0 0;padding:26px 32px">`,
    // The kit's logo file, served by the portal (public/brand/logo-dark-600.png,
    // 600 x 204), drawn 132 px wide: inside the kit's 100 px minimum.
    `<img src="${portalUrl("/brand/logo-dark-600.png")}" width="132" height="45" alt="MioDio" style="display:block;width:132px;height:45px;border:0;font-family:${FONT};font-size:24px;font-weight:700;color:#ffffff">`,
    "</td></tr>",
    // The card.
    `<tr><td style="background:#ffffff;border-radius:0 0 14px 14px;padding:32px 32px 28px">`,
    `<p style="margin:0 0 10px;font-family:${MONO};font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:${BLUE}">${e(input.eyebrow)}</p>`,
    `<h1 style="margin:0 0 20px;font-size:24px;line-height:1.3;font-weight:700;letter-spacing:-0.01em;color:${INK}">${e(input.heading)}</h1>`,
    input.greeting ? p(input.greeting) : "",
    ...input.paragraphs.map(p),
    summary,
    button,
    payBox,
    alternative,
    notes,
    "</td></tr>",
    // Footer.
    `<tr><td style="padding:20px 32px 0;font-size:12px;line-height:1.6;color:${GREY}">`,
    `<p style="margin:0 0 4px">${contact}</p>`,
    `<p style="margin:0">MioDio LLC</p>`,
    "</td></tr>",
    "</table></td></tr></table></body></html>",
  ].join("\n");

  const text = [
    "MioDio",
    "",
    input.eyebrow,
    input.heading,
    "",
    ...(input.greeting ? [input.greeting, ""] : []),
    ...input.paragraphs.flatMap((s) => [s, ""]),
    ...(input.summary ?? []).map((r) => `${r.label}: ${r.value}`),
    ...(input.summary?.length ? [""] : []),
    ...(input.button ? [`${input.button.label}: ${input.button.url}`, ""] : []),
    ...(input.payBox?.title ? [input.payBox.title] : []),
    ...(input.payBox ? [`${input.payBox.label}: ${input.payBox.amount} (${input.payBox.caption})`, `${input.payBox.button.label}: ${input.payBox.button.url}`, ""] : []),
    ...(input.alternative ? [input.alternative.text, `${input.alternative.linkLabel}: ${input.alternative.url}`, ""] : []),
    ...(input.notes ?? []).flatMap((n) => [n]),
    "",
    `Questions? Write to ${CONTACT_EMAIL}.`,
    "MioDio LLC",
  ].join("\n");

  return { html, text };
}
