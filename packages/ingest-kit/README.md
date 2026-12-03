# slashbin-ingest-kit

For your ingest service, when a source has no usable webhook and your code posts events into Slashbin. This package is code you run in your own service. It is not a hosted Slashbin service.

## IngestSigner

Signs the raw body of a POST to `/api/ingest/:projectId` to your project's signature contract. Every value comes from the project's Console signature settings; the signer guesses none of them, because a wrong guess is a bare 401.

```ts
import { IngestSigner } from "slashbin-ingest-kit";

// Throws IngestSignerError("missing-key") with no secret, and ("invalid-config") without headerName or encoding.
const signer = new IngestSigner({
  secret: process.env.YOUR_SIGNING_KEY!, // you read the env var; the kit does not
  headerName: "x-your-signature",        // the project's signatureHeader
  encoding: "hex",                        // the project's signatureEncoding
  prefix: "sha256=",                      // the project's signaturePrefix, "" if none
  // algorithm: "sha256" (default) | "sha1" | "sha512"
});

const { headers, body } = signer.sign(Buffer.from(JSON.stringify(event)));
await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
```

`sign` returns the same bytes it was given: send exactly those, never re-serialize, since the gateway verifies the raw body. There is no unsigned path. Sending, retries and progress are outside this signer.
