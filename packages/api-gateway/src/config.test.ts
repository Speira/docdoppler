import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ConfigError,
  DB_FILE_NAME,
  DEFAULT_DATA_DIR,
  DEFAULT_STATIC_DIR,
  loadConfig,
} from "./config.js";

describe("loadConfig", () => {
  it("falls back to loopback, port 3000 and the package data directory", () => {
    expect(loadConfig({})).toEqual({
      host: "127.0.0.1",
      port: 3000,
      tls: null,
      worklistHttpPort: 3080,
      dbPath: path.join(DEFAULT_DATA_DIR, DB_FILE_NAME),
      staticDir: DEFAULT_STATIC_DIR,
      auth: {
        cookieSecure: false,
        sessionIdleMs: 30 * 60_000,
        sessionMaxMs: 12 * 3_600_000,
        lockoutThreshold: 5,
        lockoutMs: 15 * 60_000,
      },
    });
  });

  it("keeps the default database where it has always been", () => {
    expect(loadConfig({}).dbPath).toBe(
      path.resolve(import.meta.dirname, "../data/docdoppler.sqlite3"),
    );
  });

  it("treats empty variables as unset", () => {
    expect(loadConfig({ HOST: "", PORT: " ", DATA_DIR: "", DB_PATH: "", STATIC_DIR: "" })).toEqual(
      loadConfig({}),
    );
  });

  it("reads HOST and PORT", () => {
    const config = loadConfig({ HOST: "0.0.0.0", PORT: "8080" });
    expect(config.host).toBe("0.0.0.0");
    expect(config.port).toBe(8080);
  });

  it.each(["localhost", "::1", "192.168.1.20", "clinic-pc.local"])(
    "accepts HOST=%s",
    (host) => {
      expect(loadConfig({ HOST: host }).host).toBe(host);
    },
  );

  it.each(["http://localhost", "127.0.0.1:3000", "bad host", "999.1.1.1.1/"])(
    "rejects HOST=%s",
    (host) => {
      expect(() => loadConfig({ HOST: host })).toThrow(ConfigError);
    },
  );

  it.each(["0", "65536", "-1", "3000.5", "abc", "30 00", "0x50", "1e3"])(
    "rejects PORT=%s",
    (port) => {
      expect(() => loadConfig({ PORT: port })).toThrow(/PORT=/);
    },
  );

  it("puts the database file inside DATA_DIR", () => {
    expect(loadConfig({ DATA_DIR: "/srv/docdoppler" }).dbPath).toBe(
      path.resolve("/srv/docdoppler", DB_FILE_NAME),
    );
  });

  it("resolves a relative DATA_DIR against the working directory", () => {
    expect(loadConfig({ DATA_DIR: "some/dir" }).dbPath).toBe(
      path.resolve("some/dir", DB_FILE_NAME),
    );
  });

  it("lets DB_PATH win over DATA_DIR", () => {
    expect(
      loadConfig({ DB_PATH: "/srv/a/clinic.sqlite3", DATA_DIR: "/srv/b" }).dbPath,
    ).toBe(path.resolve("/srv/a/clinic.sqlite3"));
  });

  it.each([":memory:", "file:clinic.db", "/srv/docdoppler/"])(
    "rejects DB_PATH=%s",
    (dbPath) => {
      expect(() => loadConfig({ DB_PATH: dbPath })).toThrow(/DB_PATH=/);
    },
  );

  it("defaults the frontend directory to client-secretary's build output", () => {
    expect(loadConfig({}).staticDir).toBe(
      path.resolve(import.meta.dirname, "../../client-secretary/dist/client"),
    );
  });

  it("resolves STATIC_DIR to an absolute path", () => {
    expect(loadConfig({ STATIC_DIR: "/srv/docdoppler/www" }).staticDir).toBe(
      path.resolve("/srv/docdoppler/www"),
    );
    expect(loadConfig({ STATIC_DIR: "some/www" }).staticDir).toBe(
      path.resolve("some/www"),
    );
  });

  it.each(["http://localhost:3001", "file:///srv/www", "/srv/www/_shell.html"])(
    "rejects STATIC_DIR=%s",
    (staticDir) => {
      expect(() => loadConfig({ STATIC_DIR: staticDir })).toThrow(/STATIC_DIR=/);
    },
  );

  describe("sessions and sign-in protection", () => {
    it("reads every variable", () => {
      expect(
        loadConfig({
          SESSION_COOKIE_SECURE: "false",
          SESSION_IDLE_MINUTES: "10",
          SESSION_MAX_HOURS: "8",
          LOGIN_MAX_FAILURES: "3",
          LOGIN_LOCKOUT_MINUTES: "60",
        }).auth,
      ).toEqual({
        cookieSecure: false,
        sessionIdleMs: 600_000,
        sessionMaxMs: 8 * 3_600_000,
        lockoutThreshold: 3,
        lockoutMs: 3_600_000,
      });
    });

    it("leaves the cookie without Secure over plain HTTP", () => {
      expect(loadConfig({}).auth.cookieSecure).toBe(false);
      expect(loadConfig({ SESSION_COOKIE_SECURE: "0" }).auth.cookieSecure).toBe(false);
      expect(loadConfig({ SESSION_COOKIE_SECURE: "FALSE" }).auth.cookieSecure).toBe(false);
    });

    it.each([
      { SESSION_COOKIE_SECURE: "yes" },
      { SESSION_COOKIE_SECURE: "on" },
      { SESSION_IDLE_MINUTES: "0" },
      { SESSION_IDLE_MINUTES: "30m" },
      { SESSION_IDLE_MINUTES: "-5" },
      { SESSION_IDLE_MINUTES: "1441" },
      { SESSION_MAX_HOURS: "0" },
      { SESSION_MAX_HOURS: "169" },
      { SESSION_MAX_HOURS: "1.5" },
      { LOGIN_MAX_FAILURES: "0" },
      { LOGIN_MAX_FAILURES: "many" },
      { LOGIN_LOCKOUT_MINUTES: "0" },
      { SESSION_IDLE_MINUTES: "120", SESSION_MAX_HOURS: "1" },
    ])("rejects %j", (env) => {
      expect(() => loadConfig(env)).toThrow(ConfigError);
    });
  });
  // The files only need to exist with the right permissions here: their
  // content is parsed at startup (security/tls.test.ts), not by loadConfig.
  describe("TLS", () => {
    let dir: string;
    let certFile: string;
    let keyFile: string;
    const tlsEnv = () => ({ TLS_CERT_FILE: certFile, TLS_KEY_FILE: keyFile });

    beforeAll(() => {
      dir = mkdtempSync(path.join(os.tmpdir(), "docdoppler-config-tls-"));
      certFile = path.join(dir, "cert.pem");
      keyFile = path.join(dir, "key.pem");
      writeFileSync(certFile, "placeholder", { mode: 0o644 });
      writeFileSync(keyFile, "placeholder", { mode: 0o600 });
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it("is off by default: plain HTTP, exactly as before", () => {
      const config = loadConfig({});
      expect(config.tls).toBeNull();
      expect(config.auth.cookieSecure).toBe(false);
    });

    it("turns on with both files, and the cookie becomes Secure by itself", () => {
      const config = loadConfig(tlsEnv());
      expect(config.tls).toEqual({ certFile, keyFile });
      expect(config.auth.cookieSecure).toBe(true);
      expect(config.worklistHttpPort).toBe(3080);
    });

    it("accepts an explicit SESSION_COOKIE_SECURE=true with TLS", () => {
      expect(
        loadConfig({ ...tlsEnv(), SESSION_COOKIE_SECURE: "true" }).auth.cookieSecure,
      ).toBe(true);
      expect(loadConfig({ ...tlsEnv(), SESSION_COOKIE_SECURE: "1" }).auth.cookieSecure).toBe(true);
    });

    it("refuses TLS with SESSION_COOKIE_SECURE=false", () => {
      expect(() => loadConfig({ ...tlsEnv(), SESSION_COOKIE_SECURE: "false" })).toThrow(
        /SESSION_COOKIE_SECURE=false while TLS_CERT_FILE/,
      );
    });

    it.each(["true", "1", "TRUE"])(
      "refuses SESSION_COOKIE_SECURE=%s over plain HTTP, saying nobody could sign in",
      (value) => {
        expect(() => loadConfig({ SESSION_COOKIE_SECURE: value })).toThrow(ConfigError);
        expect(() => loadConfig({ SESSION_COOKIE_SECURE: value })).toThrow(
          /plain HTTP.*nobody could sign in/,
        );
      },
    );

    it("refuses one file without the other", () => {
      expect(() => loadConfig({ TLS_CERT_FILE: certFile })).toThrow(
        /TLS_CERT_FILE is set but TLS_KEY_FILE is not/,
      );
      expect(() => loadConfig({ TLS_KEY_FILE: keyFile })).toThrow(
        /TLS_KEY_FILE is set but TLS_CERT_FILE is not/,
      );
      // An empty value counts as unset.
      expect(() => loadConfig({ TLS_CERT_FILE: certFile, TLS_KEY_FILE: " " })).toThrow(
        /TLS_KEY_FILE is not/,
      );
    });

    it("refuses the same file for both", () => {
      expect(() => loadConfig({ TLS_CERT_FILE: keyFile, TLS_KEY_FILE: keyFile })).toThrow(
        /same file/,
      );
    });

    it("refuses a missing file, naming the variable", () => {
      expect(() =>
        loadConfig({ TLS_CERT_FILE: path.join(dir, "absent.pem"), TLS_KEY_FILE: keyFile }),
      ).toThrow(/TLS_CERT_FILE=.*does not exist/);
      expect(() =>
        loadConfig({ TLS_CERT_FILE: certFile, TLS_KEY_FILE: path.join(dir, "absent.key") }),
      ).toThrow(/TLS_KEY_FILE=.*does not exist/);
    });

    it("refuses a directory", () => {
      const sub = path.join(dir, "sub");
      mkdirSync(sub, { recursive: true });
      expect(() => loadConfig({ TLS_CERT_FILE: sub, TLS_KEY_FILE: keyFile })).toThrow(
        /TLS_CERT_FILE=.*not a regular file/,
      );
    });

    // root reads anything, so the check below cannot fail for it.
    it.skipIf(process.getuid?.() === 0)("refuses a file this account cannot read", () => {
      const unreadable = path.join(dir, "unreadable.pem");
      writeFileSync(unreadable, "placeholder", { mode: 0o000 });
      expect(() => loadConfig({ TLS_CERT_FILE: unreadable, TLS_KEY_FILE: keyFile })).toThrow(
        /TLS_CERT_FILE=.*not allowed to read/,
      );
    });

    it.each([
      [0o640, "0640"],
      [0o644, "0644"],
      [0o604, "0604"],
      [0o620, "0620"],
    ])("refuses a private key with mode %o", (mode, shown) => {
      const looseKey = path.join(dir, `loose-${shown}.pem`);
      writeFileSync(looseKey, "placeholder");
      chmodSync(looseKey, mode);
      expect(() => loadConfig({ TLS_CERT_FILE: certFile, TLS_KEY_FILE: looseKey })).toThrow(
        new RegExp(`TLS_KEY_FILE=.*mode ${shown}.*chmod 600`),
      );
    });

    it.each([0o600, 0o400])("accepts a private key with mode %o", (mode) => {
      const tightKey = path.join(dir, `tight-${mode.toString(8)}.pem`);
      writeFileSync(tightKey, "placeholder");
      chmodSync(tightKey, mode);
      expect(loadConfig({ TLS_CERT_FILE: certFile, TLS_KEY_FILE: tightKey }).tls?.keyFile).toBe(
        tightKey,
      );
    });

    it("does not care about the certificate's permissions: it is public", () => {
      expect(loadConfig(tlsEnv()).tls?.certFile).toBe(certFile);
    });

    it("resolves relative paths against the working directory", () => {
      const relative = path.relative(process.cwd(), certFile);
      expect(loadConfig({ TLS_CERT_FILE: relative, TLS_KEY_FILE: keyFile }).tls?.certFile).toBe(
        certFile,
      );
    });

    it("reads WORKLIST_HTTP_PORT and rejects a bad one, TLS or not", () => {
      expect(loadConfig({ ...tlsEnv(), WORKLIST_HTTP_PORT: "4080" }).worklistHttpPort).toBe(4080);
      expect(() => loadConfig({ WORKLIST_HTTP_PORT: "0" })).toThrow(/WORKLIST_HTTP_PORT=/);
      expect(() => loadConfig({ ...tlsEnv(), WORKLIST_HTTP_PORT: "http" })).toThrow(
        /WORKLIST_HTTP_PORT=/,
      );
    });

    it("refuses the same port for HTTPS and the worklist listener — only when TLS is on", () => {
      expect(() => loadConfig({ ...tlsEnv(), PORT: "3080" })).toThrow(/same as PORT/);
      expect(() =>
        loadConfig({ ...tlsEnv(), PORT: "4000", WORKLIST_HTTP_PORT: "4000" }),
      ).toThrow(/same as PORT/);
      expect(loadConfig({ PORT: "3080" }).port).toBe(3080);
    });
  });
});
