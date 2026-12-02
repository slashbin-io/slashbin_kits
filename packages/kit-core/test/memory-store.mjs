// In-memory QueueStore written to the contract: items FIFO (push at head, claim at tail).
export function createMemoryStore() {
  const lists = new Map();
  const list = (key) => (lists.has(key) ? lists.get(key) : lists.set(key, []).get(key));
  return {
    list,
    push: async (q, i) => { list(q).unshift(i); },
    blockingClaim: async (q, p) => {
      const item = list(q).pop();
      if (item === undefined) return null;
      list(p).unshift(item);
      return item;
    },
    remove: async (p, i) => {
      const a = list(p);
      const at = a.indexOf(i);
      if (at < 0) return 0;
      a.splice(at, 1);
      return 1;
    },
    requeueAll: async (p, q) => {
      let n = 0;
      for (let x = list(p).pop(); x !== undefined; x = list(p).pop()) { list(q).unshift(x); n++; }
      return n;
    },
    deadLetterPush: async (k, i) => { list(k).unshift(i); },
    replayOldest: async () => null,
  };
}
