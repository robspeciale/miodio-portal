// Unit tests for proposal links (src/lib/agreements/proposal-link.ts and
// proposal-issue.ts): the code is random and URL-safe, only its hash and a
// sealed copy go to the database, and the sealed copy opens only for its
// own proposal. The database is a small fake that records each call.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createHash } from "node:crypto";
import { generateMasterKeys, open, type SealedSecret } from "../src/lib/crypto/seal";
import { keyFingerprint } from "../src/lib/vault/keys";
import type { RpcClient } from "../src/lib/vault/service";
import { hashLinkCode, isLinkCode, linkContext, makeLinkCode, proposalLabel, proposalUrl } from "../src/lib/agreements/proposal-link";
import { issueProposal, openProposalLink } from "../src/lib/agreements/proposal-issue";

const keys = generateMasterKeys();
const fingerprint = keyFingerprint(new Uint8Array(Buffer.from(keys.publicKey, "base64")));
const Q1 = "11111111-1111-4111-8111-111111111111";
const Q2 = "22222222-2222-4222-8222-222222222222";

// A pretend database: answers each function by name and remembers the calls.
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
  vi.stubEnv("PORTAL_URL", "https://portal.example.com/");
});
afterEach(() => vi.unstubAllEnvs());

describe("link codes", () => {
  it("are 43 URL-safe characters and never repeat", () => {
    const a = makeLinkCode();
    expect(isLinkCode(a)).toBe(true);
    expect(a).not.toBe(makeLinkCode());
  });

  it("refuses anything else before a lookup", () => {
    expect(isLinkCode("short")).toBe(false);
    expect(isLinkCode(`${"a".repeat(42)}/`)).toBe(false);
    expect(isLinkCode(null)).toBe(false);
  });

  it("hash to hex SHA-256", () => {
    expect(hashLinkCode("abc")).toBe(createHash("sha256").update("abc").digest("hex"));
  });

  it("make the client's address and the proposal label", () => {
    expect(proposalUrl("CODE")).toBe("https://portal.example.com/o/CODE");
    vi.stubEnv("PORTAL_URL", "");
    expect(proposalUrl("CODE")).toBe("https://app.miodiollc.com/o/CODE");
    expect(proposalLabel(1001)).toBe("MD-1001");
    expect(proposalLabel(null)).toBe("");
  });
});

describe("issuing", () => {
  it("sends the hash and a sealed copy, never the plain code", async () => {
    const db = fakeDb({ issue_proposal: { data: 1001 } });
    const admin = fakeDb({ vault_register_key: { data: fingerprint } });
    expect(await issueProposal(db.client, admin.client, Q1)).toEqual({ ok: true, proposalNumber: 1001 });
    const args = db.calls[0].args!;
    const code = open(args.p_code_sealed as SealedSecret, keys.secretKey, linkContext(Q1));
    expect(isLinkCode(code)).toBe(true);
    expect(args.p_code_hash).toBe(hashLinkCode(code));
    expect(args.p_vault_key).toBe(fingerprint);
    expect(JSON.stringify(args)).not.toContain(code);
  });

  it("passes on the database's refusal", async () => {
    const db = fakeDb({ issue_proposal: { error: { message: "Not allowed to issue this proposal", code: "42501" } } });
    const admin = fakeDb({ vault_register_key: { data: fingerprint } });
    const out = await issueProposal(db.client, admin.client, Q1);
    expect(out).toMatchObject({ ok: false, reason: "refused" });
  });

  it("refuses to issue without vault keys", async () => {
    vi.stubEnv("VAULT_PUBLIC_KEY", "");
    const db = fakeDb({});
    expect(await issueProposal(db.client, fakeDb({}).client, Q1)).toEqual({ ok: false, reason: "not_configured" });
    expect(db.calls).toEqual([]);
  });
});

describe("showing the link again", () => {
  it("opens the sealed code for its own proposal only", async () => {
    const db = fakeDb({ issue_proposal: { data: 1001 } });
    await issueProposal(db.client, fakeDb({ vault_register_key: { data: fingerprint } }).client, Q1);
    const row = { code_sealed: db.calls[0].args!.p_code_sealed as SealedSecret, vault_key: fingerprint };
    const url = await openProposalLink(async () => row, Q1);
    expect(url).toMatch(/^https:\/\/portal\.example\.com\/o\/[A-Za-z0-9_-]{43}$/);
    // The same sealed code copied onto another proposal does not open.
    expect(await openProposalLink(async () => row, Q2)).toBeNull();
    // Sealed with another vault key, or no link at all: nothing to show.
    expect(await openProposalLink(async () => ({ ...row, vault_key: "0".repeat(64) }), Q1)).toBeNull();
    expect(await openProposalLink(async () => null, Q1)).toBeNull();
  });
});
