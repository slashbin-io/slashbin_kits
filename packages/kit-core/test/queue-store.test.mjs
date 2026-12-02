import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { DurableQueueClaim, RedisQueueStore } from "../dist/index.js";

// Loopback Redis: spawns a throwaway redis-server (REDIS_SERVER_BIN, else `redis-server` on PATH).
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

let server, client, blocking, store;

beforeAll(async () => {
  const port = await freePort();
  server = spawn(process.env.REDIS_SERVER_BIN ?? "redis-server", ["--port", String(port), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  const spawnFailed = new Promise((_, reject) => server.once("error", reject));
  const connect = () => new Redis({ port, host: "127.0.0.1", maxRetriesPerRequest: null });
  client = connect();
  blocking = connect();
  await Promise.race([client.ping(), spawnFailed]);
  store = new RedisQueueStore(client, blocking);
}, 30_000);

afterAll(async () => {
  client?.disconnect();
  blocking?.disconnect();
  server?.kill();
});

beforeEach(() => client.flushall());

describe("RedisQueueStore", () => {
  it("push is FIFO against blockingClaim and moves the item into processing", async () => {
    await store.push("q", "a");
    await store.push("q", "b");
    expect(await store.blockingClaim("q", "q:processing", 1)).toBe("a");
    expect(await client.lrange("q:processing", 0, -1)).toEqual(["a"]);
    expect(await client.lrange("q", 0, -1)).toEqual(["b"]);
  });

  it("blockingClaim returns null on timeout", async () => {
    expect(await store.blockingClaim("q", "q:processing", 1)).toBeNull();
  });

  it("remove returns 1 then 0", async () => {
    await client.lpush("q:processing", "a");
    expect(await store.remove("q:processing", "a")).toBe(1);
    expect(await store.remove("q:processing", "a")).toBe(0);
  });

  it("requeueAll moves every processing item back and returns the count", async () => {
    await client.lpush("q:processing", "a", "b");
    expect(await store.requeueAll("q:processing", "q")).toBe(2);
    expect(await client.llen("q:processing")).toBe(0);
    expect(await client.llen("q")).toBe(2);
    expect(await store.requeueAll("q:processing", "q")).toBe(0);
  });

  it("deadLetterPush puts the newest at the head", async () => {
    await store.deadLetterPush("dead", "old");
    await store.deadLetterPush("dead", "new");
    expect(await client.lrange("dead", 0, -1)).toEqual(["new", "old"]);
  });

  it("replayOldest replays the oldest dead letter with attempts reset to 0, atomically", async () => {
    await store.deadLetterPush("dead", JSON.stringify({ id: 1, attempts: 8 }));
    await store.deadLetterPush("dead", JSON.stringify({ id: 2, attempts: 8 }));
    const replayed = await store.replayOldest("dead", "q");
    expect(JSON.parse(replayed)).toEqual({ id: 1, attempts: 0 });
    expect(await client.lrange("q", 0, -1)).toEqual([replayed]);
    expect(await client.llen("dead")).toBe(1);
  });

  it("replayOldest returns null when the dead-letter list is empty", async () => {
    expect(await store.replayOldest("dead", "q")).toBeNull();
    expect(await client.llen("q")).toBe(0);
  });

  it("rejects a blocking client that is the shared client", () => {
    expect(() => new RedisQueueStore(client, client)).toThrow(/dedicated/);
  });
});

describe("DurableQueueClaim over RedisQueueStore", () => {
  it("survives a crash: an unacked claim is requeued by reconcile on the next boot", async () => {
    const claim = new DurableQueueClaim(store, {
      queue: "q", processing: "q:processing", maxAttempts: 3, blockSeconds: 1,
      deadLetter: (item) => store.deadLetterPush("dead", item),
    });
    await store.push("q", JSON.stringify({ id: 1 }));
    await claim.claimNext();
    expect(await client.llen("q")).toBe(0);
    expect(await claim.reconcile()).toBe(1);
    const again = await claim.claimNext();
    expect(await claim.ack(again)).toBe(true);
    expect(await client.llen("q:processing")).toBe(0);
  });
});
