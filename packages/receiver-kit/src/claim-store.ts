// The only thing an adopter implements: the kit writes no table. Each adopter backs this
// with its own storage. Delivery is at-least-once, so tryClaim must be atomic.
export interface ClaimStore {
  /** Atomic. true = newly claimed; false = (source, eventId) already present. Rejects on a storage error; never returns false for one. */
  tryClaim(source: string, eventId: string): Promise<boolean>;
  /** Removes the claim. Resolves whether or not it was present. Rejects only on a storage error. */
  release(source: string, eventId: string): Promise<void>;
}
