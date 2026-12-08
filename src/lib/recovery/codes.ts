// Two-factor recovery codes: making them, writing them down, and checking one.
// Plain functions with no database, so they can be tested alone
// (tests/recovery-codes.test.ts). The database side is in
// supabase/migrations/20261208001800_recovery_codes.sql.
//
// A code looks like "k7m2-x9qd": 8 characters in two groups of four.
// The characters are Crockford's base-32 alphabet in lower case (digits and
// letters without i, l, o and u), so nothing looks like anything else.
// Each code is 5 random bytes = 40 random bits, so 8 characters exactly.
//
// How codes are stored, and why scrypt:
//   A fast fingerprint such as SHA-256 is only safe for secrets too long to
//   guess (like our 256-bit invitation links). 40 bits is short: someone with
//   a copy of the table could try every possible code against a SHA-256 in
//   minutes on one graphics card. So each code gets its own random salt and a
//   deliberately slow, memory-hungry fingerprint (scrypt, N=16384, r=8, p=1:
//   about 16 MB and tens of milliseconds per try). Trying all 2^40 codes
//   against one stolen fingerprint would then take centuries of computer
//   time, and the salt means each code must be attacked on its own.
//   Guessing through the sign-in screen is capped at 5 tries per 15 minutes.
//   scrypt is built into Node (node:crypto), so no new package is needed.
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

export const CODE_COUNT = 10;
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"; // Crockford base 32, lower case
// What the person sees and types.
export const CODE_FORMAT = /^[0-9a-hjkmnp-tv-z]{4}-[0-9a-hjkmnp-tv-z]{4}$/;

// The slow-fingerprint settings. They are written into each stored value, so
// they can be raised later without breaking codes already handed out.
const N = 16384;
const R = 8;
const P = 1;
const KEY_LENGTH = 32;
const SALT_BYTES = 16;
// scrypt needs 128 * N * r bytes of memory (16 MB here); leave room above it.
const MAX_MEM = 64 * 1024 * 1024;

// 5 random bytes -> 8 base-32 characters -> "xxxx-xxxx".
function newCode(): string {
  // 40 bits fit easily in a JavaScript number (exact up to 53 bits).
  let value = randomBytes(5).readUIntBE(0, 5);
  let out = "";
  for (let i = 0; i < 8; i++) {
    out = ALPHABET[value % 32] + out; // the lowest 5 bits pick one character
    value = Math.floor(value / 32);
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

// A fresh set of 10 different codes.
export function newCodes(): string[] {
  const codes = new Set<string>();
  while (codes.size < CODE_COUNT) codes.add(newCode());
  return [...codes];
}

// What the person typed, tidied up: lower case, spaces and dashes removed,
// look-alike letters read as the digit they resemble (o -> 0, i and l -> 1),
// then the dash put back. Returns null if it cannot be a code.
export function normalizeCode(input: string): string | null {
  const plain = input.toLowerCase().replace(/[\s-]/g, "").replace(/o/g, "0").replace(/[il]/g, "1");
  if (!/^[0-9a-hjkmnp-tv-z]{8}$/.test(plain)) return null;
  return `${plain.slice(0, 4)}-${plain.slice(4)}`;
}

function scryptAsync(code: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  const options: ScryptOptions = { N: n, r, p, maxmem: MAX_MEM };
  return new Promise((resolve, reject) =>
    scrypt(code, salt, KEY_LENGTH, options, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

// The stored value for one code: "scrypt$N$r$p$<salt>$<fingerprint>".
export async function hashCode(code: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await scryptAsync(code, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

// Does this (already tidied) code match this stored value? The final
// comparison is constant-time (timingSafeEqual), so how long it takes says
// nothing about how close a guess was. An odd stored value never matches.
export async function codeMatches(code: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  // Only sane settings: never let a stored value ask for huge work.
  if (![n, r, p].every(Number.isInteger) || n < 1024 || n > 1048576 || r < 1 || r > 32 || p < 1 || p > 16) return false;
  const expected = Buffer.from(parts[5], "base64url");
  if (expected.length !== KEY_LENGTH) return false;
  const actual = await scryptAsync(code, Buffer.from(parts[4], "base64url"), n, r, p);
  return timingSafeEqual(actual, expected);
}

// Which stored code (by id) this code matches, or null. Every stored value is
// checked, even after a match, so the time taken does not depend on which
// code matched.
export async function findMatch(code: string, stored: { id: string; code_hash: string }[]): Promise<string | null> {
  const results = await Promise.all(stored.map((s) => codeMatches(code, s.code_hash)));
  const index = results.indexOf(true);
  return index === -1 ? null : stored[index].id;
}

