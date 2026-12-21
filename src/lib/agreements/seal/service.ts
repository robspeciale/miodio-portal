// MioDio's document seal: which key seals the signed PDFs, and sealing one.
//
// Where the seal key comes from:
//   1. SEAL_P12_BASE64 (+ SEAL_P12_PASSWORD): a certificate bought from a
//      certificate authority later, so PDF readers show "MioDio LLC" as a
//      verified name. Used as given, never stored.
//   2. Otherwise (today, per Rob's choice: free seal now, trusted
//      certificate later) a key the portal makes for itself the first time
//      it seals a file. The certificate is kept in public.seal_keys; the
//      private key is kept there too, sealed with the vault's public key,
//      so only a server holding VAULT_SECRET_KEY can use it.
//
// A self-made certificate proves "this file was not changed after MioDio
// sealed it". PDF readers say the signer's identity is unknown, but still
// show whether the document changed. The outside timestamp (RFC 3161)
// proves WHEN it was sealed, from a third party.
import "server-only";
import { createHash, generateKeyPairSync, X509Certificate } from "node:crypto";
import forge from "node-forge";
import type { PDFDocument } from "pdf-lib";
import { seal, open, type SealedSecret } from "@/lib/crypto/seal";
import { readVaultKeyPair, readVaultPublicKey } from "@/lib/vault/keys";
import {
  buildCadesSignature, createSelfSignedSealIdentity, fillSealSignature, prepareSealedPdf,
  sealIdentityFromPkcs12, type SealIdentity,
} from "./pdf-seal";
import { readTimestampSetting } from "./timestamp-token";

// The encryption "context" of the sealed private key: binds it to its row.
const keyContext = (id: string) => `seal-key:${id}`;

// What a stored key row looks like (public.seal_keys).
export type SealKeyRow = { id: string; certificate_pem: string; private_key_sealed: SealedSecret; vault_key: string };

// The database calls this module needs, passed in so tests can fake them.
export type SealKeyStore = {
  active: () => Promise<SealKeyRow | null>;
  // Adds a key; false when another server added one first (then re-read it).
  add: (row: SealKeyRow & { cert_sha256: string }) => Promise<boolean>;
};

// The seal identity plus its certificate fingerprint (hex, no colons).
export type Sealer = { identity: SealIdentity; certSha256: string };

// SHA-256 of a PEM certificate's bytes, in plain hex.
export function certificateSha256(pem: string): string {
  return new X509Certificate(pem).fingerprint256.replaceAll(":", "").toLowerCase();
}

// Finds (or, the first time, makes) the seal identity.
export async function getSealer(store: SealKeyStore, env: Record<string, string | undefined> = process.env): Promise<Sealer> {
  // 1. A bought certificate, when one is set.
  if (env.SEAL_P12_BASE64) {
    const identity = sealIdentityFromPkcs12(new Uint8Array(Buffer.from(env.SEAL_P12_BASE64, "base64")), env.SEAL_P12_PASSWORD ?? "");
    return { identity, certSha256: certificateSha256(identity.certificateChainPem[0]!) };
  }

  // 2. The stored self-made key.
  const fromRow = (row: SealKeyRow): Sealer => {
    const pair = readVaultKeyPair(env);
    if (row.vault_key !== pair.fingerprint) throw new Error("The seal key was sealed with another vault key");
    const privateKeyPem = open(row.private_key_sealed, pair.secretKey, keyContext(row.id));
    return { identity: { certificateChainPem: [row.certificate_pem], privateKeyPem }, certSha256: certificateSha256(row.certificate_pem) };
  };
  const existing = await store.active();
  if (existing) return fromRow(existing);

  // None yet: make one. RSA 3072 (what PDF readers handle everywhere), a
  // certificate good for 20 years, the private key sealed before it is saved.
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 3072,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const made = createSelfSignedSealIdentity({
    commonName: "MioDio LLC Document Seal", organization: "MioDio LLC", privateKeyPem: privateKey, publicKeyPem: publicKey,
  });
  const vault = readVaultPublicKey(env);
  const id = crypto.randomUUID();
  const row: SealKeyRow = {
    id, certificate_pem: made.certificatePem, vault_key: vault.fingerprint,
    private_key_sealed: seal(privateKey, vault.publicKey, keyContext(id)),
  };
  if (await store.add({ ...row, cert_sha256: certificateSha256(made.certificatePem) })) {
    return { identity: made, certSha256: certificateSha256(made.certificatePem) };
  }
  // Another server made one at the same moment: use theirs.
  const theirs = await store.active();
  if (!theirs) throw new Error("No seal key could be saved");
  return fromRow(theirs);
}

