import type { ClaimStore } from "./claim-store.js";

// Test double with the same semantics as a real ClaimStore. Not durable: a restart forgets every claim.
export class InMemoryClaimStore implements ClaimStore {
  private readonly claims = new Set<string>();

  async tryClaim(source: string, eventId: string): Promise<boolean> {
    const key = claimKey(source, eventId);
    if (this.claims.has(key)) return false;
    this.claims.add(key);
    return true;
  }

  async release(source: string, eventId: string): Promise<void> {
    this.claims.delete(claimKey(source, eventId));
  }
}

// JSON keeps (source, eventId) pairs distinct whatever characters either part holds.
function claimKey(source: string, eventId: string): string {
  return JSON.stringify([source, eventId]);
}
