import { accessSync, constants, mkdirSync } from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { createApp } from "./app.js";
import { ConfigError, loadConfig, type ServerConfig } from "./config.js";
import { getDb } from "./db/index.js";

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

const server = createApp(db).listen(config.port, config.host);

server.on("listening", () => {
  const host = config.host.includes(":") ? `[${config.host}]` : config.host;
  console.log(`[api-gateway] Listening on http://${host}:${config.port}`);
  console.log(`[api-gateway] Database: ${config.dbPath}`);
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
