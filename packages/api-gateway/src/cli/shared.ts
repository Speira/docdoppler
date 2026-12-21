import { existsSync } from "node:fs";
import type Database from "better-sqlite3";
import { ConfigError, loadConfig } from "../config.js";
import { createConnection } from "../db/index.js";

export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliError";
  }
}

/** `pnpm run x -- a b` may hand the script a literal `--` first. */
export function cliArguments(argv: readonly string[] = process.argv): string[] {
  const args = argv.slice(2);
  return args[0] === "--" ? args.slice(1) : args;
}

/**
 * Opens the same database file as the server would with this environment
 * (DATA_DIR / DB_PATH, see config.ts) and says which one on stderr, so a
 * command run with the wrong environment is noticed. The file must already
 * exist: a typo in DATA_DIR must not silently create an empty database.
 */
export function openConfiguredDb(): Database.Database {
  let dbPath: string;
  try {
    dbPath = loadConfig().dbPath;
  } catch (error) {
    if (error instanceof ConfigError) throw new CliError(`Invalid configuration: ${error.message}`);
    throw error;
  }
  if (!existsSync(dbPath)) {
    throw new CliError(
      `No database at ${dbPath}.\n` +
        "Start the server once to create it, or set DATA_DIR / DB_PATH to the values the server uses.",
    );
  }
  console.error(`Database: ${dbPath}`);
  return createConnection(dbPath);
}

/** Runs a CLI entry point: a CliError is one clean line and exit code 1. */
export async function runCli(main: () => Promise<void> | void): Promise<void> {
  try {
    await main();
  } catch (error) {
    if (error instanceof CliError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}
