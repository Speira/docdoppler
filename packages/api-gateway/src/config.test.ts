import path from "node:path";
import { describe, expect, it } from "vitest";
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
          SESSION_COOKIE_SECURE: "true",
          SESSION_IDLE_MINUTES: "10",
          SESSION_MAX_HOURS: "8",
          LOGIN_MAX_FAILURES: "3",
          LOGIN_LOCKOUT_MINUTES: "60",
        }).auth,
      ).toEqual({
        cookieSecure: true,
        sessionIdleMs: 600_000,
        sessionMaxMs: 8 * 3_600_000,
        lockoutThreshold: 3,
        lockoutMs: 3_600_000,
      });
    });

    it("leaves the cookie without Secure unless asked (plain HTTP for now)", () => {
      expect(loadConfig({}).auth.cookieSecure).toBe(false);
      expect(loadConfig({ SESSION_COOKIE_SECURE: "0" }).auth.cookieSecure).toBe(false);
      expect(loadConfig({ SESSION_COOKIE_SECURE: "TRUE" }).auth.cookieSecure).toBe(true);
      expect(loadConfig({ SESSION_COOKIE_SECURE: "1" }).auth.cookieSecure).toBe(true);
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
});
