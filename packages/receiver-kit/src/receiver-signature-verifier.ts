import { createHmac, timingSafeEqual } from "node:crypto";

// The wire contract this verifies is Slashbin's OUTBOUND signature:
//   header   x-slashbin-signature
//   value    "sha256=" + lowercase hex( HMAC-SHA256(key, raw body bytes) )
// Verified over the bytes the receiver received, never over a re-serialized body.

const SIGNATURE_HEADER = "x-slashbin-signature";
const SIGNATURE_PREFIX = "sha256=";
const HEX_DIGEST_LENGTH = 64;
const HEX_DIGEST = /^[0-9a-f]{64}$/;

export type IncomingHeaders = Record<string, string | string[] | undefined>;

export interface ReceiverSignatureVerifierOptions {
  /** 0..n shared secrets; empty strings are dropped. Two entries = rotation overlap. */
  keys: readonly string[];
}

export type VerifyResult =
  | { ok: true; keyIndex: number }
  | { ok: false; reason: "missing-key" | "missing-header" | "bad-signature" };

export class ReceiverSignatureVerifier {
  readonly keyCount: number;
  private readonly keys: readonly Buffer[];

  // Never throws: zero keys is a degraded state that verify() reports as missing-key.
  constructor(opts: ReceiverSignatureVerifierOptions) {
    this.keys = opts.keys.filter((key) => key !== "").map((key) => Buffer.from(key, "utf8"));
    this.keyCount = this.keys.length;
  }

  // `source` names the sender for the caller's rejection log; the check itself does not use it.
  verify(input: { source: string; rawBody: Buffer; headers: IncomingHeaders }): VerifyResult {
    if (this.keyCount === 0) return { ok: false, reason: "missing-key" };

    const header = firstHeaderValue(input.headers[SIGNATURE_HEADER]);
    if (header === undefined || header === "") return { ok: false, reason: "missing-header" };

    const received = parseSignature(header);
    if (received === null) return { ok: false, reason: "bad-signature" };

    // Every key is compared, with no early return, so timing does not reveal which key matched.
    let matched = -1;
    this.keys.forEach((key, index) => {
      const expected = createHmac("sha256", key).update(input.rawBody).digest();
      if (timingSafeEqual(expected, received) && matched === -1) matched = index;
    });
    return matched === -1 ? { ok: false, reason: "bad-signature" } : { ok: true, keyIndex: matched };
  }

  health(): { status: "ok" | "degraded"; signingKeys: number } {
    return { status: this.keyCount === 0 ? "degraded" : "ok", signingKeys: this.keyCount };
  }
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

// Exact "sha256=" prefix and exact-length lowercase hex, so the compare below always has equal lengths.
function parseSignature(header: string): Buffer | null {
  if (!header.startsWith(SIGNATURE_PREFIX)) return null;
  const hex = header.slice(SIGNATURE_PREFIX.length);
  if (hex.length !== HEX_DIGEST_LENGTH || !HEX_DIGEST.test(hex)) return null;
  return Buffer.from(hex, "hex");
}
