// Adapted from SignuDoc (MIT License, Copyright (c) 2026 Nyllon Software),
// by way of MioDio's miodio-sign copy. The license text is in
// docs/third-party/signudoc-LICENSE. Changes for the portal: imports only.
import { createHash, verify, X509Certificate } from "node:crypto";
import { rootCertificates } from "node:tls";

import forge from "node-forge";


// The portal's stand-ins for SignuDoc's env reader and security log.
type EnvSource = Record<string, string | undefined>;
const readEnv = (env: EnvSource, key: string): string | null => env[key]?.trim() || null;
function logSecurityEvent(level: "error", event: { category: string; message: string; metadata?: unknown }): void {
  console.error(`[${level}] ${event.category}: ${event.message}`);
}
import { children, elementBytes, readTlv } from "./der";

// RFC 3161 time-stamping services: which ones to ask, and the full check of
// what one answers. The services are asked over plain HTTP, so the check is
// what makes the answer worth anything: the token must be for this hash and
// this nonce, SHA-256, made just now, signed by the time-stamping
// certificate it names, whose chain of certificate authorities ends at a
// root the machine trusts.

const asn1 = forge.asn1;

/** What SEAL_TIMESTAMP_URL=default stands for, tried in this order. */
export const DEFAULT_TIMESTAMP_SERVERS = [
  "http://timestamp.digicert.com",
  "http://timestamp.sectigo.com",
  "http://timestamp.globalsign.com/tsa/r6advanced1",
] as const;

export type TimestampSetting = {
  /** The servers to ask, in order, with no repeats. */
  servers: string[];
  /** Entries that were neither a keyword nor an http(s) URL, and were left out. */
  dropped: string[];
  /** An entry was the word "off": no timestamps, on purpose. */
  off: boolean;
  /** "off" came with other entries, which are ignored. */
  offMixed: boolean;
};

/**
 * Reads a SEAL_TIMESTAMP_URL value: a comma-separated list in the order to
 * try, where "default" (any case) stands for DEFAULT_TIMESTAMP_SERVERS and
 * "off" (any case) means no timestamps; if any entry is "off", the whole
 * value is off.
 */
export function parseTimestampSetting(
  value: string | null | undefined,
): TimestampSetting {
  const entries = (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (entries.some((entry) => entry.toLowerCase() === "off")) {
    return {
      dropped: [],
      off: true,
      offMixed: entries.length > 1,
      servers: [],
    };
  }

  const servers: string[] = [];
  const dropped: string[] = [];

  for (const entry of entries) {
    if (entry.toLowerCase() === "default") {
      servers.push(...DEFAULT_TIMESTAMP_SERVERS);
      continue;
    }

    try {
      if (/^https?:$/.test(new URL(entry).protocol)) {
        servers.push(entry);
        continue;
      }
    } catch {
      // Not a URL: dropped below.
    }

    dropped.push(entry);
  }

  return {
    dropped,
    off: false,
    offMixed: false,
    servers: [...new Set(servers)],
  };
}

/** The servers a SEAL_TIMESTAMP_URL value names, in order. */
export function timestampServers(value: string | null | undefined): string[] {
  return parseTimestampSetting(value).servers;
}

const reportedSettings = new Set<string>();

/**
 * SEAL_TIMESTAMP_URL as one normalized list, or null for no timestamps.
 * Every reader of the setting goes through this.
 * - Unset: the default list in production; none in development and tests,
 *   so they stay offline.
 * - "off": none, for installs with no way out to the internet.
 * - A list with entries that are not URLs: those are left out and a
 *   security error is logged. When none is left, the default list is used,
 *   since the setting asked for timestamps.
 */
export function readTimestampSetting(env: EnvSource): string | null {
  const value = readEnv(env, "SEAL_TIMESTAMP_URL");
  const production = readEnv(env, "NODE_ENV") === "production";

  if (!value) {
    return production ? DEFAULT_TIMESTAMP_SERVERS.join(",") : null;
  }

  const setting = parseTimestampSetting(value);

  if (setting.off) {
    if (setting.offMixed && !reportedSettings.has(value)) {
      reportedSettings.add(value);
      logSecurityEvent("error", {
        category: "seal_timestamp_setting_invalid",
        message:
          'SEAL_TIMESTAMP_URL mixes "off" with other entries; timestamps are off. Use "off" alone, or leave it out.',
        metadata: { value },
      });
    }

    return null;
  }

  // Outside production an unusable value means no timestamps, so dev and
  // test never reach the network by mistake.
  const fallback = production ? DEFAULT_TIMESTAMP_SERVERS.join(",") : null;

  if (setting.dropped.length > 0 && !reportedSettings.has(value)) {
    reportedSettings.add(value);
    logSecurityEvent("error", {
      category: "seal_timestamp_setting_invalid",
      message:
        setting.servers.length > 0
          ? 'SEAL_TIMESTAMP_URL has entries that are not usable and were left out. Use "default", "off", or http(s) URLs.'
          : production
            ? 'SEAL_TIMESTAMP_URL names no usable time-stamping server; using the default list. Use "default", "off", or http(s) URLs.'
            : 'SEAL_TIMESTAMP_URL names no usable time-stamping server; no timestamps are asked for outside production. Use "default", "off", or http(s) URLs.',
      metadata: { dropped: setting.dropped, servers: setting.servers },
    });
  }

  return setting.servers.length > 0 ? setting.servers.join(",") : fallback;
}

export class TimestampTokenError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TimestampTokenError";
  }
}

