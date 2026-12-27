// AI provider keys: checked with one tiny real call, then sealed exactly like
// a vault secret, and opened again only on the server for an AI call.
//
// Sealing reuses the vault's code and key pair (src/lib/crypto/seal.ts,
// src/lib/vault/keys.ts): a fresh AES-256-GCM key per secret, wrapped with
// ML-KEM-768 + X25519. The text bound into the encryption names the
// provider, so a sealed Anthropic key copied onto the OpenAI row refuses to
// open. The plain key is never stored, logged, put in an error or sent back
// to the browser; the screens see only its last 4 characters.
//
// Note: opening a key needs VAULT_SECRET_KEY, so every server function that
// makes an AI call needs it too (not only the vault's reveal step).
import "server-only";
import { open, seal, type SealedSecret } from "../crypto/seal";
import { readVaultKeyPair, readVaultPublicKey } from "../vault/keys";
import { ensureKeyRegistered, type RpcClient } from "../vault/service";
import type { AiProvider } from "./jobs";
import type { KeyTest, KeyTestFailure } from "./run";

export type KeyErrorCode =
  | "invalid"         // the key is empty, too long, has spaces, or an odd ending
  | "not_allowed"     // no llm.manage, or viewing as a client
  | "not_configured"  // the vault keys are missing on this server
  | "failed";         // anything else
export type KeyResult<T> = { ok: true; value: T } | { ok: false; code: KeyErrorCode }
  // The test call with the key did not work, and why (src/lib/ai/run.ts).
  | { ok: false; code: "key_failed"; reason: KeyTestFailure };
const fail = (code: KeyErrorCode): { ok: false; code: KeyErrorCode } => ({ ok: false, code });

// The text bound into the encryption of one provider's key.
export const providerKeyContext = (provider: AiProvider) => `miodio-llm/provider:${provider}`;

// Checks a pasted key. Returns it trimmed with its last 4 characters, or null.
// Keys are printable characters with no spaces, 8 to 500 long. The last 4
// must be letters, digits, "-" or "_" (the database checks the same).
export function checkApiKey(text: unknown): { key: string; last4: string } | null {
  const key = typeof text === "string" ? text.trim() : "";
  if (key.length < 8 || key.length > 500 || !/^[\x21-\x7e]+$/.test(key)) return null;
  const last4 = key.slice(-4);
  return /^[A-Za-z0-9_-]{4}$/.test(last4) ? { key, last4 } : null;
}

// Turns a database error into one of the codes above.
const codeFor = (error: { message: string; code?: string }): KeyErrorCode =>
  error.code === "42501" || /not allowed/i.test(error.message) ? "not_allowed" : "failed";

// Adds or replaces a provider's key.
//   db     the signed-in superadmin's client: the database checks llm.manage
//          and writes their name in the audit log;
//   admin  the server's secret-key client, only to register the vault's
//          public key (once per server);
//   test   makes one tiny real call with the key.
// The key is tested BEFORE it is sealed and saved.
export async function saveProviderKey(
  db: RpcClient,
  admin: RpcClient,
  input: { provider: AiProvider; key: string },
  test: (provider: AiProvider, key: string) => Promise<KeyTest>,
): Promise<KeyResult<"add" | "replace">> {
  const clean = checkApiKey(input.key);
  if (!clean) return fail("invalid");

  let keys;
  try {
    keys = readVaultPublicKey();
  } catch {
    return fail("not_configured");
  }

  // Ask the database first whether this person may manage providers at all,
  // so a refused person cannot use the screen to make test calls.
  const { data: allowed, error: canError } = await db.rpc("can", { perm: "llm.manage", target_org: null });
  if (canError || allowed !== true) return fail("not_allowed");

  const tested = await test(input.provider, clean.key);
  if (!tested.ok) return { ok: false, code: "key_failed", reason: tested.reason };
  if (!(await ensureKeyRegistered(admin, keys.publicKey, keys.fingerprint))) return fail("not_configured");

  const sealed = seal(clean.key, keys.publicKey, providerKeyContext(input.provider));
  // The address goes along: the database refuses the key when the company was
  // replaced by one at another address while the test was running.
  const { data, error } = await db.rpc("llm_company_key_save", {
    p_provider: input.provider, p_base_url: tested.baseUrl, p_key_last4: clean.last4, p_key: keys.fingerprint, p_sealed: sealed,
  });
  if (error) return fail(codeFor(error));
  return { ok: true, value: data === "replace" ? "replace" : "add" };
}

// Removes a provider's key. Needs llm.manage.
export async function removeProviderKey(db: RpcClient, provider: AiProvider): Promise<KeyResult<null>> {
  const { error } = await db.rpc("llm_provider_remove", { p_provider: provider });
  return error ? fail(codeFor(error)) : { ok: true, value: null };
}

// Opens a provider's key for one AI call (server's secret-key client).
// Null when the provider has no key, or this server cannot open it (vault
// keys missing, or the key was sealed with an older vault key pair).
export async function openProviderKey(admin: RpcClient, provider: AiProvider): Promise<string | null> {
  let pair;
  try {
    pair = readVaultKeyPair();
  } catch {
    return null;
  }
  const { data, error } = await admin.rpc("llm_provider_sealed", { p_provider: provider });
  const row = data as { key?: string; sealed?: SealedSecret } | null;
  if (error || !row?.sealed || row.key !== pair.fingerprint) return null;
  try {
    return open(row.sealed, pair.secretKey, providerKeyContext(provider));
  } catch {
    return null;
  }
}
