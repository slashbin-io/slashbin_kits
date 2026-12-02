import type { QueueStore } from "./queue-store.js";

export type DeadLetterReason = "malformed" | "max-attempts";
export type FailOutcome = "retry" | "deadletter";

export interface DurableQueueClaimOptions {
  /** Redis list key, e.g. "events". */
  queue: string;
  /** MUST equal `${queue}:processing`. */
  processing: string;
  /** Integer >= 1, required, no default. Kit docs recommend 8. */
  maxAttempts: number;
  /** Integer >= 1; the BLMOVE timeout. Defaults to 1. */
  blockSeconds?: number;
  /** The adopter's dead-letter sink. */
  deadLetter(item: string, reason: DeadLetterReason): Promise<void>;
}

type QueueItem = Record<string, unknown>;

function parseObject(raw: string): QueueItem | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as QueueItem) : null;
}

function attemptsOf(item: QueueItem): number {
  const { attempts } = item;
  return typeof attempts === "number" && Number.isInteger(attempts) && attempts >= 0 ? attempts : 0;
}

/**
 * The only owner of a queue list and its processing list. At-least-once: an item is always in the queue,
 * in its processing list, or in the dead-letter sink. Downstream actions MUST be idempotent.
 *
 * An item is a UTF-8 JSON object string. The kit reads and writes only its `attempts` field.
 */
export class DurableQueueClaim {
  private readonly blockSeconds: number;

  constructor(
    private readonly store: QueueStore,
    private readonly options: DurableQueueClaimOptions,
  ) {
    const { queue, processing, maxAttempts, blockSeconds = 1 } = options;
    if (processing !== `${queue}:processing`) {
      throw new Error(`DurableQueueClaim: processing must equal "${queue}:processing", got "${processing}"`);
    }
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
      throw new Error(`DurableQueueClaim: maxAttempts must be an integer >= 1, got ${String(maxAttempts)}`);
    }
    if (!Number.isInteger(blockSeconds) || blockSeconds < 1) {
      throw new Error(`DurableQueueClaim: blockSeconds must be an integer >= 1, got ${String(blockSeconds)}`);
    }
    this.blockSeconds = blockSeconds;
  }

  /**
   * Moves the next item from the queue to the processing list and returns it, or null after blockSeconds
   * with nothing to claim. A non-JSON-object item goes to the sink as "malformed" and the next is claimed.
   * A sink or Redis failure rejects and leaves the item in processing until reconcile().
   */
  async claimNext(): Promise<string | null> {
    const { queue, processing, deadLetter } = this.options;
    for (;;) {
      const raw = await this.store.blockingClaim(queue, processing, this.blockSeconds);
      if (raw === null) return null;
      if (parseObject(raw) !== null) return raw;
      await deadLetter(raw, "malformed");
      await this.store.remove(processing, raw);
    }
  }

  /** Call after the handler succeeds. True when removed, false when already acked or reconciled. */
  async ack(item: string): Promise<boolean> {
    return (await this.store.remove(this.options.processing, item)) === 1;
  }

  /**
   * Call after the handler fails. Writes a NEW item with attempts + 1: requeued below maxAttempts,
   * dead-lettered at it. The two Redis calls are not atomic, so a crash between them re-runs the item.
   * The kit does not sleep; backoff belongs to the adopter's loop. `reason` is the adopter's to log:
   * the kit has no logger and does not store it in the item.
   */
  async fail(item: string, reason: string): Promise<FailOutcome> {
    const { queue, processing, maxAttempts, deadLetter } = this.options;
    const parsed = parseObject(item);
    if (parsed === null) {
      throw new Error(`DurableQueueClaim.fail: item is not a JSON object (handler failure: ${reason})`);
    }
    const attempts = attemptsOf(parsed) + 1;
    const next = JSON.stringify({ ...parsed, attempts });
    if (attempts < maxAttempts) {
      await this.store.push(queue, next);
      await this.store.remove(processing, item);
      return "retry";
    }
    await deadLetter(next, "max-attempts");
    await this.store.remove(processing, item);
    return "deadletter";
  }

  /** Boot reconcile: moves every item in processing back to the queue. Call before the first claimNext(). */
  reconcile(): Promise<number> {
    return this.store.requeueAll(this.options.processing, this.options.queue);
  }
}
