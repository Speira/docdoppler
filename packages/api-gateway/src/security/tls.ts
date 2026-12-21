import { createPrivateKey, X509Certificate, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { ConfigError, type TlsSettings } from "../config.js";

// The certificate and private key of the HTTPS listener. The certificate is
// self-signed (deploy/tls/make-cert.sh): the app is local-only, so no public
// authority can vouch for a LAN address. Each browser trusts it once, after
// its SHA-256 fingerprint has been compared — which is why the fingerprint is
// printed at every start.

/** Below this many days of validity left, startup prints a renewal warning. */
export const TLS_RENEWAL_WARNING_DAYS = 30;

export type TlsMaterial = {
  /** PEM, as read from TLS_CERT_FILE. */
  cert: Buffer;
  /** PEM, as read from TLS_KEY_FILE. */
  key: Buffer;
  /** SHA-256 fingerprint, `AB:CD:…` — what browsers and `openssl x509 -fingerprint` show. */
  fingerprint256: string;
  /** Subject Alternative Names as printed by OpenSSL (`IP Address:…, DNS:…`), "" when none. */
  subjectAltName: string;
  notBefore: Date;
  notAfter: Date;
  certificate: X509Certificate;
};

function reason(error: unknown): string {
  // OpenSSL's message for a parse failure names no file content.
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" ? code : "not valid PEM";
}

/**
 * Reads and cross-checks the two files. Throws `ConfigError` (→ one clear
 * line, exit 1) when one is not PEM, the key is passphrase-protected, or the
 * key is not the certificate's. An expired certificate is *not* an error
 * here: the app must still start, see `tlsWarnings`.
 */
export function loadTlsMaterial(settings: TlsSettings): TlsMaterial {
  const cert = readFileSync(settings.certFile);
  const key = readFileSync(settings.keyFile);

  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(cert);
  } catch (error) {
    throw new ConfigError(
      `TLS_CERT_FILE="${settings.certFile}" is not a PEM certificate (${reason(error)}).`,
    );
  }
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(key);
  } catch (error) {
    throw new ConfigError(
      `TLS_KEY_FILE="${settings.keyFile}" is not a usable PEM private key (${reason(error)}). ` +
        `A passphrase-protected key is not supported: the service starts unattended.`,
    );
  }
  if (!certificate.checkPrivateKey(privateKey)) {
    throw new ConfigError(
      `TLS_KEY_FILE="${settings.keyFile}" is not the private key of the certificate in ` +
        `TLS_CERT_FILE="${settings.certFile}" (files from two different generations?).`,
    );
  }
  return {
    cert,
    key,
    fingerprint256: certificate.fingerprint256,
    subjectAltName: certificate.subjectAltName ?? "",
    notBefore: new Date(certificate.validFrom),
    notAfter: new Date(certificate.validTo),
    certificate,
  };
}

/** Whole days until the certificate expires; negative once it has. */
export function daysUntilExpiry(material: Pick<TlsMaterial, "notAfter">, now: number): number {
  return Math.floor((material.notAfter.getTime() - now) / 86_400_000);
}

/**
 * Things that do not stop the server but that somebody must act on: validity
 * period, and a HOST the certificate does not cover (every browser would show
 * a name-mismatch error that no import can fix).
 */
export function tlsWarnings(material: TlsMaterial, host: string, now: number): string[] {
  const warnings: string[] = [];
  const days = daysUntilExpiry(material, now);
  if (material.notBefore.getTime() > now) {
    warnings.push(
      `The TLS certificate is not valid before ${material.notBefore.toISOString()} — ` +
        `is this machine's clock right? Browsers will refuse it until then.`,
    );
  }
  if (days < 0) {
    warnings.push(
      `The TLS certificate EXPIRED on ${material.notAfter.toISOString()}: browsers show a ` +
        `security error. Renew it now (deploy/tls/README.md, "Renewal").`,
    );
  } else if (days <= TLS_RENEWAL_WARNING_DAYS) {
    warnings.push(
      `The TLS certificate expires in ${days} day(s), on ${material.notAfter.toISOString()}. ` +
        `Renew it before then (deploy/tls/README.md, "Renewal").`,
    );
  }
  if (material.subjectAltName === "") {
    warnings.push(
      "The TLS certificate has no Subject Alternative Name: browsers will reject it for " +
        "every address. Generate it with deploy/tls/make-cert.sh.",
    );
  } else if (isIP(host) !== 0 && !isWildcardAddress(host)) {
    if (material.certificate.checkIP(host) === undefined) {
      warnings.push(
        `HOST=${host} is not among the certificate's names (${material.subjectAltName}): ` +
          `https://${host.includes(":") ? `[${host}]` : host}/ will show a name-mismatch error. ` +
          `Generate a certificate for this address (deploy/tls/make-cert.sh).`,
      );
    }
  }
  return warnings;
}

function isWildcardAddress(host: string): boolean {
  return host === "0.0.0.0" || host === "::";
}
