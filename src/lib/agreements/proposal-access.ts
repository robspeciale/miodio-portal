// Opening a proposal link (sign-and-pay flow, step 2): the emailed
// one-time code and the browser's session.
//
// How it works, in plain terms:
//   1. The client opens /o/<link code>. The page shows the signer's email,
//      partly hidden ("a***@example.com"), and a "Send me a code" button.
//   2. The server makes a 6-digit code, emails it to the signer, and gives
//      the database only a fingerprint of it (hashOneTimeCode). A code lasts
//      10 minutes and allows 5 tries; at most 5 codes per hour.
//   3. The right code opens a session for 8 hours: the browser gets a
//      random token in a cookie it cannot read with scripts, and the
//      database keeps only the token's fingerprint.
// The rules (time limits, tries, the trail) live in the database:
// supabase/migrations/20261213131000_proposal_access.sql.
// These pure helpers are tested in tests/proposal-access.test.ts.
import { createHash, randomBytes, randomInt } from "node:crypto";

// The session cookie's name and how long it lasts (matches the database's 8 hours).
export const SESSION_COOKIE = "miodio_proposal";
export const SESSION_SECONDS = 8 * 60 * 60;

// A new 6-digit code, "000000" to "999999", from a secure random source.
export const makeOneTimeCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

// What a typed code may look like: exactly 6 digits (spaces are removed first).
export const cleanOneTimeCode = (typed: unknown): string | null => {
  const digits = typeof typed === "string" ? typed.replace(/\s+/g, "") : "";
  return /^\d{6}$/.test(digits) ? digits : null;
};

// The code's fingerprint, tied to its link so the same 6 digits on another
// proposal give a different fingerprint.
export const hashOneTimeCode = (linkHash: string, code: string) =>
  createHash("sha256").update(`${linkHash}:${code}`, "utf8").digest("hex");

// A new session token (43 URL-safe characters) and its fingerprint.
export const makeSessionToken = () => randomBytes(32).toString("base64url");
export const isSessionToken = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
export const hashSessionToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

// The email shown on the code page, partly hidden: "ann@example.com" -> "a**@example.com".
export function maskEmail(email: string | null | undefined): string {
  const [name, domain] = String(email ?? "").split("@");
  if (!name || !domain) return "";
  return `${name[0]}${"*".repeat(Math.max(name.length - 1, 2))}@${domain}`;
}
