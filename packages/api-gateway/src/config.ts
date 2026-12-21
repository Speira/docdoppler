import { accessSync, constants, statSync } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Runtime configuration, read once at startup from environment variables.
// Every variable is optional; the defaults reproduce the historical dev setup
// (port 3000, database in packages/api-gateway/data/), except HOST, which now
// defaults to loopback so a fresh install is not reachable from the LAN by
// accident.

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 3000;
// Loopback-only plain-HTTP port for the DICOM bridge's worklist call, opened
// only when the main listener is HTTPS (see worklist-app.ts).
export const DEFAULT_WORKLIST_HTTP_PORT = 3080;
export const DB_FILE_NAME = "docdoppler.sqlite3";
export const DEFAULT_DATA_DIR = fileURLToPath(
  new URL("../data/", import.meta.url),
);

// Where `vite build` puts the frontend (TanStack Start SPA mode).
export const DEFAULT_STATIC_DIR = fileURLToPath(
  new URL("../../client-secretary/dist/client", import.meta.url),
);

/** Sessions and login protection (roadmap B1). Durations in milliseconds. */
export type AuthSettings = {
  /**
   * Adds `Secure` to the session cookie. True exactly when the app is served
   * over HTTPS: it follows TLS_CERT_FILE / TLS_KEY_FILE, and a
   * SESSION_COOKIE_SECURE that contradicts them stops startup (over plain
   * HTTP the browser never sends a Secure cookie back and nobody can sign in;
   * over HTTPS a cookie without Secure could leak on a plain-HTTP request).
   */
  cookieSecure: boolean;
  /** A session unused for this long is closed. */
  sessionIdleMs: number;
  /** A session is closed this long after sign-in, however active. */
  sessionMaxMs: number;
  /** Consecutive failed sign-ins before an account is locked. */
  lockoutThreshold: number;
  /** How long a locked account stays locked. */
  lockoutMs: number;
};

export const DEFAULT_AUTH_SETTINGS: AuthSettings = {
  cookieSecure: false,
  sessionIdleMs: 30 * 60_000,
  sessionMaxMs: 12 * 3_600_000,
  lockoutThreshold: 5,
  lockoutMs: 15 * 60_000,
};

/** Certificate and private key of the HTTPS listener, as absolute paths. */
export type TlsSettings = {
  certFile: string;
  keyFile: string;
};

export type ServerConfig = {
  host: string;
  port: number;
  /**
   * Set when TLS_CERT_FILE and TLS_KEY_FILE are given: HOST:PORT then speaks
   * HTTPS only. Null: plain HTTP, as in development.
   */
  tls: TlsSettings | null;
  /**
   * Port of the plain-HTTP listener on 127.0.0.1 that serves only
   * `GET /worklist` to the DICOM bridge. Opened only when `tls` is set.
   */
  worklistHttpPort: number;
  /** Absolute path of the SQLite file. */
  dbPath: string;
  /** Absolute path of the built frontend served alongside the API. */
  staticDir: string;
  auth: AuthSettings;
};

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

type Env = Record<string, string | undefined>;

// An empty variable (`PORT=`) counts as unset, like an absent one.
function read(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;

function parseHost(env: Env): string {
  const host = read(env, "HOST");
  if (host === undefined) return DEFAULT_HOST;
  if (isIP(host) !== 0 || HOSTNAME_PATTERN.test(host)) return host;
  throw new ConfigError(
    `HOST="${host}" is not a valid IP address or host name ` +
      `(examples: 127.0.0.1 for this machine only, 0.0.0.0 for the whole LAN).`,
  );
}

function parsePort(env: Env, name: string, fallback: number): number {
  const raw = read(env, name);
  if (raw === undefined) return fallback;
  const port = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(
      `${name}="${raw}" is not a valid TCP port (expected an integer from 1 to 65535).`,
    );
  }
  return port;
}

function describeFsError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOENT") return "the file does not exist";
  if (code === "EACCES") return "this account is not allowed to read it";
  return typeof code === "string" ? code : "it cannot be read";
}

