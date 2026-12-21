// Adapted from SignuDoc (MIT License, Copyright (c) 2026 Nyllon Software),
// by way of MioDio's miodio-sign copy. The license text is in
// docs/third-party/signudoc-LICENSE. Changes for the portal: imports only.
import {
  createHash,
  createSign,
  randomBytes,
  X509Certificate,
} from "node:crypto";

import { pdflibAddPlaceholder } from "@signpdf/placeholder-pdf-lib";
import {
  findByteRange,
  removeTrailingNewLine,
  SUBFILTER_ETSI_CADES_DETACHED,
} from "@signpdf/utils";
import forge from "node-forge";
import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFString,
  type PDFDocument,
} from "pdf-lib";

import { children, elementBytes, readTlv } from "./der";
import {
  timestampServers,
  verifyTimestampToken,
  type VerifiedTimestamp,
} from "./timestamp-token";

// A PAdES baseline (B-B, or B-T with a timestamp) seal on a finished PDF.
//
// The seal is a CMS signature over the whole file, made with this install's
// own key. Any PDF reader then shows whether the file was changed after it
// was sealed. With the install's self-made certificate a reader reports the
// signer's identity as unknown, but still reports the document as unchanged;
// an organization that wants its name verified can supply a certificate from
// a certificate authority instead (SEAL_P12_BASE64).

const asn1 = forge.asn1;

// At most `max` whole characters (never half of an emoji or accented pair).
function truncateToWholeCharacters(value: string, max: number): string {
  return Array.from(value).slice(0, max).join("");
}
const OID = {
  contentType: "1.2.840.113549.1.9.3",
  data: "1.2.840.113549.1.7.1",
  messageDigest: "1.2.840.113549.1.9.4",
  rsaEncryption: "1.2.840.113549.1.1.1",
  sha256: "2.16.840.1.101.3.4.2.1",
  sha256WithRsa: "1.2.840.113549.1.1.11",
  signedData: "1.2.840.113549.1.7.2",
  signingCertificateV2: "1.2.840.113549.1.9.16.2.47",
  timeStampToken: "1.2.840.113549.1.9.16.2.14",
  tstInfo: "1.2.840.113549.1.9.16.1.4",
} as const;

// Room for the CMS structure, a certificate chain and a timestamp token.
const SIGNATURE_PLACEHOLDER_BYTES = 24_576;
/** One try per time-stamping server. */
const TIMESTAMP_TIMEOUT_MS = 5_000;
/** All the time one document's timestamps (the seal's and the archive's) may take. */
const TIMESTAMP_DOCUMENT_BUDGET_MS = 8_000;
/** A server that just failed is not asked again for this long, by any document. */
const TIMESTAMP_COOLDOWN_MS = 60_000;
/** A real answer is a few kilobytes. */
const MAX_TIMESTAMP_REPLY_BYTES = 64 * 1024;

/** Servers that failed lately (by host), and when they may be asked again. */
const recentTimestampFailures = new Map<string, number>();

/**
 * One document's time-stamping: a total deadline its requests are aborted
 * at, the servers that already failed for it, and the shared list of
 * servers that failed lately.
 */
export type TimestampAttempt = {
  signal: AbortSignal;
  failedHosts: Set<string>;
  cooldown: Map<string, number>;
  now: () => number;
};

export function createTimestampAttempt({
  budgetMs = TIMESTAMP_DOCUMENT_BUDGET_MS,
  cooldown = recentTimestampFailures,
  now = Date.now,
}: {
  budgetMs?: number;
  cooldown?: Map<string, number>;
  now?: () => number;
} = {}): TimestampAttempt {
  return {
    cooldown,
    failedHosts: new Set(),
    now,
    signal: AbortSignal.timeout(budgetMs),
  };
}

export type SealIdentity = {
  /** The signing certificate first, then any chain above it, as PEM. */
  certificateChainPem: string[];
  privateKeyPem: string;
};

export type SealOptions = {
  contactInfo?: string;
  location?: string;
  name: string;
  reason: string;
  signingTime?: Date;
  /** An RFC 3161 time-stamping service. Without one the seal is PAdES B-B. */
  timestampUrl?: string | null;
  /**
   * Called when a timestamp is missing, with why: the seal's own
   * ("signature"), or the archive timestamp that keeps the file verifiable
   * for the long term ("archive").
   */
  onNoTimestamp?: (error: unknown, stage: TimestampStage) => void;
};