const OID = {
  anyExtendedKeyUsage: "2.5.29.37.0",
  basicConstraints: "2.5.29.19",
  extKeyUsage: "2.5.29.37",
  keyUsage: "2.5.29.15",
  signingCertificate: "1.2.840.113549.1.9.16.2.12",
  signingCertificateV2: "1.2.840.113549.1.9.16.2.47",
  sha1: "1.3.14.3.2.26",
  contentType: "1.2.840.113549.1.9.3",
  ecdsaSha256: "1.2.840.10045.4.3.2",
  ecdsaSha384: "1.2.840.10045.4.3.3",
  ecdsaSha512: "1.2.840.10045.4.3.4",
  messageDigest: "1.2.840.113549.1.9.4",
  rsaEncryption: "1.2.840.113549.1.1.1",
  sha256: "2.16.840.1.101.3.4.2.1",
  sha256WithRsa: "1.2.840.113549.1.1.11",
  sha384: "2.16.840.1.101.3.4.2.2",
  sha384WithRsa: "1.2.840.113549.1.1.12",
  sha512: "2.16.840.1.101.3.4.2.3",
  sha512WithRsa: "1.2.840.113549.1.1.13",
  signedData: "1.2.840.113549.1.7.2",
  timeStamping: "1.3.6.1.5.5.7.3.8",
  tstInfo: "1.2.840.113549.1.9.16.1.4",
} as const;

const DIGESTS: Record<string, string> = {
  [OID.sha256]: "sha256",
  [OID.sha384]: "sha384",
  [OID.sha512]: "sha512",
};

const SIGNATURE_DIGESTS: Record<string, string | null> = {
  [OID.ecdsaSha256]: "sha256",
  [OID.ecdsaSha384]: "sha384",
  [OID.ecdsaSha512]: "sha512",
  // Plain rsaEncryption: the digest is the signer info's own.
  [OID.rsaEncryption]: null,
  [OID.sha256WithRsa]: "sha256",
  [OID.sha384WithRsa]: "sha384",
  [OID.sha512WithRsa]: "sha512",
};

const kids = (node: forge.asn1.Asn1) => node.value as forge.asn1.Asn1[];
const oidOf = (node: forge.asn1.Asn1) => asn1.derToOid(node.value as string);
const der = (node: forge.asn1.Asn1) => asn1.toDer(node).getBytes();
/** DER as forge reads it, with BIT STRINGs left as bytes rather than parsed. */
const parseRaw = (bytes: string) =>
  (
    asn1.fromDer as unknown as (
      input: string,
      options: { decodeBitStrings: boolean },
    ) => forge.asn1.Asn1
  )(bytes, { decodeBitStrings: false });
