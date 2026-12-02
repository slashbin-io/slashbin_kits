import type { Redis } from "ioredis";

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

  /**
   * Replays the OLDEST dead letter atomically (one Lua EVAL): RPOP deadKey, set attempts = 0, LPUSH queue.
   * Returns the replayed item string, or null when deadKey is empty.
   */
  replayOldest(deadKey: string, queue: string): Promise<string | null>;
}

// Redis cjson cannot tell an empty array from an empty object, so an empty array field in a replayed
// item comes back as {}. Adopter items that carry empty arrays must tolerate that after a replay.
const REPLAY_OLDEST_LUA = `
local raw = redis.call('RPOP', KEYS[1])
if not raw then return false end
local item = cjson.decode(raw)
item['attempts'] = 0
local encoded = cjson.encode(item)
redis.call('LPUSH', KEYS[2], encoded)
return encoded
`;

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

  async replayOldest(deadKey: string, queue: string): Promise<string | null> {
    const replayed = await this.client.eval(REPLAY_OLDEST_LUA, 2, deadKey, queue);
    return typeof replayed === "string" ? replayed : null;
  }
}
