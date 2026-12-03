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
    peekOldest: async (k, n) => list(k).slice(-n).reverse(),
    replayOldest: async (k, q) => {
      const oldest = list(k).at(-1);
      if (oldest === undefined) return null;
      let parsed;
      try { parsed = JSON.parse(oldest); } catch { parsed = null; }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not a JSON object");
      const replacement = oldest.replace(/"attempts":\d+/, '"attempts":0');
      list(k).pop();
      list(q).unshift(replacement);
      return replacement;
    },
  };
}