const stripZeros = (bytes: string) => bytes.replace(/^\x00+/, "");

function fail(message: string): never {
  throw new TimestampTokenError(message);
}

/** Signature algorithms too weak for any certificate below a trusted root. */
const WEAK_CERTIFICATE_SIGNATURES = new Set([
  "1.2.840.113549.1.1.2", // md2WithRSAEncryption
  "1.2.840.113549.1.1.4", // md5WithRSAEncryption
  "1.2.840.113549.1.1.5", // sha1WithRSAEncryption
  "1.3.14.3.2.29", // sha1WithRSASignature (old OIW)
  "1.2.840.10045.4.1", // ecdsa-with-SHA1
  "1.2.840.10040.4.3", // dsa-with-sha1
]);

const MAX_CHAIN_LENGTH = 6;
/** How far a token's time may be from the clock here. */
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** Where tests put the roots they trust (see timestamp-test-roots.ts). Never read in production. */
const TEST_ROOTS = Symbol.for("miodio-sign.timestampTestRoots");
let defaultRoots: X509Certificate[] | null = null;

function trustedRoots(): X509Certificate[] {
  const testRoots =
    process.env.NODE_ENV === "production"
      ? undefined
      : ((globalThis as Record<symbol, unknown>)[TEST_ROOTS] as
          string[] | undefined);

  if (testRoots) {
    return testRoots.map((pem) => new X509Certificate(pem));
  }

  defaultRoots ??= rootCertificates.map((pem) => new X509Certificate(pem));

  return defaultRoots;
}

function validAt(certificate: X509Certificate, at: Date): boolean {
  return (
    new Date(certificate.validFrom) <= at && at <= new Date(certificate.validTo)
  );
}

type Extension = { critical: boolean; value: forge.asn1.Asn1 };

type CertificateFacts = {
  /** The algorithm the issuer signed this certificate with. */
  signatureAlgorithm: string;
  extensions: Map<string, Extension>;
};

const facts = new WeakMap<X509Certificate, CertificateFacts>();

/** The parts of a certificate the chain check needs, read from its DER. */
function certificateFacts(certificate: X509Certificate): CertificateFacts {
  const known = facts.get(certificate);

  if (known) {
    return known;
  }

  const node = parseRaw(certificate.raw.toString("binary"));
  // Certificate { tbsCertificate, signatureAlgorithm, signatureValue }
  const [tbs, algorithm] = kids(node);
  const extensions = new Map<string, Extension>();
  const wrapper = kids(tbs!).find(
    (field) =>
      field.tagClass === asn1.Class.CONTEXT_SPECIFIC && field.type === 3,
  );

  for (const extension of wrapper ? kids(kids(wrapper)[0]!) : []) {
    // Extension { extnID, critical BOOLEAN DEFAULT FALSE, extnValue }
    const parts = kids(extension);
    const critical =
      parts.length === 3 && (parts[1]!.value as string) !== "\x00";
    const value = parseRaw(parts.at(-1)!.value as string);

    extensions.set(oidOf(parts[0]!), { critical, value });
  }

  const result = {
    extensions,
    signatureAlgorithm: oidOf(kids(algorithm!)[0]!),
  };

  facts.set(certificate, result);

  return result;
}

function extendedKeyUsages(extension: Extension): string[] {
  return kids(extension.value).map(oidOf);
}

/** Whether the BIT STRING's bit is set (bit 0 is the first, most significant). */
function bitSet(bitString: forge.asn1.Asn1, bit: number): boolean {
  const bytes = bitString.value as string;
  const byte = bytes.charCodeAt(1 + Math.floor(bit / 8));

  return !Number.isNaN(byte) && (byte & (0x80 >> (bit % 8))) !== 0;
}

/**
 * Why this certificate may not issue certificates in a time-stamping chain,
 * or null when it may. `below` is how many certificate authorities sit
 * between it and the time-stamping certificate.
 */
