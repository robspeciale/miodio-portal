// Test helper adapted from SignuDoc (MIT, Copyright (c) 2026 Nyllon Software) via miodio-sign.
import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { createServer, type Server } from "node:http";

import forge from "node-forge";

import { setTimestampRootsForTests } from "./timestamp-test-roots";

// Test stand-in for time-stamping services. Each one answers with a token
// signed by a real test authority (a CA, sometimes an intermediate, and a
// time-stamping certificate made here), so the app's full check of a token
// runs for real. Options spoil one thing at a time.

const a = forge.asn1;
const OID = {
  anyExtendedKeyUsage: "2.5.29.37.0",
  contentType: "1.2.840.113549.1.9.3",
  extKeyUsage: "2.5.29.37",
  messageDigest: "1.2.840.113549.1.9.4",
  serverAuth: "1.3.6.1.5.5.7.3.1",
  sha1: "1.3.14.3.2.26",
  sha256: "2.16.840.1.101.3.4.2.1",
  sha256WithRsa: "1.2.840.113549.1.1.11",
  signedData: "1.2.840.113549.1.7.2",
  signingCertificate: "1.2.840.113549.1.9.16.2.12",
  signingCertificateV2: "1.2.840.113549.1.9.16.2.47",
  timeStamping: "1.3.6.1.5.5.7.3.8",
  tstInfo: "1.2.840.113549.1.9.16.1.4",
};

const seq = (value: forge.asn1.Asn1[]) =>
  a.create(a.Class.UNIVERSAL, a.Type.SEQUENCE, true, value);
const set = (value: forge.asn1.Asn1[]) =>
  a.create(a.Class.UNIVERSAL, a.Type.SET, true, value);
const oid = (value: string) =>
  a.create(a.Class.UNIVERSAL, a.Type.OID, false, a.oidToDer(value).getBytes());
const integer = (value: string) =>
  a.create(a.Class.UNIVERSAL, a.Type.INTEGER, false, value);
const octets = (value: string) =>
  a.create(a.Class.UNIVERSAL, a.Type.OCTETSTRING, false, value);
const nil = () => a.create(a.Class.UNIVERSAL, a.Type.NULL, false, "");
const tagged = (n: number, value: forge.asn1.Asn1[]) =>
  a.create(a.Class.CONTEXT_SPECIFIC, n, true, value);
const attribute = (type: string, value: forge.asn1.Asn1) =>
  seq([oid(type), set([value])]);

type Keys = { privateKey: string; publicKey: forge.pki.PublicKey };

function makeKeys(): Keys {
  const pair = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  });

  return {
    privateKey: pair.privateKey,
    publicKey: forge.pki.publicKeyFromPem(pair.publicKey),
  };
}

/** An extended key usage extension with these purposes, as raw DER. */
function extendedKeyUsage(purposes: string[], critical: boolean) {
  return {
    critical,
    id: OID.extKeyUsage,
    value: a.toDer(seq(purposes.map(oid))).getBytes(),
  };
}

function issue({
  extensions,
  hash = "sha256",
  issuer,
  keys,
  name,
  serial,
}: {
  extensions: object[];
  hash?: "md5" | "sha1" | "sha256";
  issuer: { keys: Keys; name: forge.pki.CertificateField[] } | null;
  keys: Keys;
  name: string;
  serial: string;
}): forge.pki.Certificate {
  const certificate = forge.pki.createCertificate();
  const subject = [{ name: "commonName", value: name }];

  certificate.publicKey = keys.publicKey;
  certificate.serialNumber = serial;
  certificate.validity.notBefore = new Date("2020-01-01T00:00:00Z");
  certificate.validity.notAfter = new Date("2046-01-01T00:00:00Z");
  certificate.setSubject(subject);
  certificate.setIssuer(issuer ? issuer.name : subject);
  certificate.setExtensions(extensions);
  certificate.sign(
    forge.pki.privateKeyFromPem((issuer ?? { keys }).keys.privateKey),
    forge.md[hash].create(),
  );

  return certificate;
}

