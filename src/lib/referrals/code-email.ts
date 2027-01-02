// Emails about a referral code. (1) The confirmation a referrer gets after they drop a code or confirm closing
// their account: what happens to the code, and the request to clean up old
// posts (Partner Terms 11.4, Referral Terms 8.5).
// (2) The answer to a "never reuse this code" request. Sent after the page
// has answered, so a slow or failed email never stops the change itself.
import "server-only";
import { after } from "next/server";
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import { escapeHtml, sendEmail, type Email } from "../email/resend";
import { renderLayout } from "../email/templates/layout";
import { CLEAN_UP } from "./terms/versions";

const t = createTranslator({ locale: "en", messages, namespace: "referrals.codeEmail" });

// What happened: a new code replaced an old one, the account is closing, or
// the team answered a request. notice: the exact words they accepted or were
// shown (from the database).
type What =
  | { change: "code"; old: string; code: string; notice: string }
  | { change: "left"; notice: string }
  | { change: "approved"; code: string }
  | { change: "denied"; code: string; answer: string }
  | { change: "chosen"; code: string; old: string | null; notice: string }   // the team approved a code they chose
  | { change: "refused"; code: string; answer: string }                 // or did not
  | { change: "removed"; code: string; now: string | null; answer: string };   // the team took a code away

function lines(what: What): string[] {
  switch (what.change) {
    case "code": return [t("code.body", { old: what.old, code: what.code }), what.notice, CLEAN_UP];
    case "left": return [t("left.body"), what.notice, CLEAN_UP];
    case "approved": return [t("approved.body", { code: what.code })];
    case "chosen": return [t("chosen.body", { code: what.code }), ...(what.old ? [t("chosen.old", { old: what.old }), what.notice, CLEAN_UP] : [])];
    case "refused": return [t("refused.body", { code: what.code }), t("denied.reason", { reason: what.answer })];
    case "removed": return [t("removed.body", { code: what.code }), t("denied.reason", { reason: what.answer }),
      ...(what.now ? [t("removed.now", { code: what.now })] : []), CLEAN_UP];
    case "denied": return [t("denied.body", { code: what.code }), t("denied.reason", { reason: what.answer }), t("denied.next")];
  }
}

export function codeEmail({ to, what, idempotencyKey }: { to: string; what: What; idempotencyKey: string }): Email {
  const key = what.change, body = lines(what);
  const page = renderLayout({
    heading: t(`${key}.heading`),
    personal: true,
    html: body.map((l) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.5">${escapeHtml(l)}</p>`).join("\n"),
    text: body.join("\n\n"),
  });
  return { to, subject: t(`${key}.subject`), html: page.html, text: page.text, idempotencyKey };
}

export function codeEmailAfter(to: string, user: string, what: What): void {
  if (!to) return;
  after(async () => {
    try {
      const sent = await sendEmail(codeEmail({ to, what, idempotencyKey: `code-${what.change}/${user}/${Date.now()}` }));
      if (sent.status === "failed") console.error("code email not sent");
    } catch {
      console.error("code email failed");
    }
  });
}
