// The signed unsubscribe link in every newsletter: /unsubscribe/<token>.
//
// The token is the contact's id plus a signature made with a secret only
// the server knows (NEWSLETTER_UNSUBSCRIBE_SECRET). Anyone holding the
// link can unsubscribe that one address (that is the point: no sign-in),
// but nobody can make a working link for someone else's address, because
// they cannot sign it. The token says nothing readable about the person:
// the id is a random number, never the email address.
//
// Shape: <id as 32 hex characters>.<HMAC-SHA256 of the id, base64url>
// Links do not expire: an unsubscribe link must keep working for as long
// as someone might open an old newsletter.
import { createHmac, timingSafeEqual } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The secret, or null when it is missing or too short to be safe. Without
// it the portal refuses to send a newsletter (it could not add a link).
export function unsubscribeSecret(env: Record<string, string | undefined> = process.env): string | null {
  const secret = env.NEWSLETTER_UNSUBSCRIBE_SECRET ?? "";
  return secret.length >= 32 ? secret : null;
}

function sign(idHex: string, secret: string): Buffer {
  // A fixed prefix, so a signature made for something else can never be reused here.
  return createHmac("sha256", secret).update(`newsletter-unsubscribe:${idHex}`).digest();
}

export function makeUnsubscribeToken(subscriberId: string, secret: string): string {
  const id = subscriberId.toLowerCase();
  if (!UUID.test(id)) throw new Error("Not a subscriber id");
  const idHex = id.replace(/-/g, "");
  return `${idHex}.${sign(idHex, secret).toString("base64url")}`;
}

// The contact's id when the token is genuine; null for anything else.
export function readUnsubscribeToken(token: string, secret: string): string | null {
  const match = /^([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  const [, idHex, signature] = match;
  // Compared as text, so only the one exact spelling of the signature passes.
  const given = Buffer.from(signature);
  const expected = Buffer.from(sign(idHex, secret).toString("base64url"));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return `${idHex.slice(0, 8)}-${idHex.slice(8, 12)}-${idHex.slice(12, 16)}-${idHex.slice(16, 20)}-${idHex.slice(20)}`;
}
