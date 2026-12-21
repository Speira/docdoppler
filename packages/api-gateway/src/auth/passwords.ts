import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

// Password hashing with Node's built-in scrypt — no dependency. The stored
// string is self-describing, so the cost can be raised later without breaking
// existing accounts:
//
//   scrypt$<N>$<r>$<p>$<salt base64>$<derived key base64>

export const PASSWORD_MIN_LENGTH = 10;
// A ceiling only so that a multi-megabyte "password" cannot be used to burn
// CPU; far above anything a person types.
export const PASSWORD_MAX_LENGTH = 256;

export type ScryptParams = { N: number; r: number; p: number };

/** OWASP's current scrypt minimum (N = 2^17, r = 8, p = 1): about 128 MiB per hash. */
export const DEFAULT_SCRYPT_PARAMS: ScryptParams = { N: 2 ** 17, r: 8, p: 1 };

const SALT_BYTES = 16;
const KEY_BYTES = 32;
// Refuse to spend more than this on a stored hash's parameters, whatever the
// database row says.
const MAX_MEMORY_BYTES = 512 * 1024 * 1024;

export type PasswordProblem = "PASSWORD_TOO_SHORT" | "PASSWORD_TOO_LONG";

/** Length only, by design: no composition rules. */
export function checkPasswordRules(password: string): PasswordProblem | null {
  if (password.length < PASSWORD_MIN_LENGTH) return "PASSWORD_TOO_SHORT";
  if (password.length > PASSWORD_MAX_LENGTH) return "PASSWORD_TOO_LONG";
  return null;
}

function derive(password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> {
  const options: ScryptOptions = {
    N: params.N,
    r: params.r,
    p: params.p,
    // scrypt needs about 128 * N * r bytes; Node's default ceiling (32 MiB) is
    // below what the default parameters use.
    maxmem: 128 * params.N * params.r * 2,
  };
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFKC"), salt, KEY_BYTES, options, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(
  password: string,
  params: ScryptParams = DEFAULT_SCRYPT_PARAMS,
): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, params);
  return [
    "scrypt",
    params.N,
    params.r,
    params.p,
    salt.toString("base64"),
    key.toString("base64"),
  ].join("$");
}

type ParsedHash = { params: ScryptParams; salt: Buffer; key: Buffer };

function parseHash(stored: string): ParsedHash | null {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return null;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  if (![N, r, p].every((value) => Number.isInteger(value) && value > 0)) return null;
  if (128 * N * r > MAX_MEMORY_BYTES) return null;
  const salt = Buffer.from(parts[4], "base64");
  const key = Buffer.from(parts[5], "base64");
  if (salt.length === 0 || key.length !== KEY_BYTES) return null;
  return { params: { N, r, p }, salt, key };
}

/**
 * True when `password` matches `stored`. Never throws for a malformed stored
 * value or a wrong password — both are simply `false`. The comparison is
 * constant-time.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parseHash(stored);
  if (!parsed) return false;
  if (password.length > PASSWORD_MAX_LENGTH) return false;
  let candidate: Buffer;
  try {
    candidate = await derive(password, parsed.salt, parsed.params);
  } catch {
    return false;
  }
  return timingSafeEqual(candidate, parsed.key);
}
