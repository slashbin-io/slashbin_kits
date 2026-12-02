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
      headers: firstSignatureOccurrence(req.headers),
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

// Node joins repeated fields into one comma-separated string, so a valid first
// occurrence arrives as "sha256=<hex>, junk". A signature value never contains a
// comma, so the first occurrence is everything before the first one. Later
// occurrences cannot change the decision. Verification itself stays with the verifier.
function firstSignatureOccurrence(headers: IncomingHeaders): IncomingHeaders {
  const name = Object.keys(headers).find((key) => key.toLowerCase() === SIGNATURE_HEADER);
  const raw = name === undefined ? undefined : headers[name];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return { [SIGNATURE_HEADER]: first?.split(",")[0]?.trim() };
}