export type TimestampStage = "signature" | "archive";

/** Every time-stamping service in the list was asked once and none gave a good token. */
export class TimestampServersFailedError extends Error {
  readonly failures: Array<{ reason: string; server: string }>;

  constructor(failures: Array<{ reason: string; server: string }>) {
    super(
      failures.length === 0
        ? "No time-stamping service is set."
        : "No time-stamping service gave a good token: " +
            failures.map((f) => f.server + " (" + f.reason + ")").join("; "),
    );
    this.name = "TimestampServersFailedError";
    this.failures = failures;
  }
}

export class PdfSealError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PdfSealError";
  }
}

/** The seal certificate's SHA-256 fingerprint, as colon-separated hex. */
export function sealCertificateFingerprint(identity: SealIdentity): string {
  const [certificatePem = ""] = identity.certificateChainPem;

  return new X509Certificate(certificatePem).fingerprint256;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * What a signature covers: the bytes in one piece, or in parts that are
 * hashed in turn. A PDF signature covers the file around its own slot, and
 * passing the two parts as views saves joining them into a copy of the file.
 */
export type SignedContent = Uint8Array | readonly Uint8Array[];

function digestOf(content: SignedContent): Buffer {
  const hash = createHash("sha256");

  for (const part of content instanceof Uint8Array ? [content] : content) {
    hash.update(part);
  }

  return hash.digest();
}

/** A Buffer over the same memory, for its string and search methods. */
function bufferView(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function oid(value: string) {
  return asn1.create(
    asn1.Class.UNIVERSAL,
    asn1.Type.OID,
    false,
    asn1.oidToDer(value).getBytes(),
  );
}

function seq(values: forge.asn1.Asn1[]) {
  return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, values);
}

function set(values: forge.asn1.Asn1[]) {
  return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SET, true, values);
}

function octets(binary: string) {
  return asn1.create(
    asn1.Class.UNIVERSAL,
    asn1.Type.OCTETSTRING,
    false,
    binary,
  );
}

function integer(binary: string) {
  return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.INTEGER, false, binary);
}

function nullValue() {
  return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.NULL, false, "");
}

function contextTag(tag: number, values: forge.asn1.Asn1[]) {
  return asn1.create(asn1.Class.CONTEXT_SPECIFIC, tag, true, values);
}

function attribute(type: string, value: forge.asn1.Asn1) {
  return seq([oid(type), set([value])]);
}

function toBinary(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("binary");
}

function derOf(value: forge.asn1.Asn1): string {
  return asn1.toDer(value).getBytes();
}

/** Builds the detached CMS SignedData that goes into the PDF. */
/** The issuer Name exactly as encoded in the certificate (RFC 5280 4.1). */
function certificateIssuerAsn1(certificate: forge.asn1.Asn1): forge.asn1.Asn1 {
  const tbs = (certificate.value as forge.asn1.Asn1[])[0]!;
  const fields = tbs.value as forge.asn1.Asn1[];
  // [0] version is optional; after it come serial, signature, issuer.
  const offset =
    fields[0]!.tagClass === forge.asn1.Class.CONTEXT_SPECIFIC ? 1 : 0;

  return fields[offset + 2]!;
}

