// The email for one alert (notify() in src/lib/notifications/notify.ts
// sends it): the alert's title as the subject and heading, its short line,
// and a button to the page in the portal, inside the shared frame.
// The title and line are written by src/lib/alerts/content.ts and never
// hold private content (see the note in layout.ts).
import "server-only";
import { createTranslator } from "next-intl";
import messages from "../../../../messages/en.json";
import { escapeHtml, type Email } from "../resend";
import { buttonHtml, portalUrl, renderLayout } from "./layout";

const n = createTranslator({ locale: "en", messages, namespace: "notifications.email" });

export type AlertEmailInput = {
  to: string;
  title: string;
  body?: string | null;
  link?: string | null;      // a page in the portal, such as "/approvals/123"
  notificationId: string;    // makes a retry send the same email only once
};

export function alertEmail({ to, title, body, link, notificationId }: AlertEmailInput): Email {
  const url = portalUrl(link || "/home");
  const { html, text } = renderLayout({
    heading: title,
    html: [
      body ? `<p style="margin:0;font-size:15px;line-height:1.5">${escapeHtml(body)}</p>` : "",
      buttonHtml(n("open"), url),
    ].join("\n"),
    text: [body ?? "", `${n("open")}: ${url}`].filter(Boolean).join("\n"),
  });
  return { to, subject: title, html, text, idempotencyKey: `notification/${notificationId}` };
}
