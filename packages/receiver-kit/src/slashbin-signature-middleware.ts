import type { NextFunction, Request, Response } from "express";
import type { ReceiverSignatureVerifier } from "./receiver-signature-verifier.js";

// express.raw() must be mounted first so req.body is the Buffer Slashbin sent.
export function slashbinSignatureMiddleware(
  verifier: ReceiverSignatureVerifier,
  opts: { source: string; logger: { warn(obj: object, msg: string): void } },
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    const result = verifier.verify({
      source: opts.source,
      rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      headers: req.headers,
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