export async function buildCadesSignature(
  content: SignedContent,
  identity: SealIdentity,
  {
    attempt,
    timestampUrl,
  }: { attempt?: TimestampAttempt; timestampUrl?: string | null } = {},
): Promise<Uint8Array> {
  if (identity.certificateChainPem.length === 0) {
    throw new PdfSealError("The seal identity has no certificate.");
  }

  // The certificates as they were issued, byte for byte. Re-encoding them
  // through forge's parsed form can change non-ASCII names, which would
  // break both the certificate and the issuer match below.
  const certificateAsn1s = identity.certificateChainPem.map((pem) =>
    forge.asn1.fromDer(forge.pem.decode(pem)[0]!.body),
  );
  const signingCertificateAsn1 = certificateAsn1s[0]!;
  const signingCertificate = forge.pki.certificateFromAsn1(
    signingCertificateAsn1,
  );
  const signingCertificateDer = derOf(signingCertificateAsn1);
  const contentDigest = digestOf(content);
  const certificateDigest = createHash("sha256")
    .update(Buffer.from(signingCertificateDer, "binary"))
    .digest();
  const signedAttributes = [
    attribute(OID.contentType, oid(OID.data)),
    attribute(OID.messageDigest, octets(contentDigest.toString("binary"))),
    // ESSCertIDv2 with the default hash (SHA-256), so no algorithm is named.
    attribute(
      OID.signingCertificateV2,
      seq([seq([seq([octets(certificateDigest.toString("binary"))])])]),
    ),
  ];
  // The signature covers the attributes encoded as a SET (RFC 5652 5.4).
  const signedAttributesDer = derOf(set(signedAttributes));
  const signer = createSign("sha256");

  signer.update(Buffer.from(signedAttributesDer, "binary"));

  const signatureValue = signer.sign(identity.privateKeyPem);
  const unsignedAttributes: forge.asn1.Asn1[] = [];

  if (timestampUrl) {
    const token = await requestTimestampToken(
      signatureValue,
      timestampUrl,
      attempt ?? createTimestampAttempt(),
    );

    unsignedAttributes.push(attribute(OID.timeStampToken, token));
  }

  const issuerAndSerial = seq([
    certificateIssuerAsn1(signingCertificateAsn1),
    integer(forge.util.hexToBytes(signingCertificate.serialNumber)),
  ]);
  const signerInfo = seq([
    integer(String.fromCharCode(1)),
    issuerAndSerial,
    seq([oid(OID.sha256), nullValue()]),
    contextTag(0, signedAttributes),
    seq([oid(OID.sha256WithRsa), nullValue()]),
    octets(signatureValue.toString("binary")),
    ...(unsignedAttributes.length > 0
      ? [contextTag(1, unsignedAttributes)]
      : []),
  ]);
  const signedData = seq([
    integer(String.fromCharCode(1)),
    set([seq([oid(OID.sha256), nullValue()])]),
    seq([oid(OID.data)]),
    contextTag(0, certificateAsn1s),
    set([signerInfo]),
  ]);
  const contentInfo = seq([oid(OID.signedData), contextTag(0, [signedData])]);

  return new Uint8Array(Buffer.from(derOf(contentInfo), "binary"));
}

/**
 * Asks an RFC 3161 service to timestamp the signature value, and returns the
 * token (a CMS ContentInfo) to store beside it.
 */
async function requestTimestampToken(
  signatureValue: Buffer,
  timestampUrl: string,
  attempt: TimestampAttempt,
): Promise<forge.asn1.Asn1> {
  const imprint = createHash("sha256").update(signatureValue).digest();

  return (await fetchTimestampToken(imprint, timestampUrl, attempt)).asn1;
}

/**
 * An RFC 3161 token for a SHA-256 digest, byte for byte as the service sent
 * it, for a document timestamp. `signal` aborts the requests too.
 */
export async function requestDocumentTimestamp(
  digest: Buffer,
  timestampUrl: string,
  {
    attempt = createTimestampAttempt(),
    signal,
  }: { attempt?: TimestampAttempt; signal?: AbortSignal } = {},
): Promise<Buffer> {
  return (await fetchTimestampToken(digest, timestampUrl, attempt, signal)).der;
}

/**
 * The first good token from the servers in timestampUrl (one URL, or a
 * comma-separated list), asked in order: one try each, each with a short
 * timeout, no retries, all within the document's deadline. A server that
 * already failed for this document, or for any in the last minute, is
 * skipped. A token counts only when verifyTimestampToken passes.
 */
async function fetchTimestampToken(
  imprint: Buffer,
  timestampUrl: string,
  attempt: TimestampAttempt,
  signal?: AbortSignal,
): Promise<{ asn1: forge.asn1.Asn1; der: Buffer }> {
  const failures: Array<{ reason: string; server: string }> = [];
  const outOfTime = () => attempt.signal.aborted || Boolean(signal?.aborted);

  for (const server of timestampServers(timestampUrl)) {
    const host = new URL(server).host;
    const skip = attempt.failedHosts.has(host)
      ? "Skipped: it already failed for this document."
      : (attempt.cooldown.get(host) ?? 0) > attempt.now()
        ? "Skipped: it failed less than a minute ago."
        : outOfTime()
          ? "Skipped: out of time for this document."
          : null;

    if (skip) {
      failures.push({ reason: skip, server: host });
      continue;
    }

    try {
      const answer = await requestFromServer(
        imprint,
        server,
        AbortSignal.any([
          attempt.signal,
          AbortSignal.timeout(TIMESTAMP_TIMEOUT_MS),
          ...(signal ? [signal] : []),
        ]),
      );

      attempt.cooldown.delete(host);

      return answer;
    } catch (error) {
      failures.push({
        reason: error instanceof Error ? error.message : "failed",
        server: host,
      });
      attempt.failedHosts.add(host);

      // Running out of this document's time is not the server's fault.
      if (!outOfTime()) {
        attempt.cooldown.set(host, attempt.now() + TIMESTAMP_COOLDOWN_MS);
      }
    }
  }

  throw new TimestampServersFailedError(failures);
}

