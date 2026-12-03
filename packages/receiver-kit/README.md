# slashbin-receiver-kit

Verifies Slashbin's delivery signature in the code behind a Slashbin destination (your receiver). The check fails closed: a request with no key configured, no signature header or a wrong signature is refused.

This package is code you run in your own service. It is not a hosted Slashbin service.

## Install

```sh
npm install slashbin-receiver-kit express
```

## The signature

Each delivery carries this header, where the value is the lowercase hex HMAC-SHA256 of the raw request body, keyed with your signing key:

```text
x-slashbin-signature: sha256=<hex HMAC-SHA256 of the raw body>
```

The signature covers the bytes received. Verifying a re-serialized body fails.

## Usage with Express

**`express.raw()` must be mounted before `slashbinSignatureMiddleware`.** The middleware reads `req.body` as the raw `Buffer` Slashbin sent. If a JSON body parser runs first, the body is no longer the original bytes and every delivery is rejected.

```ts
import express from "express";
import { ReceiverSignatureVerifier, slashbinSignatureMiddleware } from "slashbin-receiver-kit";

const verifier = new ReceiverSignatureVerifier({
  keys: [process.env.SLASHBIN_SIGNING_KEY ?? ""],
});

const app = express();

app.post(
  "/slashbin",
  express.raw({ type: "*/*" }),
  slashbinSignatureMiddleware(verifier, { source: "slashbin", logger: console }),
  (req, res) => {
    // req.body is the verified raw Buffer. Parse it here.
    res.sendStatus(202);
  },
);

app.get("/health", (_req, res) => {
  res.json(verifier.health());
});
```

## Key rotation

Pass two keys during a rotation so deliveries signed with either are accepted:

```ts
import { ReceiverSignatureVerifier } from "slashbin-receiver-kit";

export const rotating = new ReceiverSignatureVerifier({
  keys: [process.env.SLASHBIN_SIGNING_KEY_OLD ?? "", process.env.SLASHBIN_SIGNING_KEY_NEW ?? ""],
});
```

`verify()` returns the index of the key that matched. Empty strings are dropped.

## Failures you can see

- A rejected request gets status 401 with the fixed body `{"error":"Invalid signature"}`. The reason is never sent to the caller.
- The reason (`missing-key`, `missing-header` or `bad-signature`) is written to your logger as a `slashbin.signature.rejected` event, with `source`, `reason` and `signingKeys`.
- With zero keys configured, `health()` reports `{ status: "degraded", signingKeys: 0 }` and every request is refused as `missing-key`. A missing or blank key shows up in health and logs instead of silently accepting traffic.

## Source and licence

Source and issues: <https://github.com/slashbin-io/slashbin_kits>

MIT licence.