// A regular file this process can read. Only the file's metadata is touched
// here; its content is parsed at startup (security/tls.ts).
function checkTlsFile(name: string, file: string, isPrivateKey: boolean): void {
  let mode: number;
  try {
    const stats = statSync(file);
    if (!stats.isFile()) {
      throw new ConfigError(`${name}="${file}" is not a regular file.`);
    }
    accessSync(file, constants.R_OK);
    mode = stats.mode;
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(`${name}="${file}" cannot be used: ${describeFsError(error)}.`);
  }
  if (isPrivateKey && (mode & 0o077) !== 0) {
    throw new ConfigError(
      `${name}="${file}" is readable or writable by other accounts ` +
        `(mode ${(mode & 0o777).toString(8).padStart(4, "0")}). A private key must belong to ` +
        `the account running the server and to nobody else: chmod 600 (or 400) "${file}".`,
    );
  }
}

// TLS_CERT_FILE + TLS_KEY_FILE: both (HTTPS) or neither (plain HTTP).
function parseTls(env: Env): TlsSettings | null {
  const certFile = read(env, "TLS_CERT_FILE");
  const keyFile = read(env, "TLS_KEY_FILE");
  if (certFile === undefined && keyFile === undefined) return null;
  if (certFile === undefined || keyFile === undefined) {
    const [present, missing] =
      certFile === undefined
        ? ["TLS_KEY_FILE", "TLS_CERT_FILE"]
        : ["TLS_CERT_FILE", "TLS_KEY_FILE"];
    throw new ConfigError(
      `${present} is set but ${missing} is not: HTTPS needs both ` +
        `(unset both to serve plain HTTP).`,
    );
  }
  const tls = { certFile: path.resolve(certFile), keyFile: path.resolve(keyFile) };
  if (tls.certFile === tls.keyFile) {
    throw new ConfigError(
      `TLS_CERT_FILE and TLS_KEY_FILE name the same file "${tls.certFile}": keep the ` +
        `certificate (public) and the private key in two files.`,
    );
  }
  checkTlsFile("TLS_CERT_FILE", tls.certFile, false);
  checkTlsFile("TLS_KEY_FILE", tls.keyFile, true);
  return tls;
}

// DB_PATH (a file) wins over DATA_DIR (a directory holding docdoppler.sqlite3).
// Relative values resolve against the directory the process was started from.
function parseDbPath(env: Env): string {
  const dbPath = read(env, "DB_PATH");
  if (dbPath !== undefined) {
    if (dbPath === ":memory:" || dbPath.startsWith("file:")) {
      throw new ConfigError(
        `DB_PATH="${dbPath}" is not supported: it must be a file path on disk.`,
      );
    }
    if (/[\\/]$/.test(dbPath)) {
      throw new ConfigError(
        `DB_PATH="${dbPath}" looks like a directory: it must name the SQLite file ` +
          `(use DATA_DIR to give a directory instead).`,
      );
    }
    return path.resolve(dbPath);
  }
  const dataDir = read(env, "DATA_DIR");
  return path.join(
    dataDir === undefined ? DEFAULT_DATA_DIR : path.resolve(dataDir),
    DB_FILE_NAME,
  );
}

// Directory of the built frontend. Only its shape is checked here; whether it
// exists is checked at startup (a missing build is a warning, not an error).
function parseStaticDir(env: Env): string {
  const staticDir = read(env, "STATIC_DIR");
  if (staticDir === undefined) return DEFAULT_STATIC_DIR;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(staticDir)) {
    throw new ConfigError(
      `STATIC_DIR="${staticDir}" is not supported: it must be a directory path on disk, not a URL.`,
    );
  }
  if (/\.html?$/i.test(staticDir)) {
    throw new ConfigError(
      `STATIC_DIR="${staticDir}" looks like a file: it must name the directory ` +
        `holding the built frontend (the one containing _shell.html).`,
    );
  }
  return path.resolve(staticDir);
}

