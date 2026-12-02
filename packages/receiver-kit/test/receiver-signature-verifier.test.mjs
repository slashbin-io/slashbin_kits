import { createHmac } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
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

describe("slashbinSignatureMiddleware first occurrence of the signature header", () => {
  const good = sign("k", body);
  const other = sign("x", body);

  // Repeated HTTP fields go through a real socket, so Node does the normalizing.
  async function postRepeated(names, values, keys = ["k"]) {
    const logs = [];
    let handlerRuns = 0;
    const app = express();
    app.post(
      "/hook",
      express.raw({ type: "*/*" }),
      slashbinSignatureMiddleware(new ReceiverSignatureVerifier({ keys }), {
        source: "test-source",
        logger: { warn: (obj) => logs.push(obj) },
      }),
      (_req, res) => { handlerRuns += 1; res.sendStatus(204); },
    );
    const server = createServer(app).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    try {
      const raw = ["host", "127.0.0.1", "content-type", "application/json", "content-length", String(body.length)];
      values.forEach((value, i) => raw.push(names[i % names.length], value));
      const status = await new Promise((resolve, reject) => {
        const req = httpRequest({ host: "127.0.0.1", port: server.address().port, path: "/hook", method: "POST", headers: raw }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        });
        req.on("error", reject);
        req.end(body);
      });
      return { status, logs, handlerRuns };
    } finally {
      server.close();
    }
  }

  const casings = [["x-slashbin-signature"], ["X-SLASHBIN-SIGNATURE"], ["X-Slashbin-Signature", "x-SLASHBIN-signature"]];

  for (const names of casings) {
    for (const [label, values, ok, reason] of [
      ["valid then junk", [good, "junk"], true],
      ["valid then valid", [good, good], true],
      ["valid then another key's signature", [good, other], true],
      ["junk then valid", ["junk", good], false, "bad-signature"],
      ["wrong-key then valid", [other, good], false, "bad-signature"],
      ["empty then valid", ["", good], false, "missing-header"],
    ]) {
      it(`${names.join("/")}: ${label}`, async () => {
        const r = await postRepeated(names, values);
        if (ok) {
          expect(r).toMatchObject({ status: 204, handlerRuns: 1, logs: [] });
        } else {
          expect(r.status).toBe(401);
          expect(r.handlerRuns).toBe(0);
          expect(r.logs).toHaveLength(1);
          expect(r.logs[0].reason).toBe(reason);
        }
      });
    }
  }

  // One physical field holding a comma is one malformed value, never a repeated field.
  for (const names of casings) {
    for (const [label, value] of [
      ["empty comma suffix", `${good},`],
      ["junk suffix", `${good},junk`],
      ["another signature", `${good},${other}`],
      ["whitespace after comma", `${good}, junk`],
      ["multiple commas", `${good},,junk,`],
    ]) {
      it(`${names[0]}: single field with ${label} is bad-signature`, async () => {
        const r = await postRepeated(names, [value]);
        expect(r.status).toBe(401);
        expect(r.handlerRuns).toBe(0);
        expect(r.logs).toHaveLength(1);
        expect(r.logs[0].reason).toBe("bad-signature");
        expect(JSON.stringify(r.logs)).not.toContain(good);
      });
    }
    it(`${names[0]}: malformed first field is refused even when a later field is valid`, async () => {
      const r = await postRepeated(names, [`${good},junk`, good]);
      expect(r).toMatchObject({ status: 401, handlerRuns: 0 });
      expect(r.logs[0].reason).toBe("bad-signature");
    });
  }

  it("accepts a valid first occurrence under either rotation key", async () => {
    expect((await postRepeated(["x-slashbin-signature"], [sign("k2", body), "junk"], ["k1", "k2"])).status).toBe(204);
  });

  it("reports missing-key for zero keys even with a valid first occurrence", async () => {
    const r = await postRepeated(["x-slashbin-signature"], [good, "junk"], []);
    expect(r.status).toBe(401);
    expect(r.logs[0].reason).toBe("missing-key");
  });

  // Direct calls cover the header shapes Node never produces from a socket.
  function run(headers, keys = ["k"]) {
    const logs = [];
    const res = { code: 0, status(c) { this.code = c; return this; }, json() {} };
    let nexts = 0;
    slashbinSignatureMiddleware(new ReceiverSignatureVerifier({ keys }), { source: "s", logger: { warn: (o) => logs.push(o) } })(
      { body, headers },
      res,
      () => { nexts += 1; },
    );
    return { nexts, code: res.code, logs };
  }

  it("handles scalar, array, empty-array, absent and undefined header shapes", () => {
    const h = "x-slashbin-signature";
    expect(run({ [h]: good }).nexts).toBe(1);
    expect(run({ [h]: [good] }).nexts).toBe(1);
    expect(run({ [h]: [good, "junk"] }).nexts).toBe(1);
    expect(run({ "X-Slashbin-Signature": [good, "junk"] }).nexts).toBe(1);
    for (const headers of [{}, { [h]: undefined }, { [h]: [] }, { [h]: "" }, { [h]: ["", good] }]) {
      const r = run(headers);
      expect(r).toMatchObject({ nexts: 0, code: 401 });
      expect(r.logs).toHaveLength(1);
      expect(r.logs[0].reason).toBe("missing-header");
    }
    for (const headers of [
      { [h]: "junk" }, { [h]: ["junk", good] }, { [h]: other },
      { [h]: `${good},` }, { [h]: `${good},junk` }, { [h]: `${good}, junk` }, { [h]: `${good},${other}` }, { [h]: `${good},,x` },
      { [h]: ` ${good}` }, { [h]: `${good} ` }, { [h]: [` ${good}`, good] }, { [h]: [`${good},junk`] },
    ]) {
      const r = run(headers);
      expect(r).toMatchObject({ nexts: 0, code: 401 });
      expect(r.logs[0].reason).toBe("bad-signature");
    }
    expect(run({ [h]: good }, []).logs[0].reason).toBe("missing-key");
  });
});
