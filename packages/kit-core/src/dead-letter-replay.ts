import { isJsonObject, withAttempts } from "./item-text.js";
import type { QueueStore } from "./queue-store.js";

// Covers Redis-list dead letters only. A platform receiver's Postgres dead_letters table keeps its own
// reopen path; this command does not touch it.

export interface ReplayOptions {
  /** The live queue to replay into. */
  queue: string;
  /** The Redis dead-letter list, e.g. "taste_tester:forward:deadletter". */
  deadLetterKey: string;
  /** Integer >= 1. Default 1. */
  limit?: number;
  /** Default false. When true, reads the oldest `limit` items and writes nothing. */
  dryRun?: boolean;
}

export interface ReplayResult {
  /** Items replayed (or, on a dry run, items that would be). 0 when the dead-letter list is empty; not an error. */
  replayed: number;
  /** The item strings with attempts = 0, last_error kept; [] when replayed = 0. */
  items: string[];
}

/** Rejection of a replay that stopped part way; `replayed` lists the items already moved and still replayed. */
export class ReplayError extends Error {
  constructor(
    message: string,
    readonly replayed: string[],
    options: { cause: unknown },
  ) {
    super(message, options);
    this.name = "ReplayError";
  }
}

/**
 * Moves the oldest `limit` dead letters back to `queue`, one atomic `replayOldest` per item, resetting
 * `attempts` to 0 and keeping every other byte (including `last_error`). Stops early when the list is
 * empty. A dead letter that is not a JSON object is refused: the call rejects with a ReplayError, the
 * entry stays in place, and `replayed` carries the items already moved. A Redis failure rejects the same way.
 */
export async function replayDeadLetters(store: QueueStore, opts: ReplayOptions): Promise<ReplayResult> {
  const limit = opts.limit ?? 1;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`replayDeadLetters: limit must be an integer >= 1, got ${String(opts.limit)}`);
  }
  return opts.dryRun === true ? previewOldest(store, opts.deadLetterKey, limit) : moveOldest(store, opts, limit);
}

async function previewOldest(store: QueueStore, deadLetterKey: string, limit: number): Promise<ReplayResult> {
  const oldest = await store.peekOldest(deadLetterKey, limit);
  const items: string[] = [];
  for (const entry of oldest) {
    if (!isJsonObject(entry)) {
      throw new ReplayError(`replayDeadLetters: oldest entry of "${deadLetterKey}" is not a JSON object; left in place`, [], {
        cause: entry,
      });
    }
    items.push(withAttempts(entry, 0));
  }
  return { replayed: items.length, items };
}

async function moveOldest(store: QueueStore, opts: ReplayOptions, limit: number): Promise<ReplayResult> {
  const items: string[] = [];
  try {
    while (items.length < limit) {
      const item = await store.replayOldest(opts.deadLetterKey, opts.queue);
      if (item === null) break;
      items.push(item);
    }
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new ReplayError(`replayDeadLetters: stopped after ${items.length} item(s): ${reason}`, items, { cause });
  }
  return { replayed: items.length, items };
}
