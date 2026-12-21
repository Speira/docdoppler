import { describe, expect, it } from "vitest";
import { LoginQueue, LoginQueueFullError } from "./login-queue.js";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("LoginQueue", () => {
  it("runs the tasks of one key strictly one after the other, in order", async () => {
    const queue = new LoginQueue();
    const events: string[] = [];
    const gates = [deferred(), deferred(), deferred()];
    const runs = gates.map((gate, index) =>
      queue.run("accueil", async () => {
        events.push(`start ${index}`);
        await gate.promise;
        events.push(`end ${index}`);
        return index;
      }),
    );
    await tick();
    expect(events).toEqual(["start 0"]);
    // Releasing a later task first changes nothing: it has not started.
    gates[2].resolve();
    await tick();
    expect(events).toEqual(["start 0"]);
    gates[0].resolve();
    gates[1].resolve();
    expect(await Promise.all(runs)).toEqual([0, 1, 2]);
    expect(events).toEqual(["start 0", "end 0", "start 1", "end 1", "start 2", "end 2"]);
  });

  it("does not make different keys wait for each other", async () => {
    const queue = new LoginQueue();
    const gate = deferred();
    const slow = queue.run("accueil", () => gate.promise);
    await expect(queue.run("dr.martin", async () => "done")).resolves.toBe("done");
    gate.resolve();
    await slow;
  });

  it("keeps going after a task that throws, and reports the error to its caller only", async () => {
    const queue = new LoginQueue();
    const failed = queue.run("accueil", async () => {
      throw new Error("boom");
    });
    const next = queue.run("accueil", async () => "next");
    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("next");
    expect(queue.size).toBe(0);
  });

  it("retains nothing once idle, however many keys were used", async () => {
    const queue = new LoginQueue();
    for (let index = 0; index < 500; index++) {
      await queue.run(`name-${index}`, async () => undefined);
    }
    await Promise.all(
      Array.from({ length: 50 }, (_, index) => queue.run(`k-${index % 5}`, tick)),
    );
    expect(queue.size).toBe(0);
    expect(queue.pending).toBe(0);
  });

  it("refuses new work beyond its cap instead of growing, and recovers", async () => {
    const queue = new LoginQueue(3);
    const gate = deferred();
    const held = ["a", "b", "b"].map((key) => queue.run(key, () => gate.promise));
    await expect(queue.run("c", async () => "never")).rejects.toBeInstanceOf(LoginQueueFullError);
    expect(queue.size).toBe(2);
    gate.resolve();
    await Promise.all(held);
    await expect(queue.run("c", async () => "ok")).resolves.toBe("ok");
    expect(queue.size).toBe(0);
  });
});
