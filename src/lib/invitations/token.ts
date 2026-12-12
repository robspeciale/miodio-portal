// The secret in an invitation link, and its fingerprint.
//
// The link is https://<portal>/invite/<token>. The token is 32 random bytes
// (written as 43 letters, digits, "-" and "_"), so it cannot be guessed. The
// database keeps only its SHA-256 fingerprint: someone who copied the
// invitations table still could not build a working link.
import { createHash, randomBytes } from "node:crypto";

export const INVITE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const newInviteToken = () => randomBytes(32).toString("base64url");

export const hashInviteToken = (token: string) => createHash("sha256").update(token).digest("hex");

// The invitation token inside an address such as
// "https://app.miodiollc.com/invite/<token>", or null. Only that exact shape
// counts, so nothing else in an address can be smuggled through.
export function inviteTokenFromUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const match = new URL(value).pathname.match(/^\/invite\/([A-Za-z0-9_-]{43})$/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}
