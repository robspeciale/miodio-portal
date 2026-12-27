// Unit tests for AI provider keys (src/lib/ai/keys.ts): a pasted key is
// checked, tested with one call, sealed with the vault's own code and key
// pair, and opened only for the provider it was sealed for. The database is
// a small fake that records each call; the test call is pretend.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { generateMasterKeys, open, type SealedSecret } from "../src/lib/crypto/seal";
import { keyFingerprint } from "../src/lib/vault/keys";
import type { RpcClient } from "../src/lib/vault/service";
import { checkApiKey, openProviderKey, providerKeyContext, removeProviderKey, saveProviderKey } from "../src/lib/ai/keys";

const keys = generateMasterKeys();
const fingerprint = keyFingerprint(new Uint8Array(Buffer.from(keys.publicKey, "base64")));
const KEY = "sk-ant-api03-abcdefghijklmnop-Wx9z";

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

beforeEach(() => {
  vi.stubEnv("VAULT_PUBLIC_KEY", keys.publicKey);
  vi.stubEnv("VAULT_SECRET_KEY", keys.secretKey);
});
afterEach(() => vi.unstubAllEnvs());

describe("checking a pasted key", () => {
  it("keeps a clean key and its last 4 characters", () => {
    expect(checkApiKey(`  ${KEY}\n`)).toEqual({ key: KEY, last4: "Wx9z" });
  });
  it("refuses empty, short, spaced, too long or odd-ending keys", () => {
    for (const bad of ["", "short", "has a space in it", "x".repeat(501), "sk-abcdefgh/+==", 42]) {
      expect(checkApiKey(bad)).toBeNull();
    }
  });
});

describe("saving a key", () => {
  it("tests the key first, then seals it so only this provider's context opens it", async () => {
    const db = fakeDb({ can: { data: true }, llm_company_key_save: { data: "add" } });
    const admin = fakeDb({ vault_register_key: { data: fingerprint } });
    const test = vi.fn(async () => ({ ok: true, baseUrl: null }) as const);
    const result = await saveProviderKey(db.client, admin.client, { provider: "anthropic", key: KEY }, test);
    expect(result).toEqual({ ok: true, value: "add" });
    expect(test).toHaveBeenCalledWith("anthropic", KEY);

    const save = db.calls.find((c) => c.fn === "llm_company_key_save")!;
    expect(save.args).toMatchObject({ p_provider: "anthropic", p_key_last4: "Wx9z", p_key: fingerprint });
    // The database receives sealed bytes only.
    expect(JSON.stringify(db.calls)).not.toContain("abcdefghijklmnop");
    const sealed = save.args!.p_sealed as SealedSecret;
    expect(open(sealed, keys.secretKey, providerKeyContext("anthropic"))).toBe(KEY);
    expect(() => open(sealed, keys.secretKey, providerKeyContext("openai"))).toThrow();
  });

  it("a key whose test call fails is not saved", async () => {
    const db = fakeDb({ can: { data: true } });
    const admin = fakeDb({ vault_register_key: { data: fingerprint } });
    expect(await saveProviderKey(db.client, admin.client, { provider: "openai", key: KEY }, async () => ({ ok: false, reason: "refused" }) as const))
      .toEqual({ ok: false, code: "key_failed", reason: "refused" });
    expect(db.calls.map((c) => c.fn)).toEqual(["can"]);
  });

  it("someone without llm.manage cannot even trigger a test call", async () => {
    const db = fakeDb({ can: { data: false } });
    const test = vi.fn(async () => ({ ok: true, baseUrl: null }) as const);
    expect(await saveProviderKey(db.client, fakeDb({}).client, { provider: "google", key: KEY }, test))
      .toEqual({ ok: false, code: "not_allowed" });
    expect(test).not.toHaveBeenCalled();
  });

  it("a malformed key or a server without vault keys stops before anything else", async () => {
    const db = fakeDb({ can: { data: true } });
    const test = vi.fn(async () => ({ ok: true, baseUrl: null }) as const);
    expect(await saveProviderKey(db.client, fakeDb({}).client, { provider: "google", key: "bad key" }, test))
      .toEqual({ ok: false, code: "invalid" });
    vi.stubEnv("VAULT_PUBLIC_KEY", "");
    expect(await saveProviderKey(db.client, fakeDb({}).client, { provider: "google", key: KEY }, test))
      .toEqual({ ok: false, code: "not_configured" });
    expect(test).not.toHaveBeenCalled();
    expect(db.calls).toEqual([]);
  });

  it("a refusal from the database is 'not_allowed'", async () => {
    const db = fakeDb({ can: { data: true }, llm_company_key_save: { error: { message: "Not allowed to manage AI providers", code: "42501" } } });
    const admin = fakeDb({ vault_register_key: { data: fingerprint } });
    expect(await saveProviderKey(db.client, admin.client, { provider: "anthropic", key: KEY }, async () => ({ ok: true, baseUrl: null }) as const))
      .toEqual({ ok: false, code: "not_allowed" });
  });

  it("removing a key asks the database, which checks llm.manage", async () => {
    const db = fakeDb({});
    expect(await removeProviderKey(db.client, "openai")).toEqual({ ok: true, value: null });
    expect(db.calls).toEqual([{ fn: "llm_provider_remove", args: { p_provider: "openai" } }]);
  });
});

describe("opening a key for a call", () => {
  it("opens the sealed key with the vault's private key", async () => {
    const db = fakeDb({ can: { data: true }, llm_company_key_save: { data: "add" } });
    await saveProviderKey(db.client, fakeDb({ vault_register_key: { data: fingerprint } }).client,
      { provider: "google", key: KEY }, async () => ({ ok: true, baseUrl: null }) as const);
    const sealed = db.calls.find((c) => c.fn === "llm_company_key_save")!.args!.p_sealed;
    const admin = fakeDb({ llm_provider_sealed: { data: { key: fingerprint, sealed } } });
    expect(await openProviderKey(admin.client, "google")).toBe(KEY);
    // Copied onto another provider's row, it does not open.
    expect(await openProviderKey(admin.client, "openai")).toBeNull();
  });

  it("answers null for no key, another key pair, or a server without the private key", async () => {
    expect(await openProviderKey(fakeDb({}).client, "anthropic")).toBeNull();
    expect(await openProviderKey(fakeDb({ llm_provider_sealed: { data: { key: "0".repeat(64), sealed: {} } } }).client, "anthropic")).toBeNull();
    vi.stubEnv("VAULT_SECRET_KEY", "");
    expect(await openProviderKey(fakeDb({ llm_provider_sealed: { data: { key: fingerprint, sealed: {} } } }).client, "anthropic")).toBeNull();
  });
});
