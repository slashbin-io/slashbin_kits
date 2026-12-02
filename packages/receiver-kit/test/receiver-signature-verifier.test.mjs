import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import express from "express";
import { describe, expect, it } from "vitest";
import { ReceiverSignatureVerifier, slashbinSignatureMiddleware } from "../dist/index.js";

const sign = (key, body) => `sha256=${createHmac("sha256", key).update(body).digest("hex")}`;
const body = Buffer.from(JSON.stringify({ id: "evt_1", n: 1 }));
const verify = (verifier, headers, rawBody = body) => verifier.verify({ source: "s", rawBody, headers });

describe("ReceiverSignatureVerifier wire vectors", () => {
  it("matches a fixed HMAC-SHA256 vector", () => {
    // HMAC-SHA256("key", "The quick brown fox jumps over the lazy dog")
    const vector = "sha256=f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8";
    const v = new ReceiverSignatureVerifier({ keys: ["key"] });
    const raw = Buffer.from("The quick brown fox jumps over the lazy dog");
    expect(verify(v, { "x-slashbin-signature": vector }, raw)).toEqual({ ok: true, keyIndex: 0 });
  });

  it("verifies the received bytes, not a re-serialized body", () => {
    const v = new ReceiverSignatureVerifier({ keys: ["k"] });
    const spaced = Buffer.from('{"id": "evt_1",  "n": 1}');
    expect(verify(v, { "x-slashbin-signature": sign("k", spaced) }, spaced).ok).toBe(true);
    expect(verify(v, { "x-slashbin-signature": sign("k", body) }, spaced)).toEqual({ ok: false, reason: "bad-signature" });
  });

  it("refuses a missing or empty header, a wrong prefix, uppercase hex and a wrong length", () => {
    const v = new ReceiverSignatureVerifier({ keys: ["k"] });
    const good = sign("k", body);
    const missing = { ok: false, reason: "missing-header" };
    const bad = { ok: false, reason: "bad-signature" };
    expect(verify(v, {})).toEqual(missing);
    expect(verify(v, { "x-slashbin-signature": "" })).toEqual(missing);
    expect(verify(v, { "x-slashbin-signature": good.replace("sha256=", "sha1=") })).toEqual(bad);
    expect(verify(v, { "x-slashbin-signature": good.slice("sha256=".length) })).toEqual(bad);
    expect(verify(v, { "x-slashbin-signature": good.toUpperCase().replace("SHA256=", "sha256=") })).toEqual(bad);
    expect(verify(v, { "x-slashbin-signature": good.slice(0, -2) })).toEqual(bad);
    expect(verify(v, { "x-slashbin-signature": good + "00" })).toEqual(bad);
  });

  it("uses element [0] of a repeated header", () => {
    const v = new ReceiverSignatureVerifier({ keys: ["k"] });
    expect(verify(v, { "x-slashbin-signature": [sign("k", body), "junk"] }).ok).toBe(true);
    expect(verify(v, { "x-slashbin-signature": ["junk", sign("k", body)] }).ok).toBe(false);
  });
});

describe("rotation and zero keys", () => {
  it("accepts either key during overlap and reports its index; refuses an unlisted key", () => {
    const v = new ReceiverSignatureVerifier({ keys: ["old", "new"] });
    expect(verify(v, { "x-slashbin-signature": sign("old", body) })).toEqual({ ok: true, keyIndex: 0 });
    expect(verify(v, { "x-slashbin-signature": sign("new", body) })).toEqual({ ok: true, keyIndex: 1 });
    expect(verify(v, { "x-slashbin-signature": sign("other", body) }).ok).toBe(false);
  });

  it("drops empty keys; zero keys refuse as missing-key, degrade health and never throw", () => {
    const v = new ReceiverSignatureVerifier({ keys: ["", ""] });
    expect(v.keyCount).toBe(0);
    expect(v.health()).toEqual({ status: "degraded", signingKeys: 0 });
    // missing-key is checked first, even with a valid-looking header
    expect(verify(v, { "x-slashbin-signature": sign("", body) })).toEqual({ ok: false, reason: "missing-key" });
    expect(new ReceiverSignatureVerifier({ keys: ["k"] }).health()).toEqual({ status: "ok", signingKeys: 1 });
  });
});

describe("slashbinSignatureMiddleware", () => {
  async function post(keys, headers) {
    const logs = [];
    let handlerRuns = 0;
    const app = express();
    app.post(
      "/hook",
      express.raw({ type: "*/*" }),
      slashbinSignatureMiddleware(new ReceiverSignatureVerifier({ keys }), {
        source: "test-source",
        logger: { warn: (obj, msg) => logs.push({ obj, msg }) },
      }),
      (_req, res) => { handlerRuns += 1; res.sendStatus(204); },
    );
    const server = createServer(app).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/hook`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
      return { status: res.status, text: await res.text(), logs, handlerRuns };
    } finally {
      server.close();
    }
  }

  it("passes a valid signature to the handler without logging", async () => {
    const r = await post(["k"], { "x-slashbin-signature": sign("k", body) });
    expect(r).toMatchObject({ status: 204, handlerRuns: 1, logs: [] });
  });

  it("returns the same 401 body for every refusal, logs once, and never runs the handler", async () => {
    const cases = [
      [["k"], {}, "missing-header"],
      [["k"], { "x-slashbin-signature": sign("x", body) }, "bad-signature"],
      [[], { "x-slashbin-signature": sign("k", body) }, "missing-key"],
    ];
    for (const [keys, headers, reason] of cases) {
      const r = await post(keys, headers);
      expect(r.status).toBe(401);
      expect(r.text).toBe('{"error":"Invalid signature"}');
      expect(r.handlerRuns).toBe(0);
      expect(r.logs).toHaveLength(1);
      expect(r.logs[0].obj).toEqual({ event: "slashbin.signature.rejected", source: "test-source", reason, signingKeys: keys.length });
      expect(JSON.stringify(r.logs)).not.toContain(sign("x", body));
    }
  });
});
