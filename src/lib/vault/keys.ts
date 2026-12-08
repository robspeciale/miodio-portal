// Loads the vault's key pair from server-only environment variables.
//
// The vault seals each secret with the PUBLIC key and opens it with the
// SECRET (private) key (see src/lib/crypto/seal.ts). Where each half lives:
//   VAULT_PUBLIC_KEY  needed to save a login. Not secret, but kept on the
//                     server so the browser never seals anything itself.
//   VAULT_SECRET_KEY  needed only to reveal a login. Lives ONLY in Vercel's
//                     environment variables (marked "Sensitive"). Never in the
//                     database, the code, a log or a chat.
// Make a new pair with scripts/vault-keygen.ts.
//
// The database stores only the public half (private.vault_keys), under a
// short name: its "fingerprint", the hex SHA-256 of the public key bytes.
// Each sealed secret records the fingerprint of the key that sealed it.
import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { ml_kem768_x25519 as kem } from "@noble/post-quantum/hybrid.js";

// Byte sizes of the hybrid ML-KEM-768 + X25519 keys (the library's own
// kem.lengths says the same; the database checks 1216 too).
const PUBLIC_KEY_BYTES = 1216;
const SECRET_KEY_BYTES = 32;

// Thrown when the keys are missing or wrong. The message names the variable,
// never its value.
export class VaultKeyError extends Error {}

type Env = Record<string, string | undefined>;

// Base64 text -> bytes, only if it is clean base64 of exactly `size` bytes.
function decodeKey(value: string | undefined, size: number, name: string): Uint8Array {
  const text = value?.trim() ?? "";
  if (!text) throw new VaultKeyError(`${name} is not set`);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw new VaultKeyError(`${name} is not base64`);
  const bytes = new Uint8Array(Buffer.from(text, "base64"));
  if (bytes.length !== size) throw new VaultKeyError(`${name} has the wrong length`);
  return bytes;
}

// The short name of a public key: hex SHA-256 of its bytes. The database
// computes the same value in public.vault_register_key.
export function keyFingerprint(publicKey: Uint8Array): string {
  return createHash("sha256").update(publicKey).digest("hex");
}

// For saving: the public key (base64, as seal() wants it) and its fingerprint.
export function readVaultPublicKey(env: Env = process.env) {
  const bytes = decodeKey(env.VAULT_PUBLIC_KEY, PUBLIC_KEY_BYTES, "VAULT_PUBLIC_KEY");
  return { publicKey: Buffer.from(bytes).toString("base64"), fingerprint: keyFingerprint(bytes) };
}

// For revealing: both halves. Checks that the two belong together (the
// public key can be worked out from the secret one), so a mix-up between
// two pairs is caught here, not by a failed reveal later.
export function readVaultKeyPair(env: Env = process.env) {
  const { publicKey, fingerprint } = readVaultPublicKey(env);
  const secret = decodeKey(env.VAULT_SECRET_KEY, SECRET_KEY_BYTES, "VAULT_SECRET_KEY");
  const derived = kem.getPublicKey(secret);
  const expected = new Uint8Array(Buffer.from(publicKey, "base64"));
  if (derived.length !== expected.length || !timingSafeEqual(derived, expected)) {
    throw new VaultKeyError("VAULT_PUBLIC_KEY and VAULT_SECRET_KEY are not one pair");
  }
  return { publicKey, secretKey: Buffer.from(secret).toString("base64"), fingerprint };
}
