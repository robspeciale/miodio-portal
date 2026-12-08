// Unit tests for the vault's server code (src/lib/vault). No Supabase needed:
// the database is replaced by a small fake that records each call.
import { beforeEach, describe, expect, it, vi } from "vitest";

// "server-only" refuses to load outside Next's server build; here it is a no-op.
vi.mock("server-only", () => ({}));

import { generateMasterKeys } from "../src/lib/crypto/seal";
import { keyFingerprint, readVaultKeyPair, readVaultPublicKey, VaultKeyError } from "../src/lib/vault/keys";
import { checkLoginInput, openLogin, sealLogin, usernameHint } from "../src/lib/vault/sealing";
import { deleteLogin, revealLogin, saveLogin, type RpcClient } from "../src/lib/vault/service";

const ORG_A = "a0000000-0000-4000-8000-00000000000a";
const ORG_B = "b0000000-0000-4000-8000-00000000000b";
const ITEM = "d0000000-0000-4000-8000-000000000001";

const keys = generateMasterKeys();
const fingerprint = keyFingerprint(new Uint8Array(Buffer.from(keys.publicKey, "base64")));

// A fake Supabase client: answers each function by name and records the calls.
function fakeDb(answers: Record<string, { data?: unknown; error?: { message: string; code?: string } }>) {
  const calls: { fn: string; args?: Record<string, unknown> }[] = [];
  const client: RpcClient = {
    rpc: async (fn, args) => {
      calls.push({ fn, args });
      const a = answers[fn] ?? {};
      return { data: a.data ?? null, error: a.error ?? null };
    },
  };
  return { client, calls };
}

describe("vault keys from the environment", () => {
  it("reads a matching pair and names it by its fingerprint", () => {
    const env = { VAULT_PUBLIC_KEY: keys.publicKey, VAULT_SECRET_KEY: keys.secretKey };
    expect(readVaultKeyPair(env)).toEqual({ ...keys, fingerprint });
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses missing, malformed or short keys, without showing the value", () => {
    expect(() => readVaultPublicKey({})).toThrow(VaultKeyError);
    expect(() => readVaultPublicKey({ VAULT_PUBLIC_KEY: "not base64!" })).toThrow(/not base64/);
    expect(() => readVaultPublicKey({ VAULT_PUBLIC_KEY: "AAAA" })).toThrow(/wrong length/);
    expect(() => readVaultKeyPair({ VAULT_PUBLIC_KEY: keys.publicKey })).toThrow(/VAULT_SECRET_KEY is not set/);
    try {
      readVaultKeyPair({ VAULT_PUBLIC_KEY: keys.publicKey, VAULT_SECRET_KEY: "AAAA" });
    } catch (e) {
      expect((e as Error).message).not.toContain("AAAA");
    }
  });

  it("refuses two halves of different pairs", () => {
    const other = generateMasterKeys();
    expect(() => readVaultKeyPair({ VAULT_PUBLIC_KEY: keys.publicKey, VAULT_SECRET_KEY: other.secretKey }))
      .toThrow(/not one pair/);
  });
});

describe("sealing a login", () => {
  it("opens what it sealed, username included", () => {
    const sealed = sealLogin({ username: "rob@miodio.com", secret: "hunter2" }, keys.publicKey, ORG_A, ITEM);
    expect(openLogin(sealed, keys.secretKey, ORG_A, ITEM)).toEqual({ username: "rob@miodio.com", secret: "hunter2" });
    expect(JSON.stringify(sealed)).not.toMatch(/hunter2|rob@miodio/);
  });

  it("refuses to open on another client or another item", () => {
    const sealed = sealLogin({ username: null, secret: "x" }, keys.publicKey, ORG_A, ITEM);
    expect(() => openLogin(sealed, keys.secretKey, ORG_B, ITEM)).toThrow();
    expect(() => openLogin(sealed, keys.secretKey, ORG_A, "d0000000-0000-4000-8000-000000000002")).toThrow();
  });

  it("masks usernames for the list screens", () => {
    expect(usernameHint("robert@miodio.com")).toBe("ro***@miodio.com");
    expect(usernameHint("admin")).toBe("ad***");
    expect(usernameHint("bob")).toBe("b***");
    expect(usernameHint("")).toBeNull();
  });

  it("checks what was typed", () => {
    const ok = { systemName: " Stripe ", type: "login" as const, username: " rob ", secret: " pw " };
    expect(checkLoginInput(ok)).toEqual({ systemName: "Stripe", type: "login", username: "rob", secret: " pw " });
    expect(checkLoginInput({ ...ok, secret: "   " })).toBeNull();
    expect(checkLoginInput({ ...ok, systemName: "" })).toBeNull();
    expect(checkLoginInput({ ...ok, secret: "x".repeat(4097) })).toBeNull();
    expect(checkLoginInput({ ...ok, type: "password" as never })).toBeNull();
  });
});