function issuerProblem(
  certificate: X509Certificate,
  below: number,
  isRoot: boolean,
): string | null {
  const { extensions } = certificateFacts(certificate);
  const constraints = extensions.get(OID.basicConstraints);

  // A root from before version 3 has no extensions at all; it is trusted as
  // configured. Any other issuer must say it is a certificate authority.
  if (!constraints) {
    return isRoot && extensions.size === 0
      ? null
      : "a certificate above the time-stamping one is not a certificate authority";
  }

  // BasicConstraints { cA BOOLEAN DEFAULT FALSE, pathLenConstraint INTEGER OPTIONAL }
  const [first, second] = kids(constraints.value);
  const isCa =
    first?.type === asn1.Type.BOOLEAN && (first.value as string) !== "\x00";
  const pathLength = [first, second].find(
    (field) => field?.type === asn1.Type.INTEGER,
  );

  if (!isCa) {
    return "a certificate above the time-stamping one is not a certificate authority";
  }

  if (
    pathLength &&
    below >
      Number.parseInt(
        forge.util.bytesToHex(pathLength.value as string) || "0",
        16,
      )
  ) {
    return "the chain is longer than a certificate authority in it allows";
  }

  const keyUsage = extensions.get(OID.keyUsage);

  // keyCertSign is bit 5 of KeyUsage.
  if (keyUsage && !bitSet(keyUsage.value, 5)) {
    return "a certificate authority in the chain may not sign certificates";
  }

  const usages = extensions.get(OID.extKeyUsage);

  if (
    usages &&
    !extendedKeyUsages(usages).some(
      (usage) =>
        usage === OID.timeStamping || usage === OID.anyExtendedKeyUsage,
    )
  ) {
    return "a certificate authority in the chain is not for time-stamping";
  }

  return null;
}

function issuedBy(
  certificate: X509Certificate,
  issuer: X509Certificate,
): boolean {
  try {
    return (
      certificate.checkIssued(issuer) && certificate.verify(issuer.publicKey)
    );
  } catch {
    return false;
  }
}

/**
 * Why the time-stamping certificate's chain does not end at a trusted root,
 * or null when it does. Every path through the given certificates is tried.
 * On the way up:
 * - every certificate is valid at the time stamped;
 * - none below the root is signed with MD5 or SHA-1;
 * - every one above the time-stamping certificate is a certificate
 *   authority (basicConstraints CA:TRUE), within its path length, allowed
 *   to sign certificates, and, if it limits its uses, allowed time-stamping.
 */
function chainProblem(
  signer: X509Certificate,
  others: X509Certificate[],
  at: Date,
): { chain: X509Certificate[]; problem: null } | { problem: string } {
  const roots = trustedRoots();
  const isRoot = (candidate: X509Certificate) =>
    roots.some((root) => root.raw.equals(candidate.raw));
  let closest = "it does not end at a trusted root";
  let chain: X509Certificate[] = [];

  const climb = (path: X509Certificate[]): boolean => {
    const current = path.at(-1)!;
    const root = isRoot(current);

    if (!validAt(current, at)) {
      closest = "a certificate in the chain was not valid at the time stamped";
      return false;
    }

    if (path.length > 1) {
      const problem = issuerProblem(current, path.length - 2, root);

      if (problem) {
        closest = problem;
        return false;
      }
    }

    if (root) {
      chain = path;
      return true;
    }

    if (
      WEAK_CERTIFICATE_SIGNATURES.has(
        certificateFacts(current).signatureAlgorithm,
      )
    ) {
      closest = "a certificate in the chain is signed with MD5 or SHA-1";
      return false;
    }

    if (path.length >= MAX_CHAIN_LENGTH) {
      return false;
    }

    return [...roots, ...others]
      .filter(
        (candidate) =>
          !path.some((seen) => seen.raw.equals(candidate.raw)) &&
          issuedBy(current, candidate),
      )
      .some((candidate) => climb([...path, candidate]));
  };

  return climb([signer]) ? { chain, problem: null } : { problem: closest };
}

