import { beforeEach, describe, expect, it } from "vitest";
import { ReplayError, replayDeadLetters } from "../dist/index.js";
import { createMemoryStore } from "./memory-store.mjs";

const older = '{"id":1,"attempts":8,"last_error":"boom"}';
const newer = '{"id":2,"attempts":8,"last_error":"bang"}';
const opts = { queue: "q", deadLetterKey: "dead" };

describe("replayDeadLetters", () => {
  let store;
  beforeEach(() => {
    store = createMemoryStore();
  });

  it("R1: limit 1 replays the oldest with attempts 0 and last_error kept; the rest is unchanged", async () => {
    await store.deadLetterPush("dead", older);
    await store.deadLetterPush("dead", newer);
    const result = await replayDeadLetters(store, { ...opts, limit: 1 });
    const expected = '{"id":1,"attempts":0,"last_error":"boom"}';
    expect(result).toEqual({ replayed: 1, items: [expected] });
    expect(store.list("q")).toEqual([expected]);
    expect(store.list("dead")).toEqual([newer]);
  });

  it("R2: dryRun returns the oldest and leaves both lists unchanged", async () => {
    await store.deadLetterPush("dead", older);
    await store.deadLetterPush("dead", newer);
    const result = await replayDeadLetters(store, { ...opts, dryRun: true });
    expect(result).toEqual({ replayed: 1, items: ['{"id":1,"attempts":0,"last_error":"boom"}'] });
    expect(store.list("dead")).toEqual([newer, older]);
    expect(store.list("q")).toEqual([]);
  });

  it("R3: an empty dead-letter list replays 0 without error, live and dry", async () => {
    expect(await replayDeadLetters(store, opts)).toEqual({ replayed: 0, items: [] });
    expect(await replayDeadLetters(store, { ...opts, dryRun: true })).toEqual({ replayed: 0, items: [] });
  });

  it("R4: a malformed oldest entry rejects, stays at the tail, and the queue is unchanged", async () => {
    await store.deadLetterPush("dead", "max-attempts:not-json");
    await store.deadLetterPush("dead", newer);
    await expect(replayDeadLetters(store, opts)).rejects.toThrow(/not a JSON object/);
    await expect(replayDeadLetters(store, { ...opts, dryRun: true })).rejects.toThrow(/not a JSON object/);
    expect(store.list("dead")).toEqual([newer, "max-attempts:not-json"]);
    expect(store.list("q")).toEqual([]);
  });

  it("R4: a malformed entry after good ones rejects carrying the items already replayed", async () => {
    await store.deadLetterPush("dead", older);
    await store.deadLetterPush("dead", "bad");
    await store.deadLetterPush("dead", newer);
    const error = await replayDeadLetters(store, { ...opts, limit: 3 }).catch((e) => e);
    expect(error).toBeInstanceOf(ReplayError);
    expect(error.replayed).toEqual(['{"id":1,"attempts":0,"last_error":"boom"}']);
    expect(store.list("dead")).toEqual([newer, "bad"]);
  });

  it("R5: limit 3 with two entries replays 2", async () => {
    await store.deadLetterPush("dead", older);
    await store.deadLetterPush("dead", newer);
    const result = await replayDeadLetters(store, { ...opts, limit: 3 });
    expect(result.replayed).toBe(2);
    expect(store.list("dead")).toEqual([]);
  });

  it.each([0, -1, 1.5, Number.NaN])("rejects limit %s", async (limit) => {
    await expect(replayDeadLetters(store, { ...opts, limit })).rejects.toThrow(/limit/);
  });
});