// What the outside timestamp says, when there is one.
export type TimestampFacts = { at: string; authority: string } | null;

export type SealedPdf = { bytes: Uint8Array; sha256: string; timestamp: TimestampFacts };

// Seals a finished PDF. Asks the time-stamping services in
// SEAL_TIMESTAMP_URL (by default, in production: DigiCert, Sectigo,
// GlobalSign; none in tests). If none answers, the file is still sealed,
// just without the outside time (onNoTimestamp is told).
export async function sealPdf(
  doc: PDFDocument,
  sealer: Sealer,
  opts: { reason: string; timestampUrl?: string | null; onNoTimestamp?: (e: unknown) => void } ,
): Promise<SealedPdf> {
  const timestampUrl = opts.timestampUrl === undefined ? readTimestampSetting(process.env) : opts.timestampUrl;
  const prepared = await prepareSealedPdf(doc, {
    name: "MioDio LLC", reason: opts.reason, location: "Florida, USA", contactInfo: "sales@miodiollc.com",
  });
  let cms: Uint8Array;
  try {
    cms = await buildCadesSignature(prepared.signedRanges, sealer.identity, { timestampUrl });
  } catch (e) {
    if (!timestampUrl) throw e;
    // No service gave a good token: seal without one rather than not at all.
    opts.onNoTimestamp?.(e);
    cms = await buildCadesSignature(prepared.signedRanges, sealer.identity, { timestampUrl: null });
  }
  const bytes = fillSealSignature(prepared, cms);
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex"), timestamp: timestampOf(cms) };
}

// Reads the outside timestamp back out of a seal (CMS SignedData): the
// time (TSTInfo genTime) and the service's name (its certificate's common
// name, or organization). Null when the seal has none.
export function timestampOf(cms: Uint8Array): TimestampFacts {
  try {
    const asn1 = forge.asn1;
    const kids = (n: forge.asn1.Asn1) => n.value as forge.asn1.Asn1[];
    const root = asn1.fromDer(Buffer.from(cms).toString("binary"));
    const signedData = kids(kids(kids(root)[1]!)[0]!);
    const signerInfo = kids(signedData[signedData.length - 1]!)[0]!;
    const unsigned = kids(signerInfo).find((n) => n.tagClass === asn1.Class.CONTEXT_SPECIFIC && n.type === 1);
    if (!unsigned) return null;
    // The one unsigned attribute: [ oid, SET { token } ].
    const token = kids(kids(kids(unsigned)[0]!)[1]!)[0]!;
    const tokenData = kids(kids(kids(token)[1]!)[0]!);
    // encapContentInfo: [ oid, [0] { OCTET STRING TSTInfo } ].
    const encap = kids(tokenData[2]!);
    const tstInfoDer = kids(encap[1]!)[0]!.value as string;
    const tstInfo = kids(asn1.fromDer(tstInfoDer));
    const at = asn1.generalizedTimeToDate(tstInfo[4]!.value as string).toISOString();
    // The token's certificates: [0] after digestAlgorithms and encapContentInfo.
    const certs = tokenData.find((n) => n.tagClass === asn1.Class.CONTEXT_SPECIFIC && n.type === 0);
    const first = certs ? forge.pki.certificateFromAsn1(kids(certs)[0]!) : null;
    const authority = String(first?.subject.getField("CN")?.value ?? first?.subject.getField("O")?.value ?? "Time-stamping service");
    return { at, authority: authority.slice(0, 300) };
  } catch {
    return null;
  }
}
