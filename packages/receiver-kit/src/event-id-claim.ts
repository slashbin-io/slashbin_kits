import type { ClaimStore } from "./claim-store.js";
import type { IncomingHeaders } from "./receiver-signature-verifier.js";

// ID sources match Slashbin's delivery:
//   body   slashbin_job_id   (the signed envelope, so it wins)
//   header x-slashbin-job-id
const BODY_FIELD = "slashbin_job_id";
const HEADER_NAME = "x-slashbin-job-id";

export interface EventIdClaimOptions {
  /** The source slug, e.g. "shopify"; part of the claim key. */
  source: string;
}

export type ClaimOutcome =
  | { kind: "claimed"; eventId: string } // first sighting: enqueue, then release() on enqueue failure
  | { kind: "duplicate"; eventId: string } // already claimed: do not enqueue; respond 202
  | { kind: "refused"; reason: "missing-event-id" }; // respond 400 { "error": "Missing event id" }; never stored

export class EventIdClaim {
  constructor(
    private readonly store: ClaimStore,
    private readonly opts: EventIdClaimOptions,
  ) {}

  // Pure; no store call. A non-blank ID is returned exactly as sent: trimming could merge two jobs.
  extract(body: unknown, headers: IncomingHeaders): string | null {
    const fromBody = isRecord(body) ? body[BODY_FIELD] : undefined;
    const fromHeader = headers[HEADER_NAME];
    return nonBlank(fromBody) ?? nonBlank(Array.isArray(fromHeader) ? fromHeader[0] : fromHeader);
  }

  // A ClaimStore rejection rejects this promise; it is never reported as a duplicate, so the
  // caller returns 500 and the sender retries.
  async claim(body: unknown, headers: IncomingHeaders): Promise<ClaimOutcome> {
    const eventId = this.extract(body, headers);
    if (eventId === null) return { kind: "refused", reason: "missing-event-id" };
    const claimed = await this.store.tryClaim(this.opts.source, eventId);
    return { kind: claimed ? "claimed" : "duplicate", eventId };
  }

  // Idempotent. Resolves when the claim is absent.
  release(eventId: string): Promise<void> {
    return this.store.release(this.opts.source, eventId);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function nonBlank(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}
