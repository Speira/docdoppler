import { accessSync, constants, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { FRONTEND_BUILD_COMMAND, SPA_SHELL_FILE } from "./app.js";
import { ConfigError, loadConfig, type ServerConfig } from "./config.js";
import { getDb } from "./db/index.js";
import { deleteExpiredSessions } from "./db/sessions.js";
import { countUsers } from "./db/users.js";
import { createListeners, type Listener } from "./listeners.js";
import { isLoopbackAddress } from "./security/local-address.js";
import { loadTlsMaterial, tlsWarnings, type TlsMaterial } from "./security/tls.js";

function fail(message: string): never {
  console.error(`[api-gateway] ${message}`);
  process.exit(1);
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readConfig(): ServerConfig {
  try {
    return loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) fail(`Invalid configuration: ${error.message}`);
    throw error;
  }
}

const config = readConfig();
const dataDir = path.dirname(config.dbPath);

try {
  mkdirSync(dataDir, { recursive: true });
  accessSync(dataDir, constants.R_OK | constants.W_OK);
} catch (error) {
  fail(
    `Data directory "${dataDir}" cannot be created or written to ` +
      `(check DATA_DIR / DB_PATH): ${describeError(error)}`,
  );
}

let db: Database.Database;
try {
  db = getDb(config.dbPath);
} catch (error) {
  fail(`Cannot open the database "${config.dbPath}": ${describeError(error)}`);
}

// A missing frontend build does not stop the API: the page fallback explains
// how to build it. A STATIC_DIR that points at a file is a configuration error.
if (existsSync(config.staticDir) && !statSync(config.staticDir).isDirectory()) {
  fail(`STATIC_DIR "${config.staticDir}" is not a directory.`);
}
const frontendBuilt = existsSync(path.join(config.staticDir, SPA_SHELL_FILE));

// HTTPS when TLS_CERT_FILE / TLS_KEY_FILE are set (their presence, readability
// and the key's permissions were checked by loadConfig; their content is
// checked here).
let tls: TlsMaterial | undefined;
if (config.tls !== null) {
  try {
    tls = loadTlsMaterial(config.tls);
  } catch (error) {
    if (error instanceof ConfigError) fail(`Invalid configuration: ${error.message}`);
    fail(`Cannot read the TLS certificate or key: ${describeError(error)}`);
  }
}

const listeners = createListeners(
  db,
  config,
  { staticDir: config.staticDir, auth: config.auth },
  tls,
);

function urlOf(listener: Listener): string {
  const host = listener.host.includes(":") ? `[${listener.host}]` : listener.host;
  return `${listener.scheme}://${host}:${listener.port}`;
}

function logStartup(): void {
  const [main, worklist] = listeners;
  console.log(`[api-gateway] Listening on ${urlOf(main)}`);
  if (tls) {
    console.log(
      `[api-gateway] TLS certificate: SHA-256 ${tls.fingerprint256}, ` +
        `valid until ${tls.notAfter.toISOString()}, names: ${tls.subjectAltName || "(none)"}`,
    );
    for (const warning of tlsWarnings(tls, config.host, Date.now())) {
      console.warn(`[api-gateway] WARNING: ${warning}`);
    }
  } else if (!isLoopbackAddress(config.host) && config.host !== "localhost") {
    console.warn(
      "[api-gateway] WARNING: plain HTTP on a network address — passwords and patient " +
        "data cross the LAN unencrypted. Set TLS_CERT_FILE / TLS_KEY_FILE " +
        "(deploy/tls/README.md).",
    );
  }
  if (worklist) {
    console.log(
      `[api-gateway] Worklist for the DICOM bridge: ${urlOf(worklist)}/worklist ` +
        `(plain HTTP, this machine only — set BRIDGE_WORKLIST_URL to it)`,
    );
  }
  console.log(`[api-gateway] Database: ${config.dbPath}`);
  console.log(
    `[api-gateway] Sessions: idle ${config.auth.sessionIdleMs / 60_000} min, ` +
      `max ${config.auth.sessionMaxMs / 3_600_000} h, cookie Secure=${config.auth.cookieSecure}`,
  );
  if (countUsers(db) === 0) {
    console.warn(
      "[api-gateway] No account exists yet — nobody can sign in. Create one with " +
        "`pnpm --filter @speira-docdoppler/api-gateway run users create <name> --role doctor` " +
        "(same DATA_DIR / DB_PATH as this server).",
    );
  }
  if (frontendBuilt) {
    console.log(`[api-gateway] Frontend: ${config.staticDir}`);
  } else {
    console.warn(
      `[api-gateway] Frontend build not found in ${config.staticDir} — only the API ` +
        `(/api) is usable. Run \`${FRONTEND_BUILD_COMMAND}\` from the repository root.`,
    );
  }
}

function onListenError(listener: Listener, error: NodeJS.ErrnoException): never {
  const portVariable = listener.role === "main" ? "PORT" : "WORKLIST_HTTP_PORT";
  if (error.code === "EADDRINUSE") {
    fail(
      `Port ${listener.port} is already in use on ${listener.host} ` +
        `(is the app already running? otherwise set ${portVariable}).`,
    );
  }
  if (error.code === "EADDRNOTAVAIL" || error.code === "ENOTFOUND") {
    fail(
      listener.role === "main"
        ? `HOST="${listener.host}" is not an address of this machine.`
        : `Cannot listen on ${listener.host} for the worklist (no loopback interface?).`,
    );
  }
  if (error.code === "EACCES") {
    fail(
      `Not allowed to listen on ${listener.host}:${listener.port} ` +
        `(ports below 1024 need privileges).`,
    );
  }
  fail(`Server error: ${describeError(error)}`);
}

// All listeners or none: the startup lines are printed once every socket is
// bound, and a failure on any of them stops the process.
let bound = 0;
for (const listener of listeners) {
  listener.server.on("error", (error: NodeJS.ErrnoException) => onListenError(listener, error));
  listener.server.on("listening", () => {
    bound += 1;
    if (bound === listeners.length) logStartup();
  });
  listener.server.listen(listener.port, listener.host);
}

// Sessions past their idle or absolute limit are refused when presented; this
// only removes the rows nobody presents again.
const sessionCleanup = setInterval(() => {
  try {
    deleteExpiredSessions(db, Date.now(), config.auth);
  } catch (error) {
    console.error(`[api-gateway] Session cleanup failed: ${describeError(error)}`);
  }
}, 15 * 60_000);
sessionCleanup.unref();
deleteExpiredSessions(db, Date.now(), config.auth);

// Stop cleanly on Ctrl+C / service stop: finish in-flight requests, then close
// the SQLite file.
function shutdown(): void {
  let open = listeners.length;
  for (const { server } of listeners) {
    server.close(() => {
      open -= 1;
      if (open > 0) return;
      db.close();
      process.exit(0);
    });
    server.closeIdleConnections();
  }
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