/** The intermediate certificate authority between the root and the time-stamping certificate. */
export type IntermediateSpec = {
  /** basicConstraints cA. Leave out basicConstraints entirely with null. */
  ca?: boolean | null;
  /** basicConstraints pathLenConstraint. */
  pathLength?: number;
  /** keyUsage: may sign certificates, or only sign data. Leave it out with null. */
  keyUsage?: "keyCertSign" | "digitalSignature" | null;
  /** Extended key usages, by OID. */
  extendedKeyUsage?: string[];
};

export type ChainSpec = {
  /** The root's pathLenConstraint. */
  rootPathLength?: number;
  /** An intermediate between the root and the time-stamping certificate. */
  intermediate?: IntermediateSpec;
  /** How the time-stamping certificate's issuer signed it. */
  tsaSignatureHash?: "md5" | "sha1" | "sha256";
  /** Whether the time-stamping certificate's EKU is marked critical. */
  ekuCritical?: boolean;
  /** The time-stamping certificate's extended key usages. */
  tsaPurposes?: string[];
};

export type Authority = {
  /** The root, which tests trust (for the "Trusted" authorities). */
  caPem: string;
  /** The time-stamping certificate. */
  certificate: forge.pki.Certificate;
  /** Certificates above it that go into the token (an intermediate). */
  intermediates: forge.pki.Certificate[];
  keyPem: string;
};

type Root = {
  certificate: forge.pki.Certificate;
  keys: Keys;
  name: forge.pki.CertificateField[];
};

const roots = new Map<string, Root>();

function rootFor(name: string, pathLength?: number): Root {
  const key = name + "/" + String(pathLength);
  let root = roots.get(key);

  if (!root) {
    const keys = makeKeys();
    const certificate = issue({
      extensions: [
        {
          cA: true,
          critical: true,
          name: "basicConstraints",
          ...(pathLength === undefined
            ? {}
            : { pathLenConstraint: pathLength }),
        },
        { critical: true, keyCertSign: true, name: "keyUsage", cRLSign: true },
      ],
      issuer: null,
      keys,
      name: name + " Test Root",
      serial: "01",
    });

    root = {
      certificate,
      keys,
      name: certificate.subject.attributes as forge.pki.CertificateField[],
    };
    roots.set(key, root);
  }

  return root;
}

function makeAuthority(name: string, chain: ChainSpec = {}): Authority {
  const root = rootFor(name, chain.rootPathLength);
  let issuer: { keys: Keys; name: forge.pki.CertificateField[] } = root;
  const intermediates: forge.pki.Certificate[] = [];

  if (chain.intermediate) {
    const spec = chain.intermediate;
    const keys = makeKeys();
    const extensions: object[] = [];

    if (spec.ca !== null) {
      extensions.push({
        cA: spec.ca ?? true,
        critical: true,
        name: "basicConstraints",
        ...(spec.pathLength === undefined
          ? {}
          : { pathLenConstraint: spec.pathLength }),
      });
    }

    if (spec.keyUsage !== null) {
      extensions.push(
        spec.keyUsage === "digitalSignature"
          ? { critical: true, digitalSignature: true, name: "keyUsage" }
          : { critical: true, keyCertSign: true, name: "keyUsage" },
      );
    }

    if (spec.extendedKeyUsage) {
      extensions.push(extendedKeyUsage(spec.extendedKeyUsage, false));
    }

    const certificate = issue({
      extensions,
      issuer: root,
      keys,
      name: name + " Intermediate",
      serial: "0100",
    });

    intermediates.push(certificate);
    issuer = {
      keys,
      name: certificate.subject.attributes as forge.pki.CertificateField[],
    };
  }

  const tsa = makeKeys();
  const tsaCert = issue({
    extensions: [
      extendedKeyUsage(
        chain.tsaPurposes ?? [OID.timeStamping],
        chain.ekuCritical ?? true,
      ),
    ],
    hash: chain.tsaSignatureHash ?? "sha256",
    issuer,
    keys: tsa,
    name: name + " Timestamp",
    serial: "0200",
  });

  return {
    caPem: forge.pki.certificateToPem(root.certificate),
    certificate: tsaCert,
    intermediates,
    keyPem: tsa.privateKey,
  };
}

