import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IngestSigner, SlashbinIngestClient } from "../dist/index.js";

const secret = "super-secret-key";
const body = Buffer.from('{"id":"e1","n":1}');
const signer = new IngestSigner({ secret, headerName: "x-sig", encoding: "hex", prefix: "sha256=" });
const expectedSig = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");

const reply = (status, headers = {}, text = "") => new Response(text, { status, headers });
// A scripted fetch: each call takes the next entry (a Response, or an Error to reject with).
function scripted(...steps) {
  const calls = [];
  const fn = vi.fn(async (url, init) => {
    calls.push({ url, init, at: Date.now() });
    const step = steps[Math.min(calls.length, steps.length) - 1];
    if (step instanceof Error) throw step;
    return step instanceof Response ? step.clone() : step;
  });
  return { fn, calls };
}
const make = (fetch, over = {}) => new SlashbinIngestClient({ baseUrl: "http://gw.test", projectId: "p1", signer, fetch, ...over });
// Runs send() while advancing fake time, so waits cost nothing.
async function run(client) {
  const pending = client.send(body);
  await vi.runAllTimersAsync();
  return pending;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("SlashbinIngestClient.send", () => {
  it("honours an integer Retry-After on 429, then succeeds", async () => {
    const { fn, calls } = scripted(reply(429, { "retry-after": "2" }), reply(200));
    const result = await run(make(fn));
    expect(result).toEqual({ ok: true, status: 200, attempts: 2 });
    expect(calls[1].at - calls[0].at).toBe(2000);
  });

  it("returns retryable ok:false after maxAttempts of 503 with Retry-After", async () => {
    const { fn, calls } = scripted(reply(503, { "retry-after": "1" }));
    const result = await run(make(fn));
    expect(result).toMatchObject({ ok: false, status: 503, retryable: true, attempts: 3 });
    expect(calls).toHaveLength(3);
    expect(calls[2].at - calls[1].at).toBe(1000);
  });

  it("uses the 1000 then 2000 ms ladder without Retry-After", async () => {
    const { fn, calls } = scripted(reply(503));
    await run(make(fn));
    expect(calls[1].at - calls[0].at).toBe(1000);
    expect(calls[2].at - calls[1].at).toBe(2000);
  });

  it("uses 4000 ms for the third wait when maxAttempts allows it", async () => {
    const { fn, calls } = scripted(reply(500));
    await run(make(fn, { maxAttempts: 4 }));
    expect(calls[3].at - calls[2].at).toBe(4000);
  });

  it("ignores a Retry-After HTTP date", async () => {
    const date = new Date(Date.now() + 60_000).toUTCString();
    const { fn, calls } = scripted(reply(429, { "retry-after": date }), reply(200));
    await run(make(fn));
    expect(calls[1].at - calls[0].at).toBe(1000);
  });

  it("does not wait after the last failed attempt", async () => {
    const { fn } = scripted(reply(503));
    const start = Date.now();
    await run(make(fn));
    expect(Date.now() - start).toBe(3000);
  });

  it.each([400, 401, 403, 404])("stops at once on %i", async (status) => {
    const { fn, calls } = scripted(reply(status));
    const result = await run(make(fn));
    expect(result).toMatchObject({ ok: false, status, retryable: false, attempts: 1 });
    expect(calls).toHaveLength(1);
  });

  it("sends identical bytes and signature on every attempt", async () => {
    const { fn, calls } = scripted(reply(500), reply(500), reply(200));
    await run(make(fn));
    for (const call of calls) {
      expect(call.init.body).toBe(body);
      expect(call.init.headers["x-sig"]).toBe(expectedSig);
    }
  });

  it("keeps the key and signature out of the error text", async () => {
    const { fn } = scripted(reply(500, { "x-sig": expectedSig }, `echo ${secret} ${expectedSig}`));
    const result = await run(make(fn));
    expect(result.error).not.toContain(secret);
    expect(result.error).not.toContain(expectedSig);
  });

  it("returns status null and retryable for a network error, without throwing", async () => {
    const { fn } = scripted(new TypeError("fetch failed"));
    expect(await run(make(fn))).toMatchObject({ ok: false, status: null, retryable: true, attempts: 3 });
  });

  it("returns status null and retryable when the gateway never answers", async () => {
    vi.useRealTimers(); // AbortSignal.timeout runs on the real clock
    const hang = vi.fn((_url, init) => new Promise((_res, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason))));
    const result = await make(hang, { timeoutMs: 20, maxAttempts: 1 }).send(body);
    expect(result).toEqual({ ok: false, status: null, retryable: true, attempts: 1, error: "request timed out" });
  });

  it("posts to the URL-encoded project path", async () => {
    const { fn, calls } = scripted(reply(200));
    await run(make(fn, { projectId: "a b/c" }));
    expect(calls[0].url).toBe("http://gw.test/api/ingest/a%20b%2Fc");
    expect(calls[0].init.method).toBe("POST");
  });
});

describe("SlashbinIngestClient construction", () => {
  it.each([
    ["no signer", { signer: undefined }],
    ["blank projectId", { projectId: " " }],
    ["blank baseUrl", { baseUrl: "" }],
    ["maxAttempts 0", { maxAttempts: 0 }],
    ["fractional maxAttempts", { maxAttempts: 1.5 }],
  ])("refuses %s", (_name, over) => {
    expect(() => make(scripted(reply(200)).fn, over)).toThrow(TypeError);
  });
});
