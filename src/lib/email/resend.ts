// Sends one email through Resend (https://resend.com), using its web API
// directly with fetch (no extra package).
//
// The key, RESEND_API_KEY, is read from the server's environment and never
// leaves the server. When it is not set (local work and CI) nothing is sent:
// the caller gets "skipped" with the reason "no key" and records that.
//
// Mail comes from our sending subdomain e.miodiollc.com, so the main
// domain's reputation is kept apart from automated mail.
import "server-only";

export const FROM_ADDRESS = "MioDio <alerts@e.miodiollc.com>";
const ENDPOINT = "https://api.resend.com/emails";

export type Email = {
  to: string;
  subject: string;
  html: string;
  text: string; // plain-text copy, for mail apps that do not show HTML
  // Same key = same email: if we retry after a network hiccup, Resend sends
  // it only once (keys last 24 hours).
  idempotencyKey?: string;
  // Files to attach (for example a signed agreement PDF): the file name and
  // its bytes as base64. Resend's "attachments" field.
  attachments?: { filename: string; content: string }[];
};

export type SendResult =
  | { status: "sent"; id: string }
  | { status: "skipped"; reason: "no key" }
  | { status: "failed"; reason: string };

export async function sendEmail(email: Email, fetchFn: typeof fetch = fetch): Promise<SendResult> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { status: "skipped", reason: "no key" };

  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
  if (email.idempotencyKey) headers["Idempotency-Key"] = email.idempotencyKey.slice(0, 256);

  try {
    const res = await fetchFn(ENDPOINT, {
      method: "POST",
      headers,
      body: JSON.stringify({
        from: FROM_ADDRESS,
        to: [email.to],
        subject: email.subject,
        html: email.html,
        text: email.text,
        ...(email.attachments?.length ? { attachments: email.attachments } : {}),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { id?: string; name?: string; message?: string };
    if (res.ok && data.id) return { status: "sent", id: data.id };
    // Resend explains a refusal with a short name and message (never our key).
    return { status: "failed", reason: `${res.status} ${data.name ?? ""} ${data.message ?? ""}`.trim().slice(0, 300) };
  } catch (e) {
    return { status: "failed", reason: `network: ${(e as Error).message}`.slice(0, 300) };
  }
}

// Makes text safe to place inside an email's HTML (a client's own words
// could otherwise add links or markup to the email).
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
