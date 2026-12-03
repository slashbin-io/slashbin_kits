import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { IngestSigner, IngestSignerError } from "../dist/index.js";

const secret = "test-key";
const body = Buffer.from('{"id":"e1","n":1}');
const expected = (alg, enc) => createHmac(alg, secret).update(body).digest(enc);
const make = (over = {}) => new IngestSigner({ secret, headerName: "x-sig", encoding: "hex", ...over });
const codeOf = (fn) => { try { fn(); } catch (e) { expect(e).toBeInstanceOf(IngestSignerError); return e.code; } return "no throw"; };

describe("IngestSigner.sign", () => {
  it.each([
    ["hex with prefix", { encoding: "hex", prefix: "sha256=" }, "sha256=" + expected("sha256", "hex")],
    ["hex without prefix", { encoding: "hex" }, expected("sha256", "hex")],
    ["base64 with prefix", { encoding: "base64", prefix: "sha256=" }, "sha256=" + expected("sha256", "base64")],
    ["base64 without prefix", { encoding: "base64" }, expected("sha256", "base64")],
    ["sha1", { algorithm: "sha1" }, expected("sha1", "hex")],
    ["sha512", { algorithm: "sha512" }, expected("sha512", "hex")],
  ])("%s", (_name, cfg, value) => {
    expect(make(cfg).sign(body).headers).toEqual({ "x-sig": value });
  });

  it("gives identical headers and the input bytes for the same body", () => {
    const signer = make();
    const a = signer.sign(body);
    const b = signer.sign(body);
    expect(a.headers).toEqual(b.headers);
    expect(a.body).toBe(body);
  });
});

describe("IngestSigner construction", () => {
  it("throws missing-key for an empty or absent secret", () => {
    expect(codeOf(() => make({ secret: "" }))).toBe("missing-key");
    expect(codeOf(() => make({ secret: undefined }))).toBe("missing-key");
  });

  it("throws invalid-config for an absent or blank headerName or encoding", () => {
    expect(codeOf(() => make({ headerName: undefined }))).toBe("invalid-config");
    expect(codeOf(() => make({ headerName: " " }))).toBe("invalid-config");
    expect(codeOf(() => make({ encoding: undefined }))).toBe("invalid-config");
  });

  it("throws invalid-config for an unknown algorithm or encoding", () => {
    expect(codeOf(() => make({ algorithm: "md5" }))).toBe("invalid-config");
    expect(codeOf(() => make({ encoding: "base32" }))).toBe("invalid-config");
  });
});