/**
 * A request nonce from 8 random bytes, as the content of a DER INTEGER: it
 * stays positive (a 0x00 in front when the top bit is set) and minimal (it
 * never starts with a 0x00 byte of its own).
 */
export function timestampNonce(random: Buffer = randomBytes(8)): Buffer {
  const bytes = Buffer.from(random);

  bytes[0] ||= 1;

  return bytes[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes;
}

/** The body, read as it arrives, refused once it passes `limit` bytes. */
async function readCappedBody(
  response: Response,
  limit: number,
): Promise<Buffer> {
  const tooLarge = () =>
    new PdfSealError("The time-stamping service's answer is too large.");

  if (Number(response.headers.get("content-length") ?? 0) > limit) {
    await response.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }

  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  if (!reader) {
    return Buffer.alloc(0);
  }

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      return Buffer.concat(chunks);
    }

    size += value.byteLength;

    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }

    chunks.push(value);
  }
}

async function requestFromServer(
  imprint: Buffer,
  timestampUrl: string,
  signal: AbortSignal,
): Promise<{
  asn1: forge.asn1.Asn1;
  checked: VerifiedTimestamp;
  der: Buffer;
}> {
  const nonce = timestampNonce();
  const request = seq([
    integer(String.fromCharCode(1)),
    seq([
      seq([oid(OID.sha256), nullValue()]),
      octets(imprint.toString("binary")),
    ]),
    integer(nonce.toString("binary")),
    asn1.create(
      asn1.Class.UNIVERSAL,
      asn1.Type.BOOLEAN,
      false,
      String.fromCharCode(0xff),
    ),
  ]);
  let response: Response;
  let body: Buffer;

  try {
    // A redirect would send the request somewhere else: refused.
    response = await fetch(timestampUrl, {
      body: Buffer.from(derOf(request), "binary"),
      headers: { "content-type": "application/timestamp-query" },
      method: "POST",
      redirect: "error",
      signal,
    });
  } catch (error) {
    throw new PdfSealError("The time-stamping service could not be reached.", {
      cause: error,
    });
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new PdfSealError(
      `The time-stamping service answered ${String(response.status)}.`,
    );
  }

  const mediaType = (response.headers.get("content-type") ?? "")
    .split(";")[0]!
    .trim()
    .toLowerCase();

  if (mediaType !== "application/timestamp-reply") {
    await response.body?.cancel().catch(() => undefined);
    throw new PdfSealError(
      "The time-stamping service's answer is not a time-stamp reply.",
    );
  }

  try {
    body = await readCappedBody(response, MAX_TIMESTAMP_REPLY_BYTES);
  } catch (error) {
    if (error instanceof PdfSealError) {
      throw error;
    }

    throw new PdfSealError(
      "The time-stamping service's answer could not be read.",
      { cause: error },
    );
  }

  let parsed: forge.asn1.Asn1;
  let tokenDer: Buffer | null = null;

  try {
    parsed = asn1.fromDer(body.toString("binary"));

    const [, token] = children(body, readTlv(body));

    tokenDer = token ? elementBytes(body, token) : null;
  } catch (error) {
    throw new PdfSealError(
      "The time-stamping service sent an unreadable answer.",
      {
        cause: error,
      },
    );
  }

  // TimeStampResp ::= SEQUENCE { status PKIStatusInfo, timeStampToken OPTIONAL }
  // PKIStatusInfo ::= SEQUENCE { status PKIStatus, ... }
  const parts = parsed.value as forge.asn1.Asn1[];
  const statusField = (parts[0]?.value as forge.asn1.Asn1[] | undefined)?.[0];
  const status =
    statusField?.type === asn1.Type.INTEGER ? statusField.value : null;

  // Only 0 (granted) and 1 (granted with modifications) carry a token.
  if ((status !== "\x00" && status !== "\x01") || !parts[1] || !tokenDer) {
    throw new PdfSealError("The time-stamping service refused the request.");
  }

  const checked = verifyTimestampToken(tokenDer, { imprint, nonce });

  return { asn1: parts[1], checked, der: tokenDer };
}

