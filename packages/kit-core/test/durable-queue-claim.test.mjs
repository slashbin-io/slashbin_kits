import { beforeEach, describe, expect, it } from "vitest";
import { DurableQueueClaim } from "../dist/index.js";
import { createMemoryStore } from "./memory-store.mjs";

const item = (o) => JSON.stringify(o);

describe("DurableQueueClaim", () => {
  let store, dead, options, claim;
  beforeEach(() => {
    store = createMemoryStore();
    dead = [];
    options = {
      queue: "q", processing: "q:processing", maxAttempts: 2, blockSeconds: 1,
      deadLetter: async (i, reason) => { dead.push({ item: i, reason }); },
    };
    claim = new DurableQueueClaim(store, options);
  });

  it("claim then ack empties both lists; ack is true once, false on repeat", async () => {
    await store.push("q", item({ id: 1 }));
    const got = await claim.claimNext();
    expect(got).toBe(item({ id: 1 }));
    expect(store.list("q:processing")).toEqual([got]);
    expect(await claim.ack(got)).toBe(true);
    expect(await claim.ack(got)).toBe(false);
    expect(store.list("q")).toEqual([]);
    expect(store.list("q:processing")).toEqual([]);
  });

  it("fail below maxAttempts retries with attempts + 1 and keeps caller fields", async () => {
    await store.push("q", item({ id: 2, extra: "x" }));
    const got = await claim.claimNext();
    expect(await claim.fail(got, "boom")).toBe("retry");
    expect(store.list("q").map((i) => JSON.parse(i))).toEqual([{ id: 2, extra: "x", attempts: 1 }]);
    expect(store.list("q:processing")).toEqual([]);
  });

  it("fail at maxAttempts dead-letters the attempts + 1 item as max-attempts", async () => {
    await store.push("q", item({ id: 3, attempts: 1 }));
    const got = await claim.claimNext();
    expect(await claim.fail(got, "boom")).toBe("deadletter");
    expect(dead).toEqual([{ item: item({ id: 3, attempts: 2 }), reason: "max-attempts" }]);
    expect(store.list("q")).toEqual([]);
    expect(store.list("q:processing")).toEqual([]);
  });

  it("counts a missing or invalid attempts field as 0", async () => {
    for (const attempts of [undefined, -1, 1.5, "3", null]) {
      await store.push("q", item({ id: 9, attempts }));
      const got = await claim.claimNext();
      await claim.fail(got, "boom");
      expect(JSON.parse(store.list("q").pop()).attempts).toBe(1);
    }
  });

  it("sends a non-object item to the sink as malformed and claims the next", async () => {
    await store.push("q", "not-json");
    await store.push("q", item([1]));
    await store.push("q", item({ id: 4 }));
    const got = await claim.claimNext();
    expect(got).toBe(item({ id: 4 }));
    expect(dead.map((d) => d.reason)).toEqual(["malformed", "malformed"]);
    expect(store.list("q:processing")).toEqual([got]);
  });

  it("claim without ack, then reconcile, returns 1 and the item is claimable again", async () => {
    await store.push("q", item({ id: 5 }));
    await claim.claimNext();
    expect(await claim.reconcile()).toBe(1);
    expect(await claim.claimNext()).toBe(item({ id: 5 }));
  });

  it("a throwing sink rejects fail() and leaves the item in processing", async () => {
    const bad = new DurableQueueClaim(store, { ...options, deadLetter: async () => { throw new Error("sink down"); } });
    await store.push("q", item({ id: 6, attempts: 1 }));
    const got = await bad.claimNext();
    await expect(bad.fail(got, "boom")).rejects.toThrow("sink down");
    expect(store.list("q:processing")).toEqual([got]);
  });

  it("a throwing sink rejects claimNext() on a malformed item and leaves it in processing", async () => {
    const bad = new DurableQueueClaim(store, { ...options, deadLetter: async () => { throw new Error("sink down"); } });
    await store.push("q", "not-json");
    await expect(bad.claimNext()).rejects.toThrow("sink down");
    expect(store.list("q:processing")).toEqual(["not-json"]);
  });

  it("returns null on an empty queue", async () => {
    expect(await claim.claimNext()).toBeNull();
  });

  it("rejects invalid options", () => {
    expect(() => new DurableQueueClaim(store, { ...options, processing: "other" })).toThrow(/processing/);
    for (const maxAttempts of [0, 1.5, undefined]) {
      expect(() => new DurableQueueClaim(store, { ...options, maxAttempts })).toThrow(/maxAttempts/);
    }
    expect(() => new DurableQueueClaim(store, { ...options, blockSeconds: 0 })).toThrow(/blockSeconds/);
    expect(new DurableQueueClaim(store, { ...options, blockSeconds: undefined })).toBeDefined();
  });
});