function parseBoolean(env: Env, name: string, fallback: boolean): boolean {
  const raw = read(env, name)?.toLowerCase();
  if (raw === undefined) return fallback;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  throw new ConfigError(`${name}="${raw}" is not valid (expected true or false).`);
}

function parseIntegerInRange(
  env: Env,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = read(env, name);
  if (raw === undefined) return fallback;
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(
      `${name}="${raw}" is not valid (expected an integer from ${min} to ${max}).`,
    );
  }
  return value;
}

// The Secure flag follows TLS. An explicit SESSION_COOKIE_SECURE is accepted
// only when it says the same thing: a contradiction is refused rather than
// silently corrected, so the env file never states something the server does
// not do.
function parseCookieSecure(env: Env, tlsEnabled: boolean): boolean {
  const cookieSecure = parseBoolean(env, "SESSION_COOKIE_SECURE", tlsEnabled);
  if (tlsEnabled && !cookieSecure) {
    throw new ConfigError(
      "SESSION_COOKIE_SECURE=false while TLS_CERT_FILE / TLS_KEY_FILE are set: over HTTPS " +
        "the session cookie must be Secure. Set SESSION_COOKIE_SECURE=true (or remove the line).",
    );
  }
  if (!tlsEnabled && cookieSecure) {
    throw new ConfigError(
      "SESSION_COOKIE_SECURE=true while the app is served over plain HTTP (TLS_CERT_FILE / " +
        "TLS_KEY_FILE are not set): browsers never send a Secure cookie back over http://, so " +
        "nobody could sign in. Set SESSION_COOKIE_SECURE=false (or remove the line), or " +
        "configure TLS.",
    );
  }
  return cookieSecure;
}

function parseAuth(env: Env, tlsEnabled: boolean): AuthSettings {
  const defaults = DEFAULT_AUTH_SETTINGS;
  const idleMinutes = parseIntegerInRange(
    env,
    "SESSION_IDLE_MINUTES",
    defaults.sessionIdleMs / 60_000,
    1,
    24 * 60,
  );
  const maxHours = parseIntegerInRange(
    env,
    "SESSION_MAX_HOURS",
    defaults.sessionMaxMs / 3_600_000,
    1,
    7 * 24,
  );
  if (idleMinutes > maxHours * 60) {
    throw new ConfigError(
      `SESSION_IDLE_MINUTES=${idleMinutes} is longer than SESSION_MAX_HOURS=${maxHours}.`,
    );
  }
  return {
    cookieSecure: parseCookieSecure(env, tlsEnabled),
    sessionIdleMs: idleMinutes * 60_000,
    sessionMaxMs: maxHours * 3_600_000,
    lockoutThreshold: parseIntegerInRange(
      env,
      "LOGIN_MAX_FAILURES",
      defaults.lockoutThreshold,
      1,
      100,
    ),
    lockoutMs:
      parseIntegerInRange(
        env,
        "LOGIN_LOCKOUT_MINUTES",
        defaults.lockoutMs / 60_000,
        1,
        24 * 60,
      ) * 60_000,
  };
}

export function loadConfig(env: Env = process.env): ServerConfig {
  const port = parsePort(env, "PORT", DEFAULT_PORT);
  const tls = parseTls(env);
  // Validated even when unused, so a typo shows up before TLS is switched on.
  const worklistHttpPort = parsePort(env, "WORKLIST_HTTP_PORT", DEFAULT_WORKLIST_HTTP_PORT);
  if (tls !== null && worklistHttpPort === port) {
    throw new ConfigError(
      `WORKLIST_HTTP_PORT=${worklistHttpPort} is the same as PORT: the HTTPS listener and ` +
        `the loopback worklist listener need two different ports.`,
    );
  }
  return {
    host: parseHost(env),
    port,
    tls,
    worklistHttpPort,
    dbPath: parseDbPath(env),
    staticDir: parseStaticDir(env),
    auth: parseAuth(env, tls !== null),
  };
}