/** Whether a SigningCertificate (v1) or SigningCertificateV2 attribute names this certificate. */
function namesCertificate(
  attribute: { oid: string; value: forge.asn1.Asn1 },
  certificate: X509Certificate,
): boolean {
  // SigningCertificate(V2) { certs SEQUENCE OF ESSCertID(v2), policies OPTIONAL }
  const first = kids(kids(attribute.value)[0]!)[0];

  if (!first) {
    return false;
  }

  const parts = kids(first);
  let hash = "sha1";
  let at = 0;

  if (attribute.oid === OID.signingCertificateV2) {
    // ESSCertIDv2 { hashAlgorithm DEFAULT sha256, certHash, issuerSerial OPTIONAL }
    hash = "sha256";

    if (parts[0]?.type === asn1.Type.SEQUENCE) {
      hash = DIGESTS[oidOf(kids(parts[0])[0]!)] ?? "";
      at = 1;
    }
  }

  if (!hash || parts[at]?.type !== asn1.Type.OCTETSTRING) {
    return false;
  }

  return (
    (parts[at]!.value as string) ===
    createHash(hash).update(certificate.raw).digest("binary")
  );
}

export type VerifiedTimestamp = {
  /** The time stamped. */
  time: Date;
  /** The chain that was accepted, time-stamping certificate first, as subjects. */
  chain: string[];
};

const oneLine = (subject: string) => subject.split("\n").join(", ");

export type TokenExpectation = {
  /** The SHA-256 the request carried. */
  imprint: Buffer;
  /** The nonce the request carried. */
  nonce: Buffer;
  /** The time here, to compare the token's with. Now when not given. */
  now?: Date;
};

/**
 * Checks a time-stamp token (a CMS ContentInfo) in full, and throws a
 * TimestampTokenError saying what is wrong with it:
 * - it is a version 1 TSTInfo, for SHA-256, and the hash is the one sent;
 * - the nonce is the one sent;
 * - its time is within five minutes of the clock here;
 * - the time-stamping service's signature over the token is valid, and the
 *   token names that certificate (ESSCertID or ESSCertIDv2);
 * - that certificate's only use is time-stamping, in a critical extension;
 * - its chain ends at a trusted root (Node's list): see chainProblem.
 */
export function verifyTimestampToken(
  token: Buffer,
  { imprint, nonce, now = new Date() }: TokenExpectation,
): VerifiedTimestamp {
  try {
    return check(token, imprint, nonce, now);
  } catch (error) {
    if (error instanceof TimestampTokenError) {
      throw error;
    }

    throw new TimestampTokenError("The token could not be read.", {
      cause: error,
    });
  }
}

