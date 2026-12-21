import { describe, expect, it } from "vitest";
import {
  checkPasswordRules,
  DEFAULT_SCRYPT_PARAMS,
  hashPassword,
  PASSWORD_MIN_LENGTH,
  verifyPassword,
} from "./passwords.js";

const CHEAP = { N: 1024, r: 8, p: 1 };

describe("password hashing", () => {
  it("verifies the right password and refuses a wrong one", async () => {
    const stored = await hashPassword("correct horse battery", CHEAP);
    expect(await verifyPassword("correct horse battery", stored)).toBe(true);
    expect(await verifyPassword("correct horse batterz", stored)).toBe(false);
    expect(await verifyPassword("", stored)).toBe(false);
  });

  it("stores the parameters and a per-hash random salt, never the password", async () => {
    const first = await hashPassword("same password here", CHEAP);
    const second = await hashPassword("same password here", CHEAP);
    expect(first).toMatch(/^scrypt\$1024\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(first).not.toBe(second);
    expect(first).not.toContain("same password here");
  });

  it("uses the stored parameters, so the default cost can change later", async () => {
    const stored = await hashPassword("still valid later", { N: 2048, r: 8, p: 1 });
    expect(await verifyPassword("still valid later", stored)).toBe(true);
  });

  it("hashes at the OWASP scrypt minimum by default", async () => {
    expect(DEFAULT_SCRYPT_PARAMS).toEqual({ N: 131072, r: 8, p: 1 });
    const stored = await hashPassword("default cost password");
    expect(stored.startsWith("scrypt$131072$8$1$")).toBe(true);
    expect(await verifyPassword("default cost password", stored)).toBe(true);
  });

  it.each(["", "!", "plain-text", "scrypt$x$8$1$AAAA$AAAA", "scrypt$1024$8$1$$", "scrypt$1073741824$8$1$AAAA$AAAA"])(
    "treats the malformed stored value %j as a mismatch, without throwing",
    async (stored) => {
      expect(await verifyPassword("whatever-password", stored)).toBe(false);
    },
  );

  it("requires a minimum length and nothing else", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(10);
    expect(checkPasswordRules("123456789")).toBe("PASSWORD_TOO_SHORT");
    expect(checkPasswordRules("aaaaaaaaaa")).toBeNull();
    expect(checkPasswordRules("x".repeat(257))).toBe("PASSWORD_TOO_LONG");
  });
});
