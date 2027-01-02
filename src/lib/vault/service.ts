// The vault's server code: save, reveal and delete a saved login, archive a
// client, and the daily clean-up. Server actions and jobs call these; the
// browser never does, and never receives a sealed secret.
//
// Each function takes the Supabase client to use:
//   db     the signed-in person's client (src/lib/supabase/server.ts), so the
//          database checks THEIR permission and writes THEIR name in the logs;
//   admin  the server's secret-key client (src/lib/supabase/admin.ts), only
//          for registering the vault key and for the scheduled clean-up.
// For example, in a server action:
//   const result = await saveLogin(await createClient(), createAdminClient(), input);
//
// Every function answers { ok: true, value } or { ok: false, code }. The code
// names what went wrong in a fixed word the screens translate
// (messages/en.json, "vault.errors"). No secret, sealed or plain, is ever
// logged or put in an error message.
import "server-only";
import { randomUUID } from "node:crypto";
import type { SealedSecret } from "../crypto/seal";
import { readVaultKeyPair, readVaultPublicKey } from "./keys";
import { checkLoginInput, openLogin, sealLogin, usernameHint, type LoginInput, type LoginValue } from "./sealing";

// The one Supabase method this code uses: calling a database function.
type RpcError = { message: string; code?: string };
export type RpcClient = {
  rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: RpcError | null }>;
};

export type VaultErrorCode =
  | "invalid"           // something typed is missing or too long
  | "reason"            // a reveal needs a reason of 10 to 500 characters
  | "not_allowed"       // no permission, wrong client, or viewing as a client
  | "fresh_two_factor"  // a reveal needs an authenticator code from the last 5 minutes
  | "not_configured"    // the vault keys are missing or do not match on this server
  | "failed";           // anything else
export type VaultResult<T> = { ok: true; value: T } | { ok: false; code: VaultErrorCode };

const fail = (code: VaultErrorCode): { ok: false; code: VaultErrorCode } => ({ ok: false, code });

// Turns a database error into one of the codes above.
// 42501 = insufficient_privilege, 23514 = check_violation (Postgres codes).
function codeFor(error: RpcError): VaultErrorCode {
  if (/fresh two-factor/i.test(error.message)) return "fresh_two_factor";
  if (/reason/i.test(error.message)) return "reason";
  if (error.code === "42501" || /not allowed|permission denied/i.test(error.message)) return "not_allowed";
  if (error.code === "23514") return "invalid";
  return "failed";
}

// Public keys already registered by this server process (by fingerprint), so
// registration costs one database call per key per process.
const registered = new Set<string>();

// Makes sure the database knows the public key we are about to seal with.
// Also used when sealing AI provider keys (src/lib/ai/keys.ts).
export async function ensureKeyRegistered(admin: RpcClient, publicKey: string, fingerprint: string) {
  if (registered.has(fingerprint)) return true;
  const { data, error } = await admin.rpc("vault_register_key", { p_public_key: publicKey });
  if (error || data !== fingerprint) return false;
  registered.add(fingerprint);
  return true;
}

// Adds a saved login, or replaces the secret of an existing one (pass its
// itemId). Needs vault.add for the organization.
export async function saveLogin(
  db: RpcClient,
  admin: RpcClient,
  // projectId: the project the login is for (null = all of the work). It
  // decides when the login is deleted (docs/review/retention.md).
  input: LoginInput & { orgId: string; itemId?: string; projectId?: string | null },
): Promise<VaultResult<{ itemId: string; action: "add" | "replace" }>> {
  const clean = checkLoginInput(input);
  if (!clean) return fail("invalid");

  let keys;
  try {
    keys = readVaultPublicKey();
  } catch {
    return fail("not_configured");
  }
  if (!(await ensureKeyRegistered(admin, keys.publicKey, keys.fingerprint))) return fail("not_configured");

  // A new login gets its id here, because the id is sealed into the secret.
  const itemId = input.itemId ?? randomUUID();
  const sealed = sealLogin({ username: clean.username ?? null, secret: clean.secret }, keys.publicKey, input.orgId, itemId);

  const { data, error } = await db.rpc("vault_save", {
    p_item: itemId,
    p_org: input.orgId,
    p_system_name: clean.systemName,
    p_username_hint: usernameHint(clean.username),
    p_type: clean.type,
    p_key: keys.fingerprint,
    p_sealed: sealed,
    p_project: input.projectId ?? null,
  });
  if (error) return fail(codeFor(error));
  return { ok: true, value: { itemId, action: data === "replace" ? "replace" : "add" } };
}

// Reveals a saved login to a team member, once. The database checks
// vault.reveal, the fresh two-factor code and the reason, and writes the
// access log and the audit entry BEFORE handing over the sealed secret; only
// then is it opened here, with the private key. The caller shows the value
// for 30 seconds and keeps no copy.
export async function revealLogin(db: RpcClient, itemId: string, reason: string): Promise<VaultResult<LoginValue>> {
  const why = typeof reason === "string" ? reason.trim() : "";
  if (why.length < 10 || why.length > 500) return fail("reason");

  // Load the keys first, so a server without them writes no access-log row.
  let keys;
  try {
    keys = readVaultKeyPair();
  } catch {
    return fail("not_configured");
  }

  const { data, error } = await db.rpc("vault_reveal", { p_item: itemId, p_reason: why });
  if (error) return fail(codeFor(error));
  const row = data as { org_id?: string; key?: string; sealed?: SealedSecret } | null;
  if (!row?.org_id || !row.sealed) return fail("failed");
  // Sealed with another key pair (an older one after a rotation): this
  // server does not hold that private key.
  if (row.key !== keys.fingerprint) return fail("not_configured");

  try {
    return { ok: true, value: openLogin(row.sealed, keys.secretKey, row.org_id, itemId) };
  } catch {
    return fail("failed");
  }
}

// Deletes a saved login and all its sealed versions. Needs vault.delete.
export async function deleteLogin(db: RpcClient, itemId: string): Promise<VaultResult<null>> {
  const { error } = await db.rpc("vault_delete", { p_item: itemId });
  return error ? fail(codeFor(error)) : { ok: true, value: null };
}

// An admin's "archive client" action: the organization becomes past and its
// work ends now. Its saved logins go 30 days later, or 30 days after an
// active care plan ends.
// Needs clients.manage.
export async function archiveOrganization(db: RpcClient, orgId: string): Promise<VaultResult<null>> {
  const { error } = await db.rpc("archive_organization", { p_org: orgId });
  return error ? fail(codeFor(error)) : { ok: true, value: null };
}

// For the daily job (/api/jobs/vault-purge): deletes every saved login whose
// own end date has passed and whose 30-day warning was sent and has run out.
// The database checks the dates itself. Returns how many logins were deleted.
export async function purgeExpiredLogins(admin: RpcClient): Promise<VaultResult<number>> {
  const { data, error } = await admin.rpc("vault_purge_expired");
  return error ? fail("failed") : { ok: true, value: Number(data) || 0 };
}
