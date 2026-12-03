import { describe, expect, it } from "vitest";
import { EventIdClaim, InMemoryClaimStore } from "../dist/index.js";

const make = (store = new InMemoryClaimStore()) => ({ store, claim: new EventIdClaim(store, { source: "shopify" }) });
const missing = { kind: "refused", reason: "missing-event-id" };

describe("EventIdClaim.extract", () => {
  const { claim } = make();

  it("reads the body, or the header when the body has none", () => {
    expect(claim.extract({ slashbin_job_id: "b1" }, {})).toBe("b1");
    expect(claim.extract({}, { "x-slashbin-job-id": "h1" })).toBe("h1");
    expect(claim.extract(null, { "x-slashbin-job-id": "h1" })).toBe("h1");
  });

  it("prefers the body over the header", () => {
    expect(claim.extract({ slashbin_job_id: "b1" }, { "x-slashbin-job-id": "h1" })).toBe("b1");
  });

  it("treats blank and whitespace-only values as absent, falling through to the header", () => {
    expect(claim.extract({ slashbin_job_id: "" }, {})).toBeNull();
    expect(claim.extract({ slashbin_job_id: "  \t" }, { "x-slashbin-job-id": " " })).toBeNull();
    expect(claim.extract({ slashbin_job_id: " " }, { "x-slashbin-job-id": "h1" })).toBe("h1");
    expect(claim.extract({ slashbin_job_id: 42 }, {})).toBeNull();
    expect(claim.extract({}, {})).toBeNull();
  });

  it("stores a non-blank ID exactly as sent and uses element [0] of an array header", () => {
    expect(claim.extract({ slashbin_job_id: " Ab " }, {})).toBe(" Ab ");
    expect(claim.extract({}, { "x-slashbin-job-id": ["first", "second"] })).toBe("first");
  });
});

describe("EventIdClaim.claim", () => {
  it("refuses a blank or absent ID without calling the store", async () => {
    let calls = 0;
    const store = { tryClaim: async () => (calls++, true), release: async () => {} };
    const { claim } = make(store);
    expect(await claim.claim({ slashbin_job_id: "" }, {})).toEqual(missing);
    expect(await claim.claim({}, { "x-slashbin-job-id": "  " })).toEqual(missing);
    expect(calls).toBe(0);
  });

  it("claims the first sighting and reports the second as duplicate", async () => {
    const { claim } = make();
    expect(await claim.claim({ slashbin_job_id: "j1" }, {})).toEqual({ kind: "claimed", eventId: "j1" });
    expect(await claim.claim({}, { "x-slashbin-job-id": "j1" })).toEqual({ kind: "duplicate", eventId: "j1" });
  });

  it("keys the claim by source", async () => {
    const store = new InMemoryClaimStore();
    const a = new EventIdClaim(store, { source: "a" });
    const b = new EventIdClaim(store, { source: "b" });
    expect((await a.claim({ slashbin_job_id: "j" }, {})).kind).toBe("claimed");
    expect((await b.claim({ slashbin_job_id: "j" }, {})).kind).toBe("claimed");
  });

  it("rejects when the store rejects; a storage error is not a duplicate", async () => {
    const boom = new Error("db down");
    const { claim } = make({ tryClaim: async () => { throw boom; }, release: async () => {} });
    await expect(claim.claim({ slashbin_job_id: "j1" }, {})).rejects.toBe(boom);
  });
});

describe("EventIdClaim.release", () => {
  it("lets a retry claim again, and resolves on an absent claim", async () => {
    const { claim } = make();
    await claim.release("never-claimed");
    await claim.claim({ slashbin_job_id: "j1" }, {});
    await claim.release("j1");
    await claim.release("j1");
    expect((await claim.claim({ slashbin_job_id: "j1" }, {})).kind).toBe("claimed");
  });
});
