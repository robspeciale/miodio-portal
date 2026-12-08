// What exactly the vault seals, and the checks on what a person types.
//
// A saved login is sealed as one small JSON value: {"u": username, "s": secret}.
// The username is sealed WITH the password because the team needs both to
// sign in; the list screens only ever see a masked hint of it
// (usernameHint below), stored in public.vault_items.
//
// The "context" binds the organization and the item into the encryption, so
// sealed bytes copied onto another login or another client refuse to open.
import "server-only";
import { open, seal, type SealedSecret } from "../crypto/seal";

export type VaultType = "login" | "api_key" | "other";
export const VAULT_TYPES: readonly VaultType[] = ["login", "api_key", "other"];

// What a person types when saving a login.
export type LoginInput = {
  systemName: string;          // e.g. "Stripe"
  type: VaultType;
  username?: string | null;    // optional (an API key has none)
  secret: string;              // the password or key
};

// What a reveal gives back.
export type LoginValue = { username: string | null; secret: string };

// Size limits. They match the database's checks with room to spare.
export const LIMITS = { systemName: 120, username: 320, secret: 4096 } as const;

// The text bound into the encryption for one login of one client.
export function vaultContext(orgId: string, itemId: string): string {
  return `miodio-vault/org:${orgId}/item:${itemId}`;
}

// Checks what was typed. Returns the cleaned values, or null if anything is
// missing, too long or of the wrong kind. (Screens show their own message.)
export function checkLoginInput(input: LoginInput): LoginInput | null {
  const systemName = typeof input.systemName === "string" ? input.systemName.trim() : "";
  const username = typeof input.username === "string" ? input.username.trim() : "";
  const secret = typeof input.secret === "string" ? input.secret : "";
  if (!systemName || systemName.length > LIMITS.systemName) return null;
  if (username.length > LIMITS.username) return null;
  // The secret is kept exactly as typed (spaces can matter), but must not be blank.
  if (!secret.trim() || secret.length > LIMITS.secret) return null;
  if (!VAULT_TYPES.includes(input.type)) return null;
  return { systemName, type: input.type, username: username || null, secret };
}

// A masked hint of a username for the list screens:
//   "robert@miodio.com" -> "ro***@miodio.com", "admin" -> "ad***".
// Short names show only their first letter.
export function usernameHint(username: string | null | undefined): string | null {
  if (!username) return null;
  const at = username.lastIndexOf("@");
  const name = at > 0 ? username.slice(0, at) : username;
  const domain = at > 0 ? username.slice(at) : "";
  const shown = name.length > 4 ? name.slice(0, 2) : name.slice(0, 1);
  return `${shown}***${domain}`.slice(0, 120);
}

// Seals one login with the PUBLIC key. The plain value lives only in memory.
export function sealLogin(value: LoginValue, publicKey: string, orgId: string, itemId: string): SealedSecret {
  const plain = JSON.stringify({ u: value.username, s: value.secret });
  return seal(plain, publicKey, vaultContext(orgId, itemId));
}

// Opens one login with the SECRET key. Throws if the key, the client or the
// item does not match, or if the sealed bytes were changed in any way.
export function openLogin(sealed: SealedSecret, secretKey: string, orgId: string, itemId: string): LoginValue {
  const parsed = JSON.parse(open(sealed, secretKey, vaultContext(orgId, itemId))) as { u?: unknown; s?: unknown };
  if (typeof parsed.s !== "string") throw new Error("Unexpected sealed value");
  return { username: typeof parsed.u === "string" ? parsed.u : null, secret: parsed.s };
}
