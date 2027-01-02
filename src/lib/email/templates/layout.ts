// The shared frame of every alert email: the MioDio name at the top, the
// message, a button to the right page in the portal, and a footer with why
// the person got it, where to change that, and how to reach us.
//
// Plain HTML (no extra package): mail apps ignore page styles, so the few
// styles sit on each element. Every piece of text passed in is escaped
// here, so a client's own words (a company name, say) can never add links
// or markup to an email. The plain-text copy says the same, for mail apps
// that do not show HTML.
//
// What goes IN an email is decided by the caller, and it must never be
// private content: no message bodies, no file names, no saved-login data.
// Alerts say what happened and link to the portal, where the person signs in.
import "server-only";
import { createTranslator } from "next-intl";
import messages from "../../../../messages/en.json";
import { escapeHtml } from "../resend";

export const CONTACT_EMAIL = "sales@miodiollc.com";

const t = createTranslator({ locale: "en", messages, namespace: "alerts.email" });
const n = createTranslator({ locale: "en", messages, namespace: "notifications.email" });

// The portal's own address (PORTAL_URL), for links in emails. Jobs run
// without a browser request, so it cannot be read from one.
export function portalUrl(path = ""): string {
  const base = (process.env.PORTAL_URL || "https://app.miodiollc.com").replace(/\/$/, "");
  // Only pages inside the portal: anything else becomes the home page.
  const safe = /^\/([^/\\]|$)/.test(path) ? path : path ? "/home" : "";
  return `${base}${safe}`;
}

// One block of the email: a heading, an optional line, and the content
// (already-escaped HTML from the template that calls this).
export type LayoutInput = {
  heading: string;      // plain text, escaped here
  html: string;         // the middle part, already safe HTML
  text: string;         // the same middle part, as plain text
  // An answer to something the person did themselves: it cannot be switched
  // off and may say the details, so the two lines about alerts are left out.
  personal?: boolean;
};

export function renderLayout({ heading, html, text, personal = false }: LayoutInput): { html: string; text: string } {
  const settings = portalUrl("/account/notifications");
  const brand = escapeHtml(t("brand"));
  const footer = `${escapeHtml(n("footer"))} <a href="${escapeHtml(settings)}" style="color:#5b8cff">${escapeHtml(n("settingsLink"))}</a>`;
  const contact = escapeHtml(t("contact", { email: CONTACT_EMAIL }))
    .replace(escapeHtml(CONTACT_EMAIL), `<a href="mailto:${CONTACT_EMAIL}" style="color:#5b8cff">${CONTACT_EMAIL}</a>`);

  const page = [
    "<!doctype html>",
    '<html lang="en"><body style="margin:0;padding:24px;background:#f4f5f7;font-family:Helvetica,Arial,sans-serif;color:#14161a">',
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px">',
    `<p style="margin:0 0 20px;font-size:18px;font-weight:700;letter-spacing:0.02em">${brand}</p>`,
    `<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3">${escapeHtml(heading)}</h1>`,
    html,
    ...(personal ? [] : [
      `<p style="margin:24px 0 0;font-size:12px;color:#5f6673">${escapeHtml(t("privacy"))}</p>`,
      `<p style="margin:8px 0 0;font-size:12px;color:#5f6673">${footer}</p>`,
    ]),
    `<p style="margin:8px 0 0;font-size:12px;color:#5f6673">${contact}</p>`,
    "</div></body></html>",
  ].join("\n");

  const plain = [
    t("brand"),
    "",
    heading,
    "",
    text,
    "",
    ...(personal ? [] : [t("privacy"), `${n("footer")} ${settings}`]),
    t("contact", { email: CONTACT_EMAIL }),
  ].join("\n");
  return { html: page, text: plain };
}

// A button-looking link to a page in the portal.
export function buttonHtml(label: string, url: string): string {
  return `<p style="margin:20px 0 0"><a href="${escapeHtml(url)}" style="display:inline-block;background:#2f6bff;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">${escapeHtml(label)}</a></p>`;
}