function check(
  token: Buffer,
  imprint: Buffer,
  nonce: Buffer,
  now: Date,
): VerifiedTimestamp {
  const contentInfo = asn1.fromDer(token.toString("binary"));

  if (oidOf(kids(contentInfo)[0]!) !== OID.signedData) {
    fail("The token is not signed data.");
  }

  const signedData = kids(kids(kids(contentInfo)[1]!)[0]!);
  const encapsulated = kids(signedData[2]!);

  if (oidOf(encapsulated[0]!) !== OID.tstInfo) {
    fail("The token does not hold a time-stamp.");
  }

  const tstDer = (kids(encapsulated[1]!)[0]!.value as string) ?? "";
  const tstInfo = kids(asn1.fromDer(tstDer));

  // TSTInfo { version, policy, messageImprint, serialNumber, genTime, ... }
  if (
    tstInfo[0]?.type !== asn1.Type.INTEGER ||
    (tstInfo[0].value as string) !== "\x01"
  ) {
    fail("The token's time-stamp is not version 1.");
  }

  const messageImprint = kids(tstInfo[2]!);

  if (oidOf(kids(messageImprint[0]!)[0]!) !== OID.sha256) {
    fail("The token's hash is not SHA-256.");
  }

  if ((messageImprint[1]!.value as string) !== imprint.toString("binary")) {
    fail("The token is for a different hash than the one sent.");
  }

  const tokenNonce = tstInfo
    .slice(5)
    .find(
      (field) =>
        field.tagClass === asn1.Class.UNIVERSAL &&
        field.type === asn1.Type.INTEGER,
    )?.value as string | undefined;

  if (
    tokenNonce === undefined ||
    stripZeros(tokenNonce) !== stripZeros(nonce.toString("binary"))
  ) {
    fail("The token's nonce is not the one sent.");
  }

  const time = asn1.generalizedTimeToDate(tstInfo[4]!.value as string);

  if (
    Number.isNaN(time.getTime()) ||
    Math.abs(time.getTime() - now.getTime()) > MAX_CLOCK_SKEW_MS
  ) {
    fail("The token's time is more than five minutes from the clock here.");
  }

  // The certificates as the service sent them, byte for byte.
  const outer = children(token, readTlv(token));
  const signedDataTlv = children(token, children(token, outer[1]!)[0]!);
  const certificates = signedDataTlv
    .filter((element) => element.tag === 0xa0)
    .flatMap((element) => children(token, element))
    .map((element) => new X509Certificate(elementBytes(token, element)));
  const signerInfos = kids(signedData[signedData.length - 1]!);

  if (signerInfos.length !== 1) {
    fail("The token has no single signer.");
  }

  const info = kids(signerInfos[0]!);
  const digest = DIGESTS[oidOf(kids(info[2]!)[0]!)];
  let at = 3;
  const signedAttributes =
    info[at]!.tagClass === asn1.Class.CONTEXT_SPECIFIC ? info[at++]! : null;

  if (!digest || !signedAttributes) {
    fail("The token's signature is of a kind this app does not accept.");
  }

  const signatureOid = oidOf(kids(info[at]!)[0]!);
  const signature = Buffer.from(info[at + 1]!.value as string, "binary");
  const attributes = kids(signedAttributes).map((attribute) => ({
    oid: oidOf(kids(attribute)[0]!),
    value: kids(kids(attribute)[1]!)[0]!,
  }));
  const messageDigest = attributes.find((a) => a.oid === OID.messageDigest);
  const contentType = attributes.find((a) => a.oid === OID.contentType);

  if (
    !messageDigest ||
    !contentType ||
    oidOf(contentType.value) !== OID.tstInfo ||
    (messageDigest.value.value as string) !==
      createHash(digest).update(Buffer.from(tstDer, "binary")).digest("binary")
  ) {
    fail("The token's signed attributes do not match its content.");
  }

  const signedDer = der(
    asn1.create(
      asn1.Class.UNIVERSAL,
      asn1.Type.SET,
      true,
      signedAttributes.value as forge.asn1.Asn1[],
    ),
  );
  const signatureDigest =
    signatureOid in SIGNATURE_DIGESTS
      ? (SIGNATURE_DIGESTS[signatureOid] ?? digest)
      : fail("The token's signature algorithm is not accepted.");
  const signer = certificates.find((certificate) => {
    try {
      return verify(
        signatureDigest,
        Buffer.from(signedDer, "binary"),
        certificate.publicKey,
        signature,
      );
    } catch {
      return false;
    }
  });

  if (!signer) {
    fail("The time-stamping service's signature on the token is not valid.");
  }

  const naming = attributes.filter(
    (a) =>
      a.oid === OID.signingCertificate || a.oid === OID.signingCertificateV2,
  );

  if (
    naming.length === 0 ||
    !naming.every((attribute) => namesCertificate(attribute, signer))
  ) {
    fail("The token does not name the certificate that signed it.");
  }

  // RFC 3161 2.3: one extended key usage, time-stamping, marked critical.
  const usages = certificateFacts(signer).extensions.get(OID.extKeyUsage);

  if (!usages || extendedKeyUsages(usages).join() !== OID.timeStamping) {
    fail("The signing certificate is not a time-stamping certificate.");
  }

  if (!usages.critical) {
    fail("The signing certificate's time-stamping use is not marked critical.");
  }

  const result = chainProblem(signer, certificates, time);

  if (result.problem !== null) {
    fail(`The token's certificate chain was refused: ${result.problem}.`);
  }

  return {
    chain: result.chain.map((certificate) => oneLine(certificate.subject)),
    time,
  };
}
