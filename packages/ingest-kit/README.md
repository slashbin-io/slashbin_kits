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

`sign` returns the same bytes it was given: send exactly those, never re-serialize, since the gateway verifies the raw body. There is no unsigned path.

## SlashbinIngestClient

The one outbound client from your ingest service into Slashbin. It signs every send through the `IngestSigner` its constructor requires, so no unsigned request leaves. It holds no state and touches no queue: your claim owns the item and acts on the returned `SendResult`.

```ts
import { IngestSigner, SlashbinIngestClient } from "slashbin-ingest-kit";

const client = new SlashbinIngestClient({
  baseUrl: "https://your-slashbin-ingest-host", // no trailing slash
  projectId: "your-project-id",                 // URL-encoded into /api/ingest/<projectId>
  signer,                                       // an IngestSigner
  // maxAttempts: 3 (default), timeoutMs: 30000 (default)
});

const result = await client.send(Buffer.from(JSON.stringify(event)));
if (!result.ok) {
  // result.retryable: true  -> network error, timeout, 429 or 5xx after maxAttempts; your claim may retry later
  // result.retryable: false -> another 4xx (a bad key, an inactive project); retrying will not heal it
}
```

Every attempt posts the same bytes and the same signature. After a 429 or 5xx the client waits the gateway's `Retry-After` when it is an integer count of seconds, else 1000 then 2000 ms (4000 ms from a fourth attempt on). `send` never throws for an HTTP or network outcome, and `error` is a short message that never carries a header value or key. At the defaults a gateway that never answers costs about 93 s before `ok: false`.
