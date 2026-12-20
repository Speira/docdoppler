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
export const DB_FILE_NAME = "docdoppler.sqlite3";
export const DEFAULT_DATA_DIR = fileURLToPath(
  new URL("../data/", import.meta.url),
);

// Where `vite build` puts the frontend (TanStack Start SPA mode).
export const DEFAULT_STATIC_DIR = fileURLToPath(
  new URL("../../client-secretary/dist/client", import.meta.url),
);

export type ServerConfig = {
  host: string;
  port: number;
  /** Absolute path of the SQLite file. */
  dbPath: string;
  /** Absolute path of the built frontend served alongside the API. */
  staticDir: string;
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

function parsePort(env: Env): number {
  const raw = read(env, "PORT");
  if (raw === undefined) return DEFAULT_PORT;
  const port = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(
      `PORT="${raw}" is not a valid TCP port (expected an integer from 1 to 65535).`,
    );
  }
  return port;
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

export function loadConfig(env: Env = process.env): ServerConfig {
  return {
    host: parseHost(env),
    port: parsePort(env),
    dbPath: parseDbPath(env),
    staticDir: parseStaticDir(env),
  };
}
