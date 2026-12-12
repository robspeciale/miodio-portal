// Turns a newsletter the team wrote (a subject and a plain-text body with a
// little markdown) into the email each subscriber gets: HTML plus a plain
// text copy, both ending with the unsubscribe link and MioDio's mailing
// address (Build spec, "Every newsletter carries an unsubscribe link and
// MioDio's mailing address"; CAN-SPAM asks for both).
//
// The markdown is deliberately small, and everything is escaped first, so
// nothing typed in the body can add scripts or odd markup:
//   # Heading / ## Smaller heading
//   - list item (or * list item)
//   **bold**
//   [link text](https://address)   (https and http links only)
//   a blank line starts a new paragraph
// No outside package: the same plain-HTML approach as the alert emails.
import "server-only";
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import { escapeHtml } from "../email/resend";

const t = createTranslator({ locale: "en", messages, namespace: "newsletter.email" });

// Inline bits inside one line of (already escaped) text: links and bold.
function inline(escaped: string): string {
  return escaped
    // [text](https://...) — the address was escaped too, so &amp; etc. stay safe inside href.
    .replace(/\[([^\]]{1,200})\]\((https?:\/\/[^\s)]{1,2000})\)/g,
      (_m, text: string, href: string) => `<a href="${href}" style="color:#2f6bff">${text}</a>`)
    .replace(/\*\*([^*]{1,500})\*\*/g, "<strong>$1</strong>");
}

// The body as HTML blocks.
export function markdownToHtml(body: string): string {
  const blocks = body.replace(/\r\n?/g, "\n").trim().split(/\n{2,}/);
  return blocks.map((block) => {
    const lines = block.split("\n");
    const heading = /^(#{1,2})\s+(.+)$/.exec(lines[0]);
    if (lines.length === 1 && heading) {
      const size = heading[1].length === 1 ? 20 : 17;
      return `<h2 style="margin:20px 0 8px;font-size:${size}px;line-height:1.3">${inline(escapeHtml(heading[2]))}</h2>`;
    }
    if (lines.every((l) => /^[-*]\s+/.test(l))) {
      const items = lines.map((l) => `<li style="margin:0 0 4px">${inline(escapeHtml(l.replace(/^[-*]\s+/, "")))}</li>`);
      return `<ul style="margin:0 0 14px;padding-left:20px;font-size:15px;line-height:1.5">${items.join("")}</ul>`;
    }
    return `<p style="margin:0 0 14px;font-size:15px;line-height:1.5">${lines.map((l) => inline(escapeHtml(l))).join("<br>")}</p>`;
  }).join("\n");
}

// The plain-text copy: the markdown marks taken out, links written as
// "text (address)".
export function markdownToText(body: string): string {
  return body.replace(/\r\n?/g, "\n").trim()
    .replace(/^#{1,2}\s+/gm, "")
    .replace(/\[([^\]]{1,200})\]\((https?:\/\/[^\s)]{1,2000})\)/g, "$1 ($2)")
    .replace(/\*\*([^*]{1,500})\*\*/g, "$1");
}

export type NewsletterParts = {
  subject: string;
  body: string;
  unsubscribeUrl: string;   // this subscriber's own signed link
  mailingAddress: string;   // from the "newsletter" settings row
};

export function renderNewsletter({ subject, body, unsubscribeUrl, mailingAddress }: NewsletterParts): { html: string; text: string } {
  const html = [
    "<!doctype html>",
    '<html lang="en"><body style="margin:0;padding:24px;background:#f4f5f7;font-family:Helvetica,Arial,sans-serif;color:#14161a">',
    '<div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px">',
    `<p style="margin:0 0 20px;font-size:18px;font-weight:700;letter-spacing:0.02em">${escapeHtml(t("brand"))}</p>`,
    `<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">${escapeHtml(subject)}</h1>`,
    markdownToHtml(body),
    '<hr style="margin:28px 0 16px;border:none;border-top:1px solid #e3e5e9">',
    `<p style="margin:0 0 6px;font-size:12px;color:#5f6673">${escapeHtml(t("why"))} `
      + `<a href="${escapeHtml(unsubscribeUrl)}" style="color:#2f6bff">${escapeHtml(t("unsubscribe"))}</a></p>`,
    `<p style="margin:0;font-size:12px;color:#5f6673">${escapeHtml(mailingAddress).replace(/\n/g, "<br>")}</p>`,
    "</div></body></html>",
  ].join("\n");

  const text = [
    t("brand"),
    "",
    subject,
    "",
    markdownToText(body),
    "",
    "--",
    t("why"),
    `${t("unsubscribe")}: ${unsubscribeUrl}`,
    mailingAddress,
  ].join("\n");
  return { html, text };
}
