// The document seal (src/lib/agreements/seal) and the proposal path of the
// steps after signing, with a pretend time-stamping service on this machine
// (tests/support/fake-tsa.ts): nothing leaves this computer.
//
// What it proves:
//   * the first seal makes MioDio's key once, sealed with the vault key;
//     the next run reads the same key back (and a race uses the winner's);
//   * a sealed PDF's signature covers the whole file around its own slot,
//     its message digest matches, and it verifies with the certificate;
//   * the outside timestamp is read back (time and service name);
//   * with no time-stamping service answering, the file is still sealed;
//   * a signed proposal's PDF is sealed and saved with its seal facts, and
//     no deposit invoice is made (payment happens on the link page).
import { createHash, createVerify } from "node:crypto";
import forge from "node-forge";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { withFakeTimestampServers } from "./support/fake-tsa";

vi.mock("server-only", () => ({}));
const { generateMasterKeys } = await import("../src/lib/crypto/seal");
const { keyFingerprint } = await import("../src/lib/vault/keys");
const { getSealer, sealPdf, timestampOf } = await import("../src/lib/agreements/seal/service");
const { afterContractSigned } = await import("../src/lib/agreements/after-sign");
type Store = import("../src/lib/agreements/seal/service").SealKeyStore;
type Row = import("../src/lib/agreements/seal/service").SealKeyRow;
type Deps = import("../src/lib/agreements/after-sign").AfterSignDeps;
type Bundle = import("../src/lib/agreements/after-sign").SignedBundle;

// A vault key pair, as the server reads it from its environment.
const keys = generateMasterKeys();
const env = {
  VAULT_PUBLIC_KEY: keys.publicKey,
  VAULT_SECRET_KEY: keys.secretKey,
};

// A pretend public.seal_keys table: one active key at most.
function memoryStore(): Store & { rows: Row[] } {
  const rows: Row[] = [];
  return {
    rows,
    active: async () => rows[0] ?? null,
    add: async (row) => {
      if (rows.length) return false;
      rows.push(row);
      return true;
    },
  };
}

// A one-page PDF to seal.
async function smallPdf() {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]).drawText("Signed agreement");
  return doc;
}

// Pulls the seal out of a sealed PDF: the byte range and the CMS bytes.
function sealOf(bytes: Uint8Array) {
  const text = Buffer.from(bytes).toString("latin1");
  const m = /\/ByteRange \[(\d+) (\d+) (\d+) (\d+)\s*\]/.exec(text)!;
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  const hex = text.slice(b + 1, c - 1).replace(/0+$/, "");
  const cms = Buffer.from(hex.length % 2 ? `${hex}0` : hex, "hex");
  return { range: [a, b, c, d] as const, cms };
}

describe("the document seal", () => {
  it("makes MioDio's key once, sealed with the vault key, and reads it back", async () => {
    const store = memoryStore();
    const first = await getSealer(store, env);
    expect(store.rows).toHaveLength(1);
    const row = store.rows[0]!;
    // The private key is never stored in the clear.
    expect(JSON.stringify(row.private_key_sealed)).not.toContain("PRIVATE KEY");
    expect(row.vault_key).toBe(keyFingerprint(new Uint8Array(Buffer.from(keys.publicKey, "base64"))));
    expect(row.certificate_pem).toContain("BEGIN CERTIFICATE");
    expect(forge.pki.certificateFromPem(row.certificate_pem).subject.getField("CN").value).toBe("MioDio LLC Document Seal");

    const again = await getSealer(store, env);
    expect(store.rows).toHaveLength(1);
    expect(again.certSha256).toBe(first.certSha256);
    expect(again.identity.privateKeyPem).toBe(first.identity.privateKeyPem);
  }, 60_000);

  it("uses the other server's key when two make one at once", async () => {
    // Another server's key, already saved.
    const winnerStore = memoryStore();
    await getSealer(winnerStore, env);
    const winnerRow = winnerStore.rows[0]!;
    // This server sees no key at first, then loses the race to add one.
    const active = vi.fn<Store["active"]>().mockResolvedValueOnce(null).mockResolvedValueOnce(winnerRow);
    const got = await getSealer({ active, add: async () => false }, env);
    expect(got.identity.certificateChainPem[0]).toBe(winnerRow.certificate_pem);
  }, 60_000);

  it("seals the whole file, with an outside timestamp", async () => {
    const sealer = await getSealer(memoryStore(), env);
    await withFakeTimestampServers([{}], async (urls) => {
      const sealed = await sealPdf(await smallPdf(), sealer, { reason: "Test", timestampUrl: urls[0]! });
      const { range, cms } = sealOf(sealed.bytes);
      // The range starts at 0 and ends at the end of the file.
      expect(range[0]).toBe(0);
      expect(range[2] + range[3]).toBe(sealed.bytes.length);
      expect(sealed.sha256).toBe(createHash("sha256").update(sealed.bytes).digest("hex"));

      // The message digest inside the seal is the SHA-256 of the covered bytes.
      const covered = Buffer.concat([
        Buffer.from(sealed.bytes.subarray(range[0], range[1])),
        Buffer.from(sealed.bytes.subarray(range[2], range[2] + range[3])),
      ]);
      const digest = createHash("sha256").update(covered).digest();
      const msg = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(cms.toString("binary"))) as unknown as {
        rawCapture: { authenticatedAttributes: forge.asn1.Asn1[]; signature: string };
      };
      const attrs = msg.rawCapture.authenticatedAttributes;
      const md = attrs.map((a) => a.value as forge.asn1.Asn1[])
        .find((v) => forge.asn1.derToOid(v[0]!.value as string) === "1.2.840.113549.1.9.4")!;
      const mdValue = ((md[1]!.value as forge.asn1.Asn1[])[0]!.value) as string;
      expect(Buffer.from(mdValue, "binary").equals(digest)).toBe(true);

      // The signature over the attributes verifies with the seal certificate.
      const setOfAttrs = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attrs);
      const verify = createVerify("sha256");
      verify.update(Buffer.from(forge.asn1.toDer(setOfAttrs).getBytes(), "binary"));
      expect(verify.verify(sealer.identity.certificateChainPem[0]!, Buffer.from(msg.rawCapture.signature, "binary"))).toBe(true);

      // The outside timestamp is there, from the pretend service, just now.
      expect(sealed.timestamp).not.toBeNull();
      expect(Math.abs(Date.parse(sealed.timestamp!.at) - Date.now())).toBeLessThan(60_000);
      expect(sealed.timestamp!.authority.length).toBeGreaterThan(0);
      expect(timestampOf(cms)).toEqual(sealed.timestamp);
    });
  }, 60_000);

  it("still seals when no time-stamping service answers", async () => {
    const sealer = await getSealer(memoryStore(), env);
    await withFakeTimestampServers([{ status: 503 }], async (urls) => {
      const missing = vi.fn();
      const sealed = await sealPdf(await smallPdf(), sealer, { reason: "Test", timestampUrl: urls[0]!, onNoTimestamp: missing });
      expect(missing).toHaveBeenCalledOnce();
      expect(sealed.timestamp).toBeNull();
      expect(sealOf(sealed.bytes).cms.length).toBeGreaterThan(500);
    });
  }, 60_000);
});

