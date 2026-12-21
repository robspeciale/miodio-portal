// Proposal links: the one link a client gets to review, sign and pay
// (the sign-and-pay flow rebuilt from miodio-sign, step 1).
//
// How a link is made and kept:
//   1. makeLinkCode() makes 32 random bytes, written as 43 URL-safe
//      characters. Nobody can guess it.
//   2. The database keeps only hashLinkCode(code), a SHA-256 fingerprint, to
//      find the proposal when the link is opened. A copied database alone
//      gives nobody a working link.
//   3. So the team can copy the link again later, the code is also sealed
//      with the vault's public key (src/lib/crypto/seal.ts), bound to its
//      quote's id, and opened only on the server.
// The pure helpers at the top are tested in tests/proposal-link.test.ts.
import { createHash, randomBytes } from "node:crypto";

// "MD-1001": how a proposal number is shown everywhere.
export const proposalLabel = (n: number | string | null | undefined) => (n == null ? "" : `MD-${n}`);

// A new link code: 43 URL-safe characters (256 random bits).
export const makeLinkCode = () => randomBytes(32).toString("base64url");

// What a link code looks like. Anything else is refused before any lookup.
export const isLinkCode = (code: unknown): code is string => typeof code === "string" && /^[A-Za-z0-9_-]{43}$/.test(code);

// Hex SHA-256 of a link code: what the database stores and searches by.
export const hashLinkCode = (code: string) => createHash("sha256").update(code, "utf8").digest("hex");

// The text bound into the sealed code, so a sealed code copied onto another
// proposal refuses to open.
export const linkContext = (quoteId: string) => `miodio-proposal-link:${quoteId}`;

// The client's address for a proposal. PAY_URL is the address that serves
// the proposal and payment pages (https://pay.miodiollc.com once its DNS
// record is in place).
export function proposalUrl(code: string, base = process.env.PAY_URL || "https://pay.miodiollc.com"): string {
  return `${base.replace(/\/$/, "")}/o/${code}`;
}