describe("vault service", () => {
  beforeEach(() => {
    vi.stubEnv("VAULT_PUBLIC_KEY", keys.publicKey);
    vi.stubEnv("VAULT_SECRET_KEY", keys.secretKey);
  });

  it("save: registers the key, then sends only sealed bytes and a masked hint", async () => {
    const admin = fakeDb({ vault_register_key: { data: fingerprint } });
    const db = fakeDb({ vault_save: { data: "add" } });
    const result = await saveLogin(db.client, admin.client, {
      orgId: ORG_A, systemName: "Stripe", type: "login", username: "robert@miodio.com", secret: "hunter2",
    });
    expect(result.ok).toBe(true);
    const args = db.calls[0].args!;
    expect(args.p_org).toBe(ORG_A);
    expect(args.p_key).toBe(fingerprint);
    expect(args.p_username_hint).toBe("ro***@miodio.com");
    // The plain secret and the full username never leave the server.
    expect(JSON.stringify(db.calls)).not.toMatch(/hunter2|robert@/);
    // The sealed value opens again with the private key, for this item only.
    const itemId = (result as { value: { itemId: string } }).value.itemId;
    expect(openLogin(args.p_sealed as never, keys.secretKey, ORG_A, itemId).secret).toBe("hunter2");
  });

  it("save: refuses bad input before touching the database", async () => {
    const admin = fakeDb({});
    const db = fakeDb({});
    expect(await saveLogin(db.client, admin.client, { orgId: ORG_A, systemName: "", type: "login", secret: "x" }))
      .toEqual({ ok: false, code: "invalid" });
    expect(db.calls).toEqual([]);
  });

  it("save: without keys on the server, nothing is sent", async () => {
    vi.stubEnv("VAULT_PUBLIC_KEY", "");
    const db = fakeDb({});
    expect(await saveLogin(db.client, fakeDb({}).client, { orgId: ORG_A, systemName: "S", type: "login", secret: "x" }))
      .toEqual({ ok: false, code: "not_configured" });
    expect(db.calls).toEqual([]);
  });

  it("save: a database refusal becomes not_allowed", async () => {
    const db = fakeDb({ vault_save: { error: { message: "Not allowed to save a login here", code: "42501" } } });
    const admin = fakeDb({ vault_register_key: { data: fingerprint } });
    expect(await saveLogin(db.client, admin.client, { orgId: ORG_B, systemName: "S", type: "login", secret: "x" }))
      .toEqual({ ok: false, code: "not_allowed" });
  });

  it("reveal: opens the sealed secret the database hands over", async () => {
    const sealed = sealLogin({ username: "rob", secret: "pa55" }, keys.publicKey, ORG_A, ITEM);
    const db = fakeDb({ vault_reveal: { data: { org_id: ORG_A, key: fingerprint, sealed } } });
    expect(await revealLogin(db.client, ITEM, "Fixing the Stripe webhook")).toEqual({
      ok: true, value: { username: "rob", secret: "pa55" },
    });
    expect(db.calls[0]).toEqual({ fn: "vault_reveal", args: { p_item: ITEM, p_reason: "Fixing the Stripe webhook" } });
  });

  it("reveal: needs a reason, and no reason means no database call (so no log row)", async () => {
    const db = fakeDb({});
    expect(await revealLogin(db.client, ITEM, "  short  ")).toEqual({ ok: false, code: "reason" });
    expect(db.calls).toEqual([]);
  });

  it("reveal: maps the database's refusals", async () => {
    const stale = fakeDb({ vault_reveal: { error: { message: "A fresh two-factor check is needed", code: "42501" } } });
    expect(await revealLogin(stale.client, ITEM, "Fixing the Stripe webhook")).toEqual({ ok: false, code: "fresh_two_factor" });
    const denied = fakeDb({ vault_reveal: { error: { message: "Not allowed to reveal this login", code: "42501" } } });
    expect(await revealLogin(denied.client, ITEM, "Fixing the Stripe webhook")).toEqual({ ok: false, code: "not_allowed" });
  });

  it("reveal: a secret moved to another client does not open", async () => {
    const sealed = sealLogin({ username: null, secret: "pa55" }, keys.publicKey, ORG_A, ITEM);
    const db = fakeDb({ vault_reveal: { data: { org_id: ORG_B, key: fingerprint, sealed } } });
    expect(await revealLogin(db.client, ITEM, "Fixing the Stripe webhook")).toEqual({ ok: false, code: "failed" });
  });

  it("reveal: a secret sealed with another key pair is reported, not attempted", async () => {
    const sealed = sealLogin({ username: null, secret: "pa55" }, keys.publicKey, ORG_A, ITEM);
    const db = fakeDb({ vault_reveal: { data: { org_id: ORG_A, key: "f".repeat(64), sealed } } });
    expect(await revealLogin(db.client, ITEM, "Fixing the Stripe webhook")).toEqual({ ok: false, code: "not_configured" });
  });

  it("reveal: without the private key on this server, the database is not asked", async () => {
    vi.stubEnv("VAULT_SECRET_KEY", "");
    const db = fakeDb({});
    expect(await revealLogin(db.client, ITEM, "Fixing the Stripe webhook")).toEqual({ ok: false, code: "not_configured" });
    expect(db.calls).toEqual([]);
  });

  it("delete: passes the item and maps a refusal", async () => {
    const ok = fakeDb({});
    expect(await deleteLogin(ok.client, ITEM)).toEqual({ ok: true, value: null });
    expect(ok.calls[0]).toEqual({ fn: "vault_delete", args: { p_item: ITEM } });
    const denied = fakeDb({ vault_delete: { error: { message: "Not allowed to delete this login", code: "42501" } } });
    expect(await deleteLogin(denied.client, ITEM)).toEqual({ ok: false, code: "not_allowed" });
  });
});
