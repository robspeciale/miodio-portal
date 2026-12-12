// Makes a NEW vault key pair and prints it, for an admin to paste into
// Vercel's environment variables (Project > Settings > Environment Variables).
// Run it on your own computer, from the portal folder:
//
//   node --experimental-strip-types scripts/vault-keygen.ts
//
// Then, in Vercel:
//   VAULT_PUBLIC_KEY  paste the first value.
//   VAULT_SECRET_KEY  paste the second value and tick "Sensitive", so nobody
//                     can read it back from the dashboard.
// Rules for the secret half:
//   * never put it in the code, the database, a chat, an email or a ticket;
//   * clear your terminal after pasting it;
//   * keep one offline copy (for example in the company password manager):
//     if it is lost, every saved login sealed with this pair can never be
//     opened again.
// Do NOT replace a key pair that is already in use: logins sealed with the old
// pair would stop opening. Changing keys needs the rotation step (not built
// yet), which re-wraps each login's small key under the new pair.
//
// Nothing is saved to disk and nothing is sent anywhere.
import { ml_kem768_x25519 as kem } from "@noble/post-quantum/hybrid.js";

const { publicKey, secretKey } = kem.keygen();
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

console.log("New vault key pair (hybrid ML-KEM-768 + X25519).\n");
console.log(`VAULT_PUBLIC_KEY=${b64(publicKey)}\n`);
console.log(`VAULT_SECRET_KEY=${b64(secretKey)}\n`);
console.log("Paste both into Vercel now (mark VAULT_SECRET_KEY as Sensitive), then clear this terminal.");
