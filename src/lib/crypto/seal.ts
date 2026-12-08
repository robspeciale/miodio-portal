// Post-quantum sealing for vault secrets (stage 0 proof).
//
// How a secret is protected, step by step:
//   1. A fresh random 256-bit "data key" encrypts the secret with AES-256-GCM.
//      (AES-256 is already considered safe against quantum computers.)
//   2. The data key itself is locked ("wrapped") with a key that only the
//      portal's master key can recover. That lock uses a HYBRID key exchange:
//      ML-KEM-768 (post-quantum) combined with X25519 (classic). An attacker
//      would have to break BOTH to get in.
//   3. "Associated data" (such as the org id and secret id) is bound into the
//      encryption, so a sealed secret copied onto another client's record
//      refuses to open.
// The master secret key lives only in a server environment variable.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { ml_kem768_x25519 as kem } from "@noble/post-quantum/hybrid.js";

const VERSION = 1; // stored with each sealed value so the format can change later
const INFO = "miodio-vault-v1"; // labels the derived key for this one purpose

export type SealedSecret = {
  v: number;
  kemCiphertext: string; // lets the master key recover the wrapping key
  wrappedKey: string;    // the data key, encrypted with the wrapping key
  wrapIv: string;
  iv: string;            // the secret, encrypted with the data key
  ciphertext: string;
};

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));

// AES-256-GCM encrypt: output = ciphertext + 16-byte tag.
function aesEncrypt(key: Uint8Array, iv: Uint8Array, plain: Uint8Array, aad: Uint8Array) {
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(aad);
  return new Uint8Array(Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]));
}

// AES-256-GCM decrypt. Throws if anything was changed (wrong key, data or aad).
function aesDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array, aad: Uint8Array) {
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAAD(aad);
  d.setAuthTag(data.subarray(data.length - 16));
  return new Uint8Array(Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]));
}

// Turns the hybrid shared secret into an AES key for this one purpose.
function wrappingKey(shared: Uint8Array, kemCiphertext: Uint8Array) {
  return new Uint8Array(hkdfSync("sha256", shared, kemCiphertext, INFO, 32));
}

// Creates a new master key pair. Run once; the secret key goes into Vercel's
// environment variables and never into the code or a chat.
export function generateMasterKeys() {
  const { publicKey, secretKey } = kem.keygen();
  return { publicKey: b64(publicKey), secretKey: b64(secretKey) };
}

// Seals a secret. Needs only the PUBLIC master key.
export function seal(plain: string, publicKeyB64: string, context: string): SealedSecret {
  const aad = new TextEncoder().encode(context);
  const dataKey = randomBytes(32);
  const iv = randomBytes(12);
  const ciphertext = aesEncrypt(dataKey, iv, new TextEncoder().encode(plain), aad);

  const { cipherText: kemCt, sharedSecret } = kem.encapsulate(unb64(publicKeyB64));
  const wrapIv = randomBytes(12);
  const wrappedKey = aesEncrypt(wrappingKey(sharedSecret, kemCt), wrapIv, dataKey, aad);
  dataKey.fill(0); // wipe the data key from memory as soon as it is wrapped

  return { v: VERSION, kemCiphertext: b64(kemCt), wrappedKey: b64(wrappedKey), wrapIv: b64(wrapIv), iv: b64(iv), ciphertext: b64(ciphertext) };
}

// Opens a sealed secret. Needs the SECRET master key and the same context.
export function open(sealed: SealedSecret, secretKeyB64: string, context: string): string {
  if (sealed.v !== VERSION) throw new Error("Unknown sealed format");
  const aad = new TextEncoder().encode(context);
  const kemCt = unb64(sealed.kemCiphertext);
  const shared = kem.decapsulate(kemCt, unb64(secretKeyB64));
  const dataKey = aesDecrypt(wrappingKey(shared, kemCt), unb64(sealed.wrapIv), unb64(sealed.wrappedKey), aad);
  const plain = aesDecrypt(dataKey, unb64(sealed.iv), unb64(sealed.ciphertext), aad);
  dataKey.fill(0);
  return new TextDecoder().decode(plain);
}