const authorities = new Map<string, Authority>();

/** The authority tests trust, with the chain given (by default root, then the time-stamping certificate). */
export function trustedAuthority(chain: ChainSpec = {}): Authority {
  const key = JSON.stringify(chain);
  let authority = authorities.get(key);

  if (!authority) {
    authority = makeAuthority("Trusted", chain);
    authorities.set(key, authority);
  }

  return authority;
}

let stranger: Authority | undefined;

export type FakeTsaOptions = {
  /** Flip a bit in the token's signature. */
  badSignature?: boolean;
  /** The certificate chain behind the token (trusted root). */
  chain?: ChainSpec;
  /** How the token names its signing certificate: ESSCertIDv2 (the default), v1, none, or a wrong hash. */
  certId?: "v2" | "v1" | "none" | "wrong";
  /** The answer's content type. */
  contentType?: string;
  /** The token's time; now when not given. */
  genTime?: Date;
  /** The hash algorithm the token names. */
  hash?: "sha1" | "sha256";
  /** Bytes of padding in the token, as a long chain would add. */
  padding?: number;
  /** The PKIStatus of the answer (0 = granted). */
  pkiStatus?: number;
  /** Answer 307 to this address, as a redirect. */
  redirectTo?: string;
  /** Answer with this HTTP status and no token. */
  status?: number;
  /** Answer 503 once this many requests have had a token. */
  failAfter?: number;
  /** Sign with an authority the test does not trust. */
  untrusted?: boolean;
  /** Wait this long before answering. */
  delayMs?: number;
  /** The TSTInfo version. */
  version?: number;
  /** Answer for some other hash. */
  wrongImprint?: boolean;
  /** Answer with some other nonce. */
  wrongNonce?: boolean;
};

function generalizedTime(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:T]/g, "")
    .replace(/\.\d+Z$/, "Z");
}

function certificateId(
  options: FakeTsaOptions,
  certificateDer: Buffer,
): forge.asn1.Asn1[] {
  const which = options.certId ?? "v2";

  if (which === "none") {
    return [];
  }

  if (which === "v1") {
    return [
      attribute(
        OID.signingCertificate,
        seq([
          seq([
            seq([
              octets(
                createHash("sha1").update(certificateDer).digest("binary"),
              ),
            ]),
          ]),
        ]),
      ),
    ];
  }

  const hashed =
    which === "wrong"
      ? "x".repeat(32)
      : createHash("sha256").update(certificateDer).digest("binary");

  return [
    attribute(OID.signingCertificateV2, seq([seq([seq([octets(hashed)])])])),
  ];
}

