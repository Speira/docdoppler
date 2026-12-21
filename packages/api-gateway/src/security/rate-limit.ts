// Small in-memory limiters for the sign-in endpoint. Memory only on purpose:
// two users on one LAN, and a restart forgetting the counters is harmless
// (account lockout itself is stored in the database).

export type LimitResult = { allowed: true } | { allowed: false; retryAfterMs: number };

/** At most `max` hits per key in any `windowMs`. */
export class WindowLimiter {
  readonly #max: number;
  readonly #windowMs: number;
  readonly #maxKeys: number;
  readonly #hits = new Map<string, number[]>();

  constructor(max: number, windowMs: number, maxKeys = 2000) {
    this.#max = max;
    this.#windowMs = windowMs;
    this.#maxKeys = maxKeys;
  }

  hit(key: string, now: number): LimitResult {
    const recent = (this.#hits.get(key) ?? []).filter((at) => at > now - this.#windowMs);
    if (recent.length >= this.#max) {
      this.#hits.set(key, recent);
      return { allowed: false, retryAfterMs: recent[0] + this.#windowMs - now };
    }
    recent.push(now);
    this.#hits.delete(key);
    this.#hits.set(key, recent);
    this.#prune(now);
    return { allowed: true };
  }

  #prune(now: number): void {
    if (this.#hits.size <= this.#maxKeys) return;
    for (const [key, hits] of this.#hits) {
      if (hits.every((at) => at <= now - this.#windowMs)) this.#hits.delete(key);
    }
    // Still too many live keys: drop the oldest-inserted ones.
    for (const key of this.#hits.keys()) {
      if (this.#hits.size <= this.#maxKeys) break;
      this.#hits.delete(key);
    }
  }
}

/**
 * Lockout for user names that match no account, mirroring the database
 * lockout of real accounts — so that "locked" never tells a caller whether a
 * user name exists.
 */
export class FailureTracker {
  readonly #threshold: number;
  readonly #lockoutMs: number;
  readonly #maxKeys: number;
  readonly #entries = new Map<string, { failures: number; lockedUntil: number }>();

  constructor(threshold: number, lockoutMs: number, maxKeys = 500) {
    this.#threshold = threshold;
    this.#lockoutMs = lockoutMs;
    this.#maxKeys = maxKeys;
  }

  /** Milliseconds of lock left for this key, 0 when not locked. */
  lockedFor(key: string, now: number): number {
    const entry = this.#entries.get(key);
    return entry && entry.lockedUntil > now ? entry.lockedUntil - now : 0;
  }

  fail(key: string, now: number): void {
    const entry = this.#entries.get(key) ?? { failures: 0, lockedUntil: 0 };
    entry.failures += 1;
    if (entry.failures >= this.#threshold) {
      entry.failures = 0;
      entry.lockedUntil = now + this.#lockoutMs;
    }
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    for (const oldest of this.#entries.keys()) {
      if (this.#entries.size <= this.#maxKeys) break;
      this.#entries.delete(oldest);
    }
  }
}
