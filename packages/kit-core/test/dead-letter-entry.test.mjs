import { describe, expect, it } from "vitest";
import { DurableQueueClaim, deadLetterEntry, replayDeadLetters, ReplayError } from "../dist/index.js";
import { createMemoryStore } from "./memory-store.mjs";
import { NUMBERS } from "./item-preservation.test.mjs";

// The documented worker: DurableQueueClaim with the README sink, `deadLetterPush(key, deadLetterEntry(item, reason))`.
function worker(maxAttempts) {
  const store = createMemoryStore();
  const claim = new DurableQueueClaim(store, {
    queue: "q", processing: "q:processing", maxAttempts, blockSeconds: 1,
    deadLetter: (item, reason) => store.deadLetterPush("q:dead", deadLetterEntry(item, reason)),
  });
  return { store, claim };
}

const MALFORMED = [
  "", " ", "\n\t", "not-json", "{", '{"a":1', "[1,2", '"abc', "{'a':1}", '{"a":"\\x"}', "01", "1.", "tru", "nul",
  '{"a":1,}', "[1,]", '{"a":1} x', '{"a":1}{"b":2}', "1 2",
  "null", "true", "false", "42", " 42 ", "-0", "1e400", '""', '"a\\"b\\u00e9"', "[]", "[[]]", '[1,{"a":[]}]', " [1] ",
  "\u{1F600}", '{"a":"\ud800"', " ",
];

describe("dead-letter sink keeps caller text", () => {
  for (const n of NUMBERS) {
    it(`an exhausted object holding ${n} is stored and replayed with only last_error and attempts changed`, async () => {
      for (const [input, stored, replayed] of [
        [`{"id":${n},"attempts":0}`, `{"id":${n},"attempts":1,"last_error":"max-attempts"}`, `{"id":${n},"attempts":0,"last_error":"max-attempts"}`],
        [`{"o":{"n":${n}},"a":[${n}]}`, `{"o":{"n":${n}},"a":[${n}],"attempts":1,"last_error":"max-attempts"}`, `{"o":{"n":${n}},"a":[${n}],"attempts":0,"last_error":"max-attempts"}`],
      ]) {
        const { store, claim } = worker(1);
        await store.push("q", input);
        expect(await claim.fail(await claim.claimNext(), "boom")).toBe("deadletter");
        expect(store.list("q:dead")).toEqual([stored]);
        expect(store.list("q:processing")).toEqual([]);
        expect(await replayDeadLetters(store, { queue: "q", deadLetterKey: "q:dead" })).toEqual({ replayed: 1, items: [replayed] });
      }
    });
  }

  it("keeps escapes, whitespace and duplicate members, and replaces an old last_error", () => {
    expect(deadLetterEntry('{ "s" : "a\\"\\u00e9" , "s":2 }', "max-attempts")).toBe('{ "s" : "a\\"\\u00e9" , "s":2,"last_error":"max-attempts" }');
    expect(deadLetterEntry('{"last_error":"old","x":1}', "max-attempts")).toBe('{"last_error":"max-attempts","x":1}');
  });

  for (const raw of MALFORMED) {
    it(`quarantines ${JSON.stringify(raw)} exactly, refuses replay and preview, then claims the next item`, async () => {
      const { store, claim } = worker(3);
      await store.push("q", raw);
      await store.push("q", '{"next":1}');
      // The malformed item is the oldest, so it is claimed first; claimNext quarantines it and returns the valid one.
      expect(await claim.claimNext()).toBe('{"next":1}');
      const [entry] = store.list("q:dead");
      expect(store.list("q:dead")).toHaveLength(1);
      expect(JSON.parse(entry)).toEqual(["malformed", raw]);
      expect(store.list("q:processing")).toEqual(['{"next":1}']);

      for (const dryRun of [true, false]) {
        await expect(replayDeadLetters(store, { queue: "q", deadLetterKey: "q:dead", dryRun })).rejects.toBeInstanceOf(ReplayError);
        expect(store.list("q:dead")).toEqual([entry]);
        expect(store.list("q")).toEqual([]);
      }
    });
  }
});