/** A time-stamp token (CMS ContentInfo) for this imprint and nonce, made as the options say. */
export function buildFakeToken(
  options: FakeTsaOptions,
  imprintAlgorithm: forge.asn1.Asn1,
  hashed: string,
  nonce: string,
): forge.asn1.Asn1 {
  const authority = options.untrusted
    ? (stranger ??= makeAuthority("Stranger"))
    : trustedAuthority(options.chain);
  const tstInfoDer = a
    .toDer(
      seq([
        integer(String.fromCharCode(options.version ?? 1)),
        oid("1.2.3.4"),
        seq([
          options.hash === "sha1"
            ? seq([oid(OID.sha1), nil()])
            : imprintAlgorithm,
          octets(options.wrongImprint ? "x".repeat(32) : hashed),
        ]),
        integer(String.fromCharCode(7)),
        a.create(
          a.Class.UNIVERSAL,
          a.Type.GENERALIZEDTIME,
          false,
          generalizedTime(options.genTime ?? new Date()),
        ),
        integer(options.wrongNonce ? String.fromCharCode(1, 2, 3) : nonce),
      ]),
    )
    .getBytes();
  const certificateDer = Buffer.from(
    a.toDer(forge.pki.certificateToAsn1(authority.certificate)).getBytes(),
    "binary",
  );
  const signedAttributes = [
    attribute(OID.contentType, oid(OID.tstInfo)),
    attribute(
      OID.messageDigest,
      octets(
        createHash("sha256")
          .update(Buffer.from(tstInfoDer, "binary"))
          .digest("binary"),
      ),
    ),
    ...certificateId(options, certificateDer),
  ];
  const signer = createSign("sha256");

  signer.update(
    Buffer.from(a.toDer(set(signedAttributes)).getBytes(), "binary"),
  );

  const signature = signer.sign(authority.keyPem);

  if (options.badSignature) {
    signature[10] = signature[10]! ^ 1;
  }

  const certificates = [authority.certificate, ...authority.intermediates].map(
    (certificate) => forge.pki.certificateToAsn1(certificate),
  );

  return seq([
    oid(OID.signedData),
    tagged(0, [
      seq([
        integer(String.fromCharCode(3)),
        set([seq([oid(OID.sha256), nil()])]),
        seq([oid(OID.tstInfo), tagged(0, [octets(tstInfoDer)])]),
        tagged(0, certificates),
        ...(options.padding
          ? [tagged(1, [octets("\u0000".repeat(options.padding))])]
          : []),
        set([
          seq([
            integer(String.fromCharCode(1)),
            seq([
              forge.pki.distinguishedNameToAsn1(authority.certificate.issuer),
              integer(
                forge.util.hexToBytes(authority.certificate.serialNumber),
              ),
            ]),
            seq([oid(OID.sha256), nil()]),
            tagged(0, signedAttributes),
            seq([oid(OID.sha256WithRsa), nil()]),
            octets(signature.toString("binary")),
          ]),
        ]),
      ]),
    ]),
  ]);
}

/**
 * Starts one fake service per option set, on local ports. `hits` counts the
 * requests each one got, in the same order as `urls`. The test authority is
 * trusted for the length of `run`.
 */
export async function withFakeTimestampServers(
  configs: FakeTsaOptions[],
  run: (urls: string[], hits: number[]) => Promise<void>,
) {
  const hits = configs.map(() => 0);
  const servers: Server[] = [];
  const urls: string[] = [];

  setTimestampRootsForTests([
    ...new Set(configs.map((options) => trustedAuthority(options.chain).caPem)),
    trustedAuthority().caPem,
  ]);

  try {
    for (const [index, options] of configs.entries()) {
      const server = createServer((request, response) => {
        hits[index] = hits[index]! + 1;

        const chunks: Buffer[] = [];

        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const answer = () => {
            if (
              options.status ||
              (options.failAfter !== undefined &&
                hits[index]! > options.failAfter)
            ) {
              response.writeHead(options.status ?? 503).end();
              return;
            }

            if (options.redirectTo) {
              response.writeHead(307, { location: options.redirectTo }).end();
              return;
            }

            // TimeStampReq { version, messageImprint, nonce, certReq }
            const query = a.fromDer(Buffer.concat(chunks).toString("binary"));
            const [, messageImprint, nonce] = query.value as forge.asn1.Asn1[];
            const fields = messageImprint!.value as forge.asn1.Asn1[];
            const reply = seq([
              seq([integer(String.fromCharCode(options.pkiStatus ?? 0))]),
              buildFakeToken(
                options,
                fields[0]!,
                fields[1]!.value as string,
                nonce!.value as string,
              ),
            ]);

            response.writeHead(200, {
              "content-type":
                options.contentType ?? "application/timestamp-reply",
            });
            response.end(Buffer.from(a.toDer(reply).getBytes(), "binary"));
          };

          if (options.delayMs) {
            setTimeout(answer, options.delayMs);
          } else {
            answer();
          }
        });
      });

      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      servers.push(server);

      const address = server.address();

      urls.push(
        "http://127.0.0.1:" +
          String(typeof address === "object" && address ? address.port : 0) +
          "/",
      );
    }

    await run(urls, hits);
  } finally {
    setTimestampRootsForTests(null);
    servers.forEach((server) => {
      server.closeAllConnections();
      server.close();
    });
  }
}

export { OID as FAKE_TSA_OIDS };
