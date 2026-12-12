// Resend's webhook: checking the signature and reading the few events the
// newsletter cares about. The route is src/app/api/webhooks/resend/route.ts.
//
// Resend signs each delivery the "Svix" way (https://docs.svix.com):
//   signed text = "<svix-id>.<svix-timestamp>.<raw body>"
//   signature   = HMAC-SHA256 of that text, with the secret's bytes
//                 (the secret is "whsec_" + base64, from Resend's dashboard),
//                 sent in the svix-signature header as "v1,<base64>"
//                 (several may be listed, separated by spaces, while a
//                 secret is being rotated).
// A timestamp more than 5 minutes off is refused, so an old delivery that
// someone captured cannot be replayed later.
//
// Events used (everything else is acknowledged and ignored):
//   email.bounced   with bounce.type "Permanent" -> the address "bounced"
//                   (a temporary bounce changes nothing)
//   email.complained                             -> "complained"
//   contact.updated with unsubscribed: true      -> "unsubscribed" (only if
//                   Resend's own audiences are ever used)
// Each event takes the address off the newsletter list (and cuts the row
// down). Alerts and receipts are not stopped by this: their delivery
// results belong to notification_deliveries (a separate piece of work).
import { createHmac, timingSafeEqual } from "node:crypto";

const TOLERANCE_SECONDS = 5 * 60;

export function verifyResendSignature(
  raw: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  secret: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const { id, timestamp, signature } = headers;
  if (!secret || !id || !timestamp || !signature) return false;
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id) || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  if (key.length === 0) return false;
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${raw}`).digest();
  return signature.split(" ").some((part) => {
    const [version, value] = part.split(",", 2);
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

export type ResendEvent = {
  type: string;
  email: string | null;
  status: "bounced" | "complained" | "unsubscribed" | null; // null = record only
};

// Reads the event. Null = not a Resend event at all (refuse it).
export function readResendEvent(raw: string): ResendEvent | null {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;
  const { type, data } = body as { type?: unknown; data?: Record<string, unknown> };
  if (typeof type !== "string" || type.length > 60 || typeof data !== "object" || data === null) return null;

  // The address the event is about (emails carry a "to" list; contacts an "email").
  const to = Array.isArray(data.to) ? data.to[0] : data.email;
  const email = typeof to === "string" && to.length <= 320 ? to.trim().toLowerCase() : null;

  let status: ResendEvent["status"] = null;
  if (type === "email.bounced") {
    const bounce = data.bounce as { type?: unknown } | undefined;
    if (bounce?.type === "Permanent") status = "bounced";
  } else if (type === "email.complained") {
    status = "complained";
  } else if (type === "contact.updated" && data.unsubscribed === true) {
    status = "unsubscribed";
  }
  return { type, email, status };
}