describe("after a proposal is signed", () => {
  const bundle: Bundle = {
    contractId: "c0ffee00-0000-4000-8000-000000000002",
    orgId: "a0000000-0000-4000-8000-00000000000a",
    quoteId: "q0000000-0000-4000-8000-000000000002",
    title: "MD-1001 Website rebuild: Proposal, Mutual NDA and Terms",
    body: "The proposal, NDA and Terms.",
    sha256: "b".repeat(64),
    clientCompany: "Bea Co LLC",
    hasPdf: false,
    kind: "proposal",
    countersign: { png: null, name: "Robert Speciale", title: "Managing Member", date: "December 13, 2026" },
    depositPercent: 50,
    lines: [],
    signature: {
      typedName: "Bea Owner", method: "uploaded", drawnPng: null, signedAt: "2026-12-13T15:00:00Z",
      email: "bea@example.test", consentVersion: "erd-2026-12-11",
    },
    events: [],
  };

  it("seals the PDF, saves its seal facts, emails both sides with the Verify link, and makes no deposit invoice", async () => {
    const sealed = new Uint8Array([1, 2, 3]);
    const deps: Deps = {
      load: vi.fn(async () => bundle),
      savePdf: vi.fn(async () => undefined),
      sendEmail: vi.fn(async () => ({ status: "sent" as const, id: "e1" })),
      createDepositInvoice: vi.fn(async () => ({ invoiceId: "in_1" })),
      noteOnDeal: vi.fn(async () => undefined),
      log: vi.fn(async () => undefined),
      sealCertificate: async () => "c".repeat(64),
      seal: vi.fn(async () => ({ bytes: sealed, certSha256: "c".repeat(64), timestamp: { at: "2026-12-13T15:00:05.000Z", authority: "Test TSA" } })),
      verifyUrl: "https://pay.miodiollc.com/verify",
    };
    const result = await afterContractSigned(bundle.contractId, deps);
    expect(result).toMatchObject({ pdf: "made", emails: 2 });
    expect(deps.seal).toHaveBeenCalledOnce();
    expect(deps.savePdf).toHaveBeenCalledWith(bundle, sealed, expect.stringContaining(".pdf"),
      { certSha256: "c".repeat(64), timestamp: { at: "2026-12-13T15:00:05.000Z", authority: "Test TSA" } });
    expect(deps.createDepositInvoice).not.toHaveBeenCalled();
    expect(deps.noteOnDeal).not.toHaveBeenCalled();
    const email = (deps.sendEmail as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { html: string };
    expect(email.html).toContain("https://pay.miodiollc.com/verify");
  });

  it("notes when the seal came without an outside timestamp", async () => {
    const deps: Deps = {
      load: vi.fn(async () => bundle),
      savePdf: vi.fn(async () => undefined),
      sendEmail: vi.fn(async () => ({ status: "sent" as const, id: "e1" })),
      createDepositInvoice: vi.fn(async () => null),
      noteOnDeal: vi.fn(async () => undefined),
      log: vi.fn(async () => undefined),
      sealCertificate: async () => "c".repeat(64),
      seal: vi.fn(async () => ({ bytes: new Uint8Array([1]), certSha256: "c".repeat(64), timestamp: null })),
      verifyUrl: "https://pay.miodiollc.com/verify",
    };
    await afterContractSigned(bundle.contractId, deps);
    expect(deps.log).toHaveBeenCalledWith("contracts.timestamp_missing", bundle.orgId, bundle.contractId, expect.any(String));
  });
});
