// The daily digest email: every alert held for it, one line each with a
// link, inside the shared frame. Sent by sendDailyDigest in
// src/lib/notifications/notify.ts.
import "server-only";
import { createTranslator } from "next-intl";
import messages from "../../../../messages/en.json";
import { escapeHtml, type Email } from "../resend";
import { portalUrl, renderLayout } from "./layout";

const n = createTranslator({ locale: "en", messages, namespace: "notifications.email" });

export type DigestItem = { deliveryId: string; title: string; body: string | null; link: string | null };

export function digestEmail(to: string, items: DigestItem[]): Email {
  const { html, text } = renderLayout({
    heading: n("digestTitle"),
    html: [
      '<ul style="margin:0;padding-left:20px;font-size:15px;line-height:1.5">',
      ...items.map((i) =>
        `<li style="margin:0 0 10px"><a href="${escapeHtml(portalUrl(i.link || "/home"))}" style="color:#2f6bff">${escapeHtml(i.title)}</a>` +
        (i.body ? `<br><span style="color:#5f6673">${escapeHtml(i.body)}</span>` : "") + "</li>"),
      "</ul>",
    ].join("\n"),
    text: items.map((i) => `- ${i.title}: ${portalUrl(i.link || "/home")}`).join("\n"),
  });
  return {
    to,
    subject: n("digestSubject", { count: items.length }),
    html,
    text,
    // One digest email per batch, even if the job runs twice.
    idempotencyKey: `digest/${items[0]?.deliveryId ?? "empty"}`,
  };
}
