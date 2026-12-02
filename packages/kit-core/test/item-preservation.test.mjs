import { describe, expect, it } from "vitest";
import { DurableQueueClaim } from "../dist/index.js";
import { createMemoryStore } from "./memory-store.mjs";

// Every legal JSON number shape, including values JavaScript Number cannot hold. Compared as text, never via JSON.parse.
export const NUMBERS = [
  "0", "-0", "1", "-1", "9007199254740991", "9007199254740993", "-9007199254740993", "1234567890123456",
  "123456789012345678901234567890", "0.1", "-0.5", "0.10000000000000001", "1.0", "1e400", "1e-400", "-0e-0",
  "1E5", "1e+5", "1e-5", "1.5e10", "1.5E+300", "-1.5e-300", "100000000000000000000",
];

const positions = (n) => [
  [`{"n":${n}}`, `{"n":${n},"attempts":1}`],
  [`{"o":{"n":${n}}}`, `{"o":{"n":${n}},"attempts":1}`],
  [`{"a":[${n},[${n}]]}`, `{"a":[${n},[${n}]],"attempts":1}`],
  [`{"id":${n},"attempts":0}`, `{"id":${n},"attempts":1}`],
];

function setup(maxAttempts) {
  const store = createMemoryStore();
  const dead = [];
  const claim = new DurableQueueClaim(store, {
    queue: "q", processing: "q:processing", maxAttempts, blockSeconds: 1,
    deadLetter: async (item, reason) => { dead.push({ item, reason }); },
  });
  return { store, dead, claim };
}

describe("fail preserves every caller-owned byte", () => {
  for (const n of NUMBERS) {
    it(`retry and dead-letter keep ${n} exactly`, async () => {
      for (const [input, expected] of positions(n)) {
        const retry = setup(2);
        await retry.store.push("q", input);
        expect(await retry.claim.fail(await retry.claim.claimNext(), "boom")).toBe("retry");
        expect(retry.store.list("q")).toEqual([expected]);
        expect(retry.store.list("q:processing")).toEqual([]);

        const letter = setup(1);
        await letter.store.push("q", input);
        expect(await letter.claim.fail(await letter.claim.claimNext(), "boom")).toBe("deadletter");
        expect(letter.dead).toEqual([{ item: expected, reason: "max-attempts" }]);
        expect(letter.store.list("q:processing")).toEqual([]);
      }
    });
  }

  it("keeps whitespace, escapes, key order, empty containers and duplicate-free text", async () => {
    const cases = [
      ['{ "a" : 1 , "attempts" : 3 }', '{ "a" : 1 , "attempts" : 4 }'],
      ['{"s":"}\\"{[","attempts":2}', '{"s":"}\\"{[","attempts":3}'],
      ['{"att\\u0065mpts":2,"x":1}', '{"att\\u0065mpts":3,"x":1}'],
      ['{"a":[],"b":{},"c":[[],{}],"d":null,"e":true}', '{"a":[],"b":{},"c":[[],{}],"d":null,"e":true,"attempts":1}'],
      ['{}', '{"attempts":1}'],
      ['{"attempts":{"deep":1},"x":2}', '{"attempts":1,"x":2}'],
      ['{"o":{"attempts":9},"x":2}', '{"o":{"attempts":9},"x":2,"attempts":1}'],
    ];
    for (const [input, expected] of cases) {
      const { store, claim } = setup(5);
      await store.push("q", input);
      await claim.fail(await claim.claimNext(), "boom");
      expect(store.list("q")).toEqual([expected]);
    }
  });
});
