import { accessSync, constants, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { createApp, FRONTEND_BUILD_COMMAND, SPA_SHELL_FILE } from "./app.js";
import { ConfigError, loadConfig, type ServerConfig } from "./config.js";
import { getDb } from "./db/index.js";
import { deleteExpiredSessions } from "./db/sessions.js";
import { countUsers } from "./db/users.js";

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

const server = createApp(db, { staticDir: config.staticDir, auth: config.auth }).listen(
  config.port,
  config.host,
);

server.on("listening", () => {
  const host = config.host.includes(":") ? `[${config.host}]` : config.host;
  console.log(`[api-gateway] Listening on http://${host}:${config.port}`);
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
});

server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    fail(
      `Port ${config.port} is already in use on ${config.host} ` +
        `(is the app already running? otherwise set PORT).`,
    );
  }
  if (error.code === "EADDRNOTAVAIL" || error.code === "ENOTFOUND") {
    fail(`HOST="${config.host}" is not an address of this machine.`);
  }
  if (error.code === "EACCES") {
    fail(`Not allowed to listen on ${config.host}:${config.port} (ports below 1024 need privileges).`);
  }
  fail(`Server error: ${describeError(error)}`);
});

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
  server.close(() => {
    db.close();
    process.exit(0);
  });
  server.closeIdleConnections();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