/**
 * Asks one server for a token over a random hash, exactly as a seal does,
 * and returns what the full check accepted. Throws why it failed. For
 * scripts/check-timestamp-servers.ts.
 */
export async function probeTimestampServer(
  server: string,
): Promise<VerifiedTimestamp & { bytes: number }> {
  const answer = await requestFromServer(
    randomBytes(32),
    server,
    AbortSignal.timeout(TIMESTAMP_TIMEOUT_MS),
  );

  return { ...answer.checked, bytes: answer.der.length };
}

/**
 * A saved PDF with its seal's byte range written in, waiting for the
 * signature. The seal is made over `signedRanges` and put in with
 * fillSealSignature, both in the same memory as `bytes`: sealing a file
 * makes no copies of it.
 */
export type PreparedSealPdf = {
  bytes: Uint8Array;
  /** The file before and after the signature slot, as views into `bytes`. */
  signedRanges: readonly [Uint8Array, Uint8Array];
  /** Where the slot's "<" and ">" are. */
  slot: { close: number; open: number };
};

/**
 * The placeholder helper reads the form's /Fields and /SigFlags without
 * resolving a reference: an indirect /Fields is replaced by an empty list,
 * dropping every field the document had (a signature made before upload
 * among them). Both are made direct first.
 */
function resolveFormEntries(pdfDocument: PDFDocument): void {
  const acroForm = pdfDocument.catalog.lookupMaybe(
    PDFName.of("AcroForm"),
    PDFDict,
  );

  if (!acroForm) {
    return;
  }

  const fields = acroForm.lookupMaybe(PDFName.of("Fields"), PDFArray);

  if (fields && acroForm.get(PDFName.of("Fields")) !== fields) {
    acroForm.set(PDFName.of("Fields"), fields.clone());
  }

  const flags = acroForm.lookupMaybe(PDFName.of("SigFlags"), PDFNumber);

  if (flags && acroForm.get(PDFName.of("SigFlags")) !== flags) {
    acroForm.set(PDFName.of("SigFlags"), PDFNumber.of(flags.asNumber()));
  }
}

/**
 * The placeholder's field is always named "Signature1". A document someone
 * signed before has a field by that name, and two may not share one, so
 * the seal's takes the first of Signature1, Signature2 and so on that is
 * free. The seal's field is the last in the form's list.
 */
function nameSealField(pdfDocument: PDFDocument): void {
  const fields = pdfDocument.catalog
    .lookupMaybe(PDFName.of("AcroForm"), PDFDict)
    ?.lookupMaybe(PDFName.of("Fields"), PDFArray);

  if (!fields || fields.size() < 2) {
    return;
  }

  const name = (index: number) =>
    fields
      .lookupMaybe(index, PDFDict)
      ?.lookupMaybe(PDFName.of("T"), PDFString, PDFHexString)
      ?.decodeText();
  const taken = new Set<string | undefined>();

  for (let index = 0; index < fields.size() - 1; index += 1) {
    taken.add(name(index));
  }

  let number = 1;

  while (taken.has(`Signature${String(number)}`)) {
    number += 1;
  }

  fields
    .lookupMaybe(fields.size() - 1, PDFDict)
    ?.set(PDFName.of("T"), PDFString.of(`Signature${String(number)}`));
}

/**
 * A text for @signpdf's placeholder, which wraps what it is given in
 * PDFString.of: that writes the low byte of every character, as it is, between
 * parentheses. A Thai (or any non-Latin-1) name would become unreadable bytes
 * and a ")" in a name would end the string early. So this returns the string's
 * final bytes, one character per byte: plain text with its parentheses and
 * backslashes escaped, or UTF-16BE behind a byte-order mark (the PDF text-string
 * encoding for anything outside ASCII) with the bytes that need it escaped.
 */
