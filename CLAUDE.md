# Slashbin Kits

Open-source kits for developers and their AI agents building their side of a Slashbin integration. The receiver kit supports code behind a Slashbin destination. The ingest kit supports a service that posts events into Slashbin when a source has no usable webhook. These kits are code the customer runs, not hosted Slashbin services.

## Repository Scope — HARD RULE

This agent manages only `slashbin-io/slashbin_kits`. Changes to another repository belong to that repository's owner and must be coordinated separately.

## System Boundaries

```text
Vendor webhook ------------------------------> Slashbin
Source without a usable webhook -> your ingest service -> Slashbin
Slashbin -> destination -> your receiver -> your business action
```

Slashbin receives the inbound events, verifies and transforms them, and routes them to configured destinations, including fan-out. Slashbin does not send webhooks on behalf of your customers or poll their source systems. Your ingest service and your receiver are customer-owned code. A receiver is the running code behind a destination, not the destination configuration itself.

| Component | Owned by |
|---|---|
| Reusable receiver and ingest kits | This repository |
| Running ingest service, receiver and business actions | The developer using the kits |
| Inbound verification, transformation and destination routing | Slashbin |
| Guide content and CLI integration | Their respective maintainers |

The CLI's planned `slashbin init receiver` and `slashbin init ingest` flows scaffold from these kits; the guides link to them. Do not describe these commands or kits as released until engineering verifies their availability.

## Why This Repo Exists

Repeated copies of signature checks, queue handling and workers make reliability fixes difficult to carry consistently. Shared kits provide maintained patterns for durable processing, idempotent business actions, signing-key configuration and visible failures. Slashbin's own receivers adopt it first.

## Tech Stack

The Engineering Manager chooses the stack, package boundaries and implementation during breakdown. This initial context layer does not select a framework, queue implementation or package layout.

## Acceptance Criteria

- [ ] Given a developer or agent builds a receiver behind a Slashbin destination, I expect a reusable kit and understandable guidance for delivery checks, durable processing, non-blank event identifiers, idempotent business actions and actionable failures.
- [ ] Given a source or workflow has no usable webhook, I expect the ingest kit to support a customer-owned service that posts events into Slashbin, with recoverable progress and visible failures.
- [ ] Given a guide, kit, CLI help or prompt describes the integration, I expect it to distinguish Slashbin's inbound routing from customer-owned code and to use receiver kit, ingest kit and "your ingest service" consistently.
- [ ] Given a signing-key configuration or rotation problem, I expect the receiver pattern to expose the failure and support recovery; destination-specific delivery checks must retain their documented exceptions.
- [ ] Given a developer finds this repository before implementation is released, I expect its context to describe intended outcomes without claiming shipped commands, guaranteed delivery, or a secure or production-ready result.

## Status

- **Created:** 2026-12-01
- **Owner/customer:** Slashbin platform
- **EM Epic:** [Receiver and ingest kits (#3753)](https://github.com/slashbin-io/slashbin-engineering-manager/issues/3753)
- **Target:** Engineering setup and breakdown under the existing epic, followed by kit implementation and first-party adoption.
- **Current scaffold:** Context and MIT license; engineering setup and implementation follow.

## Engineering standards

- **Queue-worker default.** Async work claims from a Redis list with `BLMOVE queue queue:processing RIGHT LEFT`, acks with `LREM` only after the handler succeeds, counts retries in an `attempts` field, dead-letters after `maxAttempts` into a sink the adopter injects, and reconciles `:processing` back into the queue once at boot. `DurableQueueClaim` in `packages/kit-core` is the only code that mutates a queue list and its processing list; adopters call it and never touch the lists directly. The one exception is `DeadLetterReplay` (`packages/kit-core/src/dead-letter-replay.ts`), the only person-started mover of a dead letter back to its queue; it goes through `QueueStore.replayOldest` only and never edits a list itself. Delivery is at-least-once, so business actions must be idempotent. The kit never sleeps: backoff and rate limits belong to the adopter's loop. Rejected: BRPOP then process (a crash loses the item) and a timer sweep of `:processing` (it steals items from a live handler).
- **Verify.** `npm ci && npm run check && npm run build && npm test` at the repo root. The `QueueStore` tests spawn a throwaway `redis-server` from PATH (override with `REDIS_SERVER_BIN`), so it must be installed.
