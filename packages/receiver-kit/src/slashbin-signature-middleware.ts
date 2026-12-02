import type { NextFunction, Request, Response } from "express";
import type { IncomingHeaders, ReceiverSignatureVerifier } from "./receiver-signature-verifier.js";

// express.raw() must be mounted first so req.body is the Buffer Slashbin sent.
export function slashbinSignatureMiddleware(
  verifier: ReceiverSignatureVerifier,
  opts: { source: string; logger: { warn(obj: object, msg: string): void } },
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    const result = verifier.verify({
      source: opts.source,
      rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      headers: firstSignatureOccurrence(req),
    });
    if (result.ok) return next();

    // The reason goes to the log only; the caller always sees the same body.
    opts.logger.warn(
      {
        event: "slashbin.signature.rejected",
        source: opts.source,
        reason: result.reason,
        signingKeys: verifier.keyCount,
      },
      "slashbin.signature.rejected",
    );
    res.status(401).json({ error: "Invalid signature" });
  };
}

const SIGNATURE_HEADER = "x-slashbin-signature";

// req.headers joins repeated fields with ", ", so "sig, junk" cannot be told apart from one
// malformed field "sig,junk". req.rawHeaders keeps each physical field, so the first
// occurrence is taken whole from there. Anything else about it (a comma suffix, stray
// whitespace) reaches the verifier unchanged and fails as bad-signature. Without rawHeaders
// (a hand-built request) the first element of the headers value is used, also unaltered.
// Later occurrences cannot change the decision. Validation stays with the verifier.
function firstSignatureOccurrence(req: Pick<Request, "headers" | "rawHeaders">): IncomingHeaders {
  const raw = req.rawHeaders;
  if (Array.isArray(raw)) {
    for (let i = 0; i + 1 < raw.length; i += 2) {
      if (raw[i]?.toLowerCase() === SIGNATURE_HEADER) return { [SIGNATURE_HEADER]: raw[i + 1] };
    }
    return {};
  }
  const name = Object.keys(req.headers).find((key) => key.toLowerCase() === SIGNATURE_HEADER);
  const value = name === undefined ? undefined : req.headers[name];
  return { [SIGNATURE_HEADER]: Array.isArray(value) ? value[0] : value };
}
