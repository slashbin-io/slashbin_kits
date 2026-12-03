import type { Redis } from "ioredis";
import { isJsonObject, withAttempts } from "./item-text.js";

/** The Redis list operations DurableQueueClaim is allowed to use. Items are FIFO: push at head, claim at tail. */
export interface QueueStore {
  /** LPUSH queue item. Resolves after the write. */
  push(queue: string, item: string): Promise<void>;

  /** BLMOVE queue processing RIGHT LEFT. Returns the item, or null on timeout. */
  blockingClaim(queue: string, processing: string, timeoutSeconds: number): Promise<string | null>;

  /** LREM processing 1 item. Returns the number removed (0 or 1). */
  remove(processing: string, item: string): Promise<number>;

  /** LMOVE processing queue RIGHT LEFT until empty. Returns the count moved. */
  requeueAll(processing: string, queue: string): Promise<number>;

  /** LPUSH deadKey item. The OLDEST dead letter is at the tail. */
  deadLetterPush(deadKey: string, item: string): Promise<void>;

  /** LRANGE deadKey: up to `limit` entries, oldest first. Writes nothing. */
  peekOldest(deadKey: string, limit: number): Promise<string[]>;

  /**
   * Replays the OLDEST dead letter: sets its top-level attempts to 0 as text (every other byte unchanged),
   * then moves it with one Lua EVAL that checks the destination is a list and the entry is still the oldest.
   * Returns the replayed item string, or null when deadKey is empty. A dead letter that is not a JSON
   * object, or a destination that is not a list, rejects and leaves both keys untouched.
   */
  replayOldest(deadKey: string, queue: string): Promise<string | null>;
}

// ARGV[1] is the entry read from the tail, ARGV[2] its replacement. Returns 1 when moved, 0 when the tail
// changed since it was read. A non-list destination errors before anything is removed.
const REPLAY_OLDEST_LUA = `
local destination = redis.call('TYPE', KEYS[2])['ok']
if destination ~= 'list' and destination ~= 'none' then
  return redis.error_reply('replayOldest: destination is not a list')
end
if redis.call('LINDEX', KEYS[1], -1) ~= ARGV[1] then return 0 end
redis.call('RPOP', KEYS[1])
redis.call('LPUSH', KEYS[2], ARGV[2])
return 1
`;

const REPLAY_ATTEMPTS = 10;

/**
 * QueueStore over ioredis. Takes two connections: `client` for ordinary commands and `blockingClient`,
 * dedicated to BLMOVE so a blocked claim never stalls other commands.
 */
export class RedisQueueStore implements QueueStore {
  constructor(
    private readonly client: Redis,
    private readonly blockingClient: Redis,
  ) {
    if (client === blockingClient) {
      throw new Error("RedisQueueStore: blockingClient must be a dedicated connection, not the shared client");
    }
  }

  async push(queue: string, item: string): Promise<void> {
    await this.client.lpush(queue, item);
  }

  blockingClaim(queue: string, processing: string, timeoutSeconds: number): Promise<string | null> {
    return this.blockingClient.blmove(queue, processing, "RIGHT", "LEFT", timeoutSeconds);
  }

  remove(processing: string, item: string): Promise<number> {
    return this.client.lrem(processing, 1, item);
  }

  async requeueAll(processing: string, queue: string): Promise<number> {
    let moved = 0;
    while ((await this.client.lmove(processing, queue, "RIGHT", "LEFT")) !== null) {
      moved++;
    }
    return moved;
  }

  async deadLetterPush(deadKey: string, item: string): Promise<void> {
    await this.client.lpush(deadKey, item);
  }

  async peekOldest(deadKey: string, limit: number): Promise<string[]> {
    const tailFirst = await this.client.lrange(deadKey, -limit, -1);
    return tailFirst.reverse();
  }

  async replayOldest(deadKey: string, queue: string): Promise<string | null> {
    for (let attempt = 0; attempt < REPLAY_ATTEMPTS; attempt++) {
      const oldest = await this.client.lindex(deadKey, -1);
      if (oldest === null) return null;
      if (!isJsonObject(oldest)) {
        throw new Error(`RedisQueueStore.replayOldest: oldest entry of "${deadKey}" is not a JSON object; left in place`);
      }
      const replacement = withAttempts(oldest, 0);
      if ((await this.client.eval(REPLAY_OLDEST_LUA, 2, deadKey, queue, oldest, replacement)) === 1) return replacement;
    }
    throw new Error(`RedisQueueStore.replayOldest: "${deadKey}" kept changing under the replay; nothing moved`);
  }
}
