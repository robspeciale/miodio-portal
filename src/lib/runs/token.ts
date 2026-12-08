// The secret key each automation uses to report its runs.
//
// A key looks like:  mdr_<key id: 32 hex characters>_<secret: 43 characters>
//   * "mdr_" marks it as a MioDio run key (easy to spot if one leaks).
//   * The key id is not secret. It finds the key's row in the database.
//   * The secret is 32 random bytes. The database keeps only its SHA-256
//     hash, so a copied database cannot be used to report fake runs.
// Checking a key: hash the secret that was sent and compare it with the
// stored hash in CONSTANT time (timingSafeEqual), so the time the check
// takes gives an attacker no hint about how close a guess was.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

const TOKEN_PATTERN = /^mdr_([0-9a-f]{32})_([A-Za-z0-9_-]{43})$/;

// SHA-256 of the secret part, as 64 hex characters (what the database stores).
export function hashRunSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

// Makes a new key. `token` is shown ONCE to the team member who issued it, to
// paste into the automation; only keyId and tokenHash are stored.
export function newRunToken() {
  const keyId = randomUUID();
  const secret = randomBytes(32).toString("base64url"); // 43 characters
  return { keyId, token: `mdr_${keyId.replaceAll("-", "")}_${secret}`, tokenHash: hashRunSecret(secret) };
}

// Splits a key into its id (as a uuid) and secret. Null if it is not a key.
export function parseRunToken(token: string | null | undefined): { keyId: string; secret: string } | null {
  const m = TOKEN_PATTERN.exec(token ?? "");
  if (!m) return null;
  const h = m[1];
  const keyId = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  return { keyId, secret: m[2] };
}

// Reads "Authorization: Bearer <key>". Null if missing or malformed.
export function tokenFromHeader(header: string | null): { keyId: string; secret: string } | null {
  const m = /^Bearer ([^\s]+)$/.exec(header?.trim() ?? "");
  return m ? parseRunToken(m[1]) : null;
}

// A hash that matches no secret. Used when the key id is unknown, so that
// case takes the same work as a wrong secret.
const NO_MATCH = "0".repeat(64);

// Does this secret match the stored hash? Constant-time comparison.
// storedHash null (unknown key id) is still compared, against NO_MATCH.
export function secretMatches(secret: string, storedHash: string | null): boolean {
  const known = typeof storedHash === "string" && /^[0-9a-f]{64}$/.test(storedHash);
  const expected = Buffer.from(known ? storedHash : NO_MATCH, "hex");
  const actual = Buffer.from(hashRunSecret(secret), "hex");
  return timingSafeEqual(actual, expected) && known;
}
