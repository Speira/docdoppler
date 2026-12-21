import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfigError } from "../config.js";
import { createTestCertificate } from "./test-certificate.js";
import { daysUntilExpiry, loadTlsMaterial, tlsWarnings } from "./tls.js";

// Key material is generated here, at test time, and thrown away.

const DAY = 86_400_000;

describe("loadTlsMaterial", () => {
  let dir: string;
  const write = (name: string, content: string): string => {
    const file = path.join(dir, name);
    writeFileSync(file, content, { mode: 0o600 });
    return file;
  };

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "docdoppler-tls-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reads a matching pair and reports fingerprint, names and expiry", () => {
    const notAfter = new Date(Date.UTC(2031, 0, 15, 12, 0, 0));
    const pair = createTestCertificate({ names: ["192.168.1.20", "clinic-pc"], notAfter });
    const material = loadTlsMaterial({
      certFile: write("ok-cert.pem", pair.certPem),
      keyFile: write("ok-key.pem", pair.keyPem),
    });
    expect(material.fingerprint256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(material.subjectAltName).toBe("IP Address:192.168.1.20, DNS:clinic-pc");
    expect(material.notAfter.toISOString()).toBe("2031-01-15T12:00:00.000Z");
    expect(material.cert.toString()).toBe(pair.certPem);
  });

  it("refuses a key that belongs to another certificate", () => {
    const one = createTestCertificate();
    const other = createTestCertificate();
    const settings = {
      certFile: write("one-cert.pem", one.certPem),
      keyFile: write("other-key.pem", other.keyPem),
    };
    expect(() => loadTlsMaterial(settings)).toThrow(ConfigError);
    expect(() => loadTlsMaterial(settings)).toThrow(/not the private key of the certificate/);
  });

  it("refuses files that are not PEM, without quoting their content", () => {
    const pair = createTestCertificate();
    const garbage = write("garbage.pem", "SECRET-LOOKING-CONTENT");
    const call = (settings: { certFile: string; keyFile: string }) => {
      try {
        loadTlsMaterial(settings);
      } catch (error) {
        return error;
      }
      return undefined;
    };
    const badCert = call({ certFile: garbage, keyFile: write("k.pem", pair.keyPem) });
    expect(badCert).toBeInstanceOf(ConfigError);
    expect(String(badCert)).toMatch(/TLS_CERT_FILE=.*not a PEM certificate/);
    const badKey = call({ certFile: write("c.pem", pair.certPem), keyFile: garbage });
    expect(badKey).toBeInstanceOf(ConfigError);
    expect(String(badKey)).toMatch(/TLS_KEY_FILE=.*not a usable PEM private key/);
    expect(String(badCert) + String(badKey)).not.toContain("SECRET-LOOKING-CONTENT");
  });

  it("refuses the two files swapped", () => {
    const pair = createTestCertificate();
    expect(() =>
      loadTlsMaterial({
        certFile: write("swapped-cert.pem", pair.keyPem),
        keyFile: write("swapped-key.pem", pair.certPem),
      }),
    ).toThrow(/TLS_CERT_FILE=.*not a PEM certificate/);
  });
});

describe("tlsWarnings", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "docdoppler-tls-warn-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const now = Date.UTC(2027, 5, 1, 12, 0, 0);
  let counter = 0;
  function material(options: Parameters<typeof createTestCertificate>[0]) {
    const pair = createTestCertificate(options);
    counter += 1;
    const certFile = path.join(dir, `cert-${counter}.pem`);
    const keyFile = path.join(dir, `key-${counter}.pem`);
    writeFileSync(certFile, pair.certPem);
    writeFileSync(keyFile, pair.keyPem, { mode: 0o600 });
    return loadTlsMaterial({ certFile, keyFile });
  }
  const valid = {
    names: ["192.168.1.20", "clinic-pc"],
    notBefore: new Date(now - 10 * DAY),
    notAfter: new Date(now + 400 * DAY),
  };

  it("says nothing about a certificate that is valid and covers HOST", () => {
    const m = material(valid);
    expect(daysUntilExpiry(m, now)).toBe(400);
    expect(tlsWarnings(m, "192.168.1.20", now)).toEqual([]);
    // 0.0.0.0 and host names cannot be checked against an address list.
    expect(tlsWarnings(m, "0.0.0.0", now)).toEqual([]);
    expect(tlsWarnings(m, "clinic-pc", now)).toEqual([]);
  });

  it("warns ahead of expiry, and louder once expired — without refusing to start", () => {
    const soon = tlsWarnings(material({ ...valid, notAfter: new Date(now + 12 * DAY) }), "0.0.0.0", now);
    expect(soon).toHaveLength(1);
    expect(soon[0]).toMatch(/expires in 12 day\(s\)/);

    const expired = material({ ...valid, notAfter: new Date(now - 3 * DAY) });
    expect(daysUntilExpiry(expired, now)).toBeLessThan(0);
    const warnings = tlsWarnings(expired, "0.0.0.0", now);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/EXPIRED/);
  });

  it("warns when the certificate is not valid yet (wrong clock)", () => {
    const warnings = tlsWarnings(
      material({ ...valid, notBefore: new Date(now + 2 * DAY) }),
      "192.168.1.20",
      now,
    );
    expect(warnings.join("\n")).toMatch(/not valid before/);
  });

  it("warns when HOST is an address the certificate does not name", () => {
    const warnings = tlsWarnings(material(valid), "192.168.1.99", now);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/HOST=192\.168\.1\.99 is not among the certificate's names/);
  });

  it("warns when the certificate has no Subject Alternative Name at all", () => {
    const warnings = tlsWarnings(material({ ...valid, names: [] }), "192.168.1.20", now);
    expect(warnings.join("\n")).toMatch(/no Subject Alternative Name/);
  });
});