export function pdfLiteralText(value: string): string {
  const escape = (byte: number): string =>
    byte === 0x28 || byte === 0x29 || byte === 0x5c
      ? `\\${String.fromCharCode(byte)}`
      : byte === 0x0d
        ? "\\r"
        : byte === 0x0a
          ? "\\n"
          : String.fromCharCode(byte);
  const isAscii = /^[\x00-\x7f]*$/.test(value);

  if (isAscii) {
    return Array.from(value, (character) =>
      escape(character.charCodeAt(0)),
    ).join("");
  }

  let encoded = "\xfe\xff";

  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);

    encoded += escape(unit >> 8) + escape(unit & 0xff);
  }

  return encoded;
}

/**
 * Adds the seal's placeholder to the document, saves it, and writes the
 * byte range the seal will cover into the saved file. Nothing may change
 * the document after this.
 */
export async function prepareSealedPdf(
  pdfDocument: PDFDocument,
  options: SealOptions,
): Promise<PreparedSealPdf> {
  resolveFormEntries(pdfDocument);
  pdflibAddPlaceholder({
    appName: "MioDio Portal",
    contactInfo: pdfLiteralText(options.contactInfo ?? ""),
    location: pdfLiteralText(options.location ?? ""),
    name: pdfLiteralText(options.name),
    pdfDoc: pdfDocument,
    reason: pdfLiteralText(options.reason),
    signatureLength: SIGNATURE_PLACEHOLDER_BYTES,
    signingTime: options.signingTime ?? new Date(),
    subFilter: SUBFILTER_ETSI_CADES_DETACHED,
  });
  nameSealField(pdfDocument);

  const saved = await pdfDocument.save({ useObjectStreams: false });
  // Without its trailing newline, as @signpdf writes a sealed file: the
  // byte range must end exactly at the end of the file.
  const pdf = removeTrailingNewLine(bufferView(saved));
  const { byteRangePlaceholder, byteRangePlaceholderPosition } =
    findByteRange(pdf);

  if (!byteRangePlaceholder || byteRangePlaceholderPosition === undefined) {
    throw new PdfSealError("The PDF has no seal placeholder.");
  }

  const contentsAt = pdf.indexOf(
    "/Contents ",
    byteRangePlaceholderPosition + byteRangePlaceholder.length,
  );
  const open = contentsAt === -1 ? -1 : pdf.indexOf("<", contentsAt);
  const close = open === -1 ? -1 : pdf.indexOf(">", open);

  if (close === -1) {
    throw new PdfSealError("The PDF has no slot for its seal.");
  }

  const rangeText = `/ByteRange [${[0, open, close + 1, pdf.length - close - 1].join(" ")}]`;

  if (rangeText.length > byteRangePlaceholder.length) {
    throw new PdfSealError("The PDF is too large to seal.");
  }

  pdf.write(
    rangeText.padEnd(byteRangePlaceholder.length, " "),
    byteRangePlaceholderPosition,
    "latin1",
  );

  const bytes = new Uint8Array(pdf.buffer, pdf.byteOffset, pdf.byteLength);

  return {
    bytes,
    signedRanges: [bytes.subarray(0, open), bytes.subarray(close + 1)],
    slot: { close, open },
  };
}

/** Puts the seal's CMS into its slot, in place, and returns the file. */
export function fillSealSignature(
  prepared: PreparedSealPdf,
  cms: Uint8Array,
): Uint8Array {
  const { close, open } = prepared.slot;
  const hex = bufferView(cms).toString("hex");

  if (hex.length > close - open - 1) {
    throw new PdfSealError(
      `The seal (${String(cms.length)} bytes) does not fit its placeholder.`,
    );
  }

  const pdf = bufferView(prepared.bytes);

  pdf.write(hex, open + 1, "latin1");
  // The rest of the slot is zero padding, as it was.
  pdf.fill("0", open + 1 + hex.length, close, "latin1");

  return prepared.bytes;
}

/**
 * Saves the document with a seal over the whole file. Nothing may change the
 * document after this, or the seal no longer verifies.
 */
export async function saveSealedPdf(
  pdfDocument: PDFDocument,
  identity: SealIdentity,
  options: SealOptions,
): Promise<Uint8Array> {
  const prepared = await prepareSealedPdf(pdfDocument, options);

  return fillSealSignature(
    prepared,
    await buildCadesSignature(prepared.signedRanges, identity, {
      timestampUrl: options.timestampUrl ?? null,
    }),
  );
}

export type GeneratedSealIdentity = SealIdentity & { certificatePem: string };

/**
 * Whether a certificate can be read back. Sealing parses it, so one that
 * cannot be (an older install wrote a Thai name into its own certificate as
 * PrintableString) must be replaced rather than reused.
 */
