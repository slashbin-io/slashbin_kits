# slashbin-kit-core

Shared queue-claim primitives for Slashbin receiver and ingest kits: at-least-once claim, ack, retry, dead-letter and boot reconcile over Redis lists.

This package is code you run in your own service. It is not a hosted Slashbin service.

## Install

```sh
npm install slashbin-kit-core ioredis
```

## Usage

`DurableQueueClaim` is the only owner of a queue list and its processing list. Claim an item with `claimNext()`, run your handler, then `ack()` it after the handler succeeds. If the handler fails, call `fail()`: the item is requeued with its `attempts` count raised, or dead-lettered into the sink you inject once `maxAttempts` is reached. Call `reconcile()` once at boot, before the first claim, to move anything stranded in the processing list back to the queue.

`RedisQueueStore` needs two ioredis connections. The second, dedicated one runs the blocking claim, so a waiting claim never stalls your other commands. Passing the same connection twice throws.

```ts
import { Redis } from "ioredis";
import { DurableQueueClaim, RedisQueueStore, deadLetterEntry } from "slashbin-kit-core";

const client = new Redis();
const blockingClient = new Redis({ maxRetriesPerRequest: null });
const store = new RedisQueueStore(client, blockingClient);

const claim = new DurableQueueClaim(store, {
  queue: "events",
  processing: "events:processing",
  maxAttempts: 8,
  deadLetter: (item, reason) => store.deadLetterPush("events:dead", deadLetterEntry(item, reason)),
});

async function handle(item: string): Promise<void> {
  // Your business action. It must be idempotent.
}

export async function run(): Promise<void> {
  await claim.reconcile();
  for (;;) {
    const item = await claim.claimNext();
    if (item === null) continue;
    try {
      await handle(item);
      await claim.ack(item);
    } catch (error) {
      await claim.fail(item, String(error));
    }
  }
}
```

Items are UTF-8 JSON object strings. The kit reads and writes only the top-level `attempts` member, as text, so your other values are never re-encoded.

`deadLetterEntry(item, reason)` builds the dead-letter text for your sink. An object keeps every byte and gains a top-level `last_error`. An item that is not a JSON object (invalid JSON, or valid JSON of another type) is stored as `[reason, item]` with the exact original text at index 1; `replayDeadLetters` and its dry run refuse it and leave it in place. Do not `JSON.parse` and `JSON.stringify` an item in your sink: that rewrites large and exponent numbers.

## What to know

- **At-least-once.** An item is always in the queue, in the processing list, or in your dead-letter sink. A crash between claim and ack runs the item again, so handlers must be idempotent.
- **No sleeping.** The kit never sleeps. Backoff and rate limits belong to your own loop.
- **Failures surface.** A sink or Redis failure rejects the call and leaves the item in the processing list until the next `reconcile()`.
- **Constructor checks.** `processing` must equal `` `${queue}:processing` ``, and `maxAttempts` must be an integer of at least 1.

## Source and licence

Source and issues: <https://github.com/slashbin-io/slashbin_kits>

MIT licence.
