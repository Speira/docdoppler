import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { isIP } from "node:net";

// TEST-ONLY: a throwaway self-signed certificate built in memory, so that no
// private key is ever committed and the tests need no `openssl` binary.
// node:crypto can sign but has no certificate builder, hence the few lines of
// DER below (ECDSA P-256 / SHA-256, X.509 v3 with basicConstraints CA:TRUE and
// a subjectAltName — the same shape deploy/tls/make-cert.sh produces).
// Never used by the app.

function length(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  if (n < 0x100) return Buffer.from([0x81, n]);
  return Buffer.from([0x82, n >> 8, n & 0xff]);
}

function der(tag: number, ...content: Buffer[]): Buffer {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
}

const SEQUENCE = 0x30;
const oid = (...bytes: number[]) => der(0x06, Buffer.from(bytes));
const OID_ECDSA_SHA256 = oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02);
const OID_COMMON_NAME = oid(0x55, 0x04, 0x03);
const OID_SUBJECT_ALT_NAME = oid(0x55, 0x1d, 0x11);
const OID_BASIC_CONSTRAINTS = oid(0x55, 0x1d, 0x13);

function utcTime(date: Date): Buffer {
  // YYMMDDHHMMSSZ — valid for years 1950–2049, plenty for a test.
  const text = date.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z";
  return der(0x17, Buffer.from(text, "ascii"));
}

function name(commonName: string): Buffer {
  return der(
    SEQUENCE,
    der(0x31, der(SEQUENCE, OID_COMMON_NAME, der(0x0c, Buffer.from(commonName, "utf8")))),
  );
}

function generalName(value: string): Buffer {
  if (isIP(value) === 4) {
    return der(0x87, Buffer.from(value.split(".").map(Number)));
  }
  if (isIP(value) === 6) throw new Error("test certificates only take IPv4 or DNS names");
  return der(0x82, Buffer.from(value, "ascii"));
}

function extension(id: Buffer, critical: boolean, value: Buffer): Buffer {
  return der(
    SEQUENCE,
    id,
    ...(critical ? [der(0x01, Buffer.from([0xff]))] : []),
    der(0x04, value),
  );
}

export type TestCertificateOptions = {
  /** Subject Alternative Names: IPv4 addresses and/or DNS names. */
  names?: readonly string[];
  notBefore?: Date;
  notAfter?: Date;
};

export type TestCertificate = {
  certPem: string;
  keyPem: string;
  privateKey: KeyObject;
};

function pem(label: string, body: Buffer): string {
  const lines = body.toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

export function createTestCertificate(options: TestCertificateOptions = {}): TestCertificate {
  const names = options.names ?? ["127.0.0.1", "localhost"];
  const notBefore = options.notBefore ?? new Date(Date.now() - 3_600_000);
  const notAfter = options.notAfter ?? new Date(Date.now() + 24 * 3_600_000);
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });

  const serial = randomBytes(8);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positive, no leading zero byte
  const algorithm = der(SEQUENCE, OID_ECDSA_SHA256);
  const subject = name("docdoppler test certificate");
  const extensions = [
    extension(OID_BASIC_CONSTRAINTS, true, der(SEQUENCE, der(0x01, Buffer.from([0xff])))),
    ...(names.length > 0
      ? [extension(OID_SUBJECT_ALT_NAME, false, der(SEQUENCE, ...names.map(generalName)))]
      : []),
  ];

  const tbs = der(
    SEQUENCE,
    der(0xa0, der(0x02, Buffer.from([0x02]))), // version 3
    der(0x02, serial),
    algorithm,
    subject, // issuer = subject: self-signed
    der(SEQUENCE, utcTime(notBefore), utcTime(notAfter)),
    subject,
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, der(SEQUENCE, ...extensions)),
  );
  const signature = sign("sha256", tbs, privateKey);
  const certificate = der(
    SEQUENCE,
    tbs,
    algorithm,
    der(0x03, Buffer.from([0x00]), signature),
  );

  return {
    certPem: pem("CERTIFICATE", certificate),
    keyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    privateKey,
  };
}
