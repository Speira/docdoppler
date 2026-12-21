// One sign-in attempt at a time per user name.
//
// Verifying a password is asynchronous (scrypt runs off the event loop), so
// without this the "is the account locked?" check and the "count one failure"
// update of two parallel attempts interleave: N simultaneous guesses would all
// see an unlocked account and all be evaluated, whatever LOGIN_MAX_FAILURES
// says. Running the attempts of one user name strictly one after the other
// makes check + verify + update atomic with respect to each other.
//
// Chosen over "reserve the attempt by incrementing the counter first" because
// that alternative needs a second, separate mechanism for user names that
// match no account (they have no row to increment) — and the two would then
// have to behave and be timed identically for a lockout to reveal nothing.
// One queue keyed by what was typed treats known and unknown names alike.
//
// In-process only, which is all this application is: one Node process, one
// SQLite file. (The `users` CLI is a second process; the sign-in handler
// re-reads the account inside its final transaction for that case.)

/** Thrown by `run` when too many attempts are already queued or running. */
export class LoginQueueFullError extends Error {
  constructor() {
    super("too many sign-in attempts in progress");
    this.name = "LoginQueueFullError";
  }
}

/** Attempts queued or running, all user names together, before `run` refuses. */
export const LOGIN_QUEUE_MAX_PENDING = 64;

export class LoginQueue {
  readonly #maxPending: number;
  /** Per key: a promise that settles when the last queued attempt has finished. */
  readonly #tails = new Map<string, Promise<void>>();
  #pending = 0;

  constructor(maxPending: number = LOGIN_QUEUE_MAX_PENDING) {
    this.#maxPending = maxPending;
  }

  /** Keys with an attempt queued or running — 0 when idle (nothing is retained). */
  get size(): number {
    return this.#tails.size;
  }

  /** Attempts queued or running. */
  get pending(): number {
    return this.#pending;
  }

  /**
   * Runs `task` once every earlier task of the same key has finished, whether
   * it succeeded or threw. The map holds an entry only while a key has work
   * queued or running, and the total is capped, so neither many user names nor
   * many attempts can make it grow without bound.
   */
  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    if (this.#pending >= this.#maxPending) throw new LoginQueueFullError();
    this.#pending += 1;

    const previous = this.#tails.get(key);
    let release!: () => void;
    const tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#tails.set(key, tail);

    try {
      // A tail only ever resolves, so a failed task does not block the next.
      if (previous) await previous;
      return await task();
    } finally {
      this.#pending -= 1;
      // Still the last in line: nobody is waiting, forget the key.
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
      release();
    }
  }
}
