import type Database from "better-sqlite3";
import { runAudited, type AuditAction, type AuditEntry } from "../audit/audit.js";
import { checkPasswordRules, hashPassword, PASSWORD_MIN_LENGTH } from "../auth/passwords.js";
import type { ScryptParams } from "../auth/passwords.js";
import {
  createUser,
  DISPLAY_NAME_MAX_LENGTH,
  getUserByUsername,
  isLocked,
  isRole,
  isValidUsername,
  listUsers,
  normalizeUsername,
  ROLES,
  setDisabled,
  setPasswordHash,
  clearFailedLogins,
  type UserRow,
} from "../db/users.js";
import { CliError } from "./shared.js";

// The account-management commands, separate from the terminal handling in
// users.ts so they can be tested. Passwords arrive through `askPassword`
// (a hidden prompt in real use) — never from the command line.

export type UsersCliDeps = {
  db: Database.Database;
  /** Asks for a new password twice and returns it; throws CliError on mismatch. */
  askPassword: () => Promise<string>;
  print: (line: string) => void;
  now?: () => number;
  scryptParams?: ScryptParams;
};

export const USERS_USAGE = `Usage: users <command>

  create <username> --role secretary|doctor [--name "Displayed name"]
  passwd <username>      set a new password (closes the account's sessions)
  disable <username>     refuse sign-in and close the account's sessions
  enable <username>      allow sign-in again (also clears a lockout)
  unlock <username>      clear a lockout after too many failed sign-ins
  list                   show the accounts

Passwords are typed at a hidden prompt, at least ${PASSWORD_MIN_LENGTH} characters.
User names: 2 to 32 of a-z 0-9 . _ - (case is ignored).`;

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new CliError(`${name} needs a value.`);
  }
  args.splice(index, 2);
  return value;
}

function requireUser(db: Database.Database, username: string | undefined): UserRow {
  if (!username) throw new CliError(USERS_USAGE);
  const user = getUserByUsername(db, username);
  if (!user) throw new CliError(`No account named "${normalizeUsername(username)}".`);
  return user;
}

async function newPasswordHash(deps: UsersCliDeps): Promise<string> {
  const password = await deps.askPassword();
  const problem = checkPasswordRules(password);
  if (problem === "PASSWORD_TOO_SHORT") {
    throw new CliError(`Password too short: at least ${PASSWORD_MIN_LENGTH} characters.`);
  }
  if (problem === "PASSWORD_TOO_LONG") throw new CliError("Password too long.");
  return hashPassword(password, deps.scryptParams);
}

// Account management happens outside any session, so the entry names the
// account that was changed and the role "cli" (whoever had a shell on the
// clinic machine) instead of a signed-in user.
function accountEntry(action: AuditAction, user: UserRow): AuditEntry {
  return {
    action,
    outcome: "success",
    actor: { userId: user.id, username: user.username, role: "cli" },
  };
}

function describe(user: UserRow, now: number): string {
  const state = user.disabled ? "disabled" : isLocked(user, now) ? "locked" : "active";
  return [
    user.username.padEnd(20),
    user.role.padEnd(10),
    state.padEnd(9),
    user.display_name,
  ].join(" ");
}

export async function runUsersCommand(args: string[], deps: UsersCliDeps): Promise<void> {
  const { db, print } = deps;
  const now = (deps.now ?? Date.now)();
  const rest = [...args];
  const command = rest.shift();

  switch (command) {
    case "create": {
      const role = option(rest, "--role");
      const name = option(rest, "--name") ?? "";
      const username = normalizeUsername(rest.shift() ?? "");
      if (rest.length > 0) throw new CliError(`Unexpected argument "${rest[0]}".\n\n${USERS_USAGE}`);
      if (!isValidUsername(username)) {
        throw new CliError("Invalid user name: 2 to 32 of a-z 0-9 . _ - , starting with a letter or digit.");
      }
      if (!isRole(role)) throw new CliError(`--role must be one of: ${ROLES.join(", ")}.`);
      if (name.length > DISPLAY_NAME_MAX_LENGTH) {
        throw new CliError(`--name is limited to ${DISPLAY_NAME_MAX_LENGTH} characters.`);
      }
      if (getUserByUsername(db, username)) {
        throw new CliError(`An account named "${username}" already exists.`);
      }
      const password_hash = await newPasswordHash(deps);
      const user = runAudited(
        db,
        () => createUser(db, { username, display_name: name.trim(), role, password_hash }),
        (created) => accountEntry("ACCOUNT_CREATE", created),
      );
      print(`Created ${user.role} account "${user.username}".`);
      return;
    }
    case "passwd": {
      const user = requireUser(db, rest.shift());
      const hash = await newPasswordHash(deps);
      runAudited(
        db,
        () => setPasswordHash(db, user.id, hash),
        () => accountEntry("ACCOUNT_PASSWORD_CHANGE", user),
      );
      print(`Password changed for "${user.username}"; its open sessions were closed.`);
      return;
    }
    case "disable": {
      const user = requireUser(db, rest.shift());
      runAudited(
        db,
        () => setDisabled(db, user.id, true),
        () => accountEntry("ACCOUNT_DISABLE", user),
      );
      print(`"${user.username}" is disabled; its open sessions were closed.`);
      return;
    }
    case "enable": {
      const user = requireUser(db, rest.shift());
      runAudited(
        db,
        () => setDisabled(db, user.id, false),
        () => accountEntry("ACCOUNT_ENABLE", user),
      );
      print(`"${user.username}" is enabled.`);
      return;
    }
    case "unlock": {
      const user = requireUser(db, rest.shift());
      runAudited(
        db,
        () => clearFailedLogins(db, user.id),
        () => accountEntry("ACCOUNT_UNLOCK", user),
      );
      print(`"${user.username}" is unlocked.`);
      return;
    }
    case "list": {
      const users = listUsers(db);
      if (users.length === 0) {
        print("No account yet. Create one with: users create <username> --role doctor");
        return;
      }
      print(`${"USERNAME".padEnd(20)} ${"ROLE".padEnd(10)} ${"STATE".padEnd(9)} NAME`);
      for (const user of users) print(describe(user, now));
      return;
    }
    default:
      throw new CliError(USERS_USAGE);
  }
}