export function isReadableCertificatePem(pem: string): boolean {
  try {
    forge.pki.certificateFromPem(pem);

    return true;
  } catch {
    return false;
  }
}

/**
 * A certificate made and signed by the install itself. It proves only that
 * the holder of this key sealed the file, which is what tamper evidence needs.
 */
export function createSelfSignedSealIdentity({
  commonName,
  organization,
  privateKeyPem,
  publicKeyPem,
  validYears = 20,
}: {
  commonName: string;
  organization?: string | null;
  privateKeyPem: string;
  publicKeyPem: string;
  validYears?: number;
}): GeneratedSealIdentity {
  const certificate = forge.pki.createCertificate();
  const now = new Date();
  const notAfter = new Date(now);

  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + validYears);

  const serial = randomBytes(16);

  serial[0] = serial[0]! & 0x7f;
  certificate.serialNumber = serial.toString("hex");
  certificate.publicKey = forge.pki.publicKeyFromPem(publicKeyPem);
  certificate.validity.notBefore = now;
  certificate.validity.notAfter = notAfter;

  // UTF8String, not forge's default PrintableString, which keeps only the low
  // byte of each character: a Thai name made a certificate that could not be
  // read back at all, and "Łukasz" became "Aukasz".
  // (The typings call this field a Class, but it holds a Type.)
  const utf8 = forge.asn1.Type.UTF8 as unknown as forge.asn1.Class;
  const subject = [
    {
      name: "commonName",
      value: truncateToWholeCharacters(commonName, 64),
      valueTagClass: utf8,
    },
    ...(organization
      ? [
          {
            name: "organizationName",
            value: truncateToWholeCharacters(organization, 64),
            valueTagClass: utf8,
          },
        ]
      : []),
  ];

  certificate.setSubject(subject);
  certificate.setIssuer(subject);
  certificate.setExtensions([
    { cA: false, critical: true, name: "basicConstraints" },
    {
      critical: true,
      digitalSignature: true,
      name: "keyUsage",
      nonRepudiation: true,
    },
    { name: "subjectKeyIdentifier" },
  ]);
  certificate.sign(
    forge.pki.privateKeyFromPem(privateKeyPem),
    forge.md.sha256.create(),
  );

  const certificatePem = forge.pki.certificateToPem(certificate);

  return {
    certificateChainPem: [certificatePem],
    certificatePem,
    privateKeyPem,
  };
}

/** Reads a PKCS#12 bundle (from a certificate authority) into an identity. */
export function sealIdentityFromPkcs12(
  p12: Uint8Array,
  passphrase: string,
): SealIdentity {
  const parsed = forge.pkcs12.pkcs12FromAsn1(
    asn1.fromDer(toBinary(p12)),
    false,
    passphrase,
  );
  const keyBag =
    parsed.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[
      forge.pki.oids.pkcs8ShroudedKeyBag
    ]?.[0] ??
    parsed.getBags({ bagType: forge.pki.oids.keyBag })[
      forge.pki.oids.keyBag
    ]?.[0];
  const certificates = (
    parsed.getBags({ bagType: forge.pki.oids.certBag })[
      forge.pki.oids.certBag
    ] ?? []
  )
    .map((bag) => bag.cert)
    .filter((cert): cert is forge.pki.Certificate => Boolean(cert));
  const privateKey = keyBag?.key as forge.pki.rsa.PrivateKey | undefined;

  if (!privateKey || certificates.length === 0) {
    throw new PdfSealError(
      "SEAL_P12_BASE64 must hold one private key and its certificate.",
    );
  }

  const matching = certificates.find((certificate) => {
    const publicKey = certificate.publicKey as forge.pki.rsa.PublicKey;

    return (
      publicKey.n.compareTo(privateKey.n) === 0 &&
      publicKey.e.compareTo(privateKey.e) === 0
    );
  });

  if (!matching) {
    throw new PdfSealError(
      "No certificate in SEAL_P12_BASE64 matches its private key.",
    );
  }

  return {
    certificateChainPem: [
      matching,
      ...certificates.filter((certificate) => certificate !== matching),
    ].map((certificate) => forge.pki.certificateToPem(certificate)),
    privateKeyPem: forge.pki.privateKeyToPem(privateKey),
  };
}

export const SEAL_TEST_OIDS = OID;
