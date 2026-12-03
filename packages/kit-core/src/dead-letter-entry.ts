import { isJsonObject, withLastError } from "./item-text.js";
import type { DeadLetterReason } from "./durable-queue-claim.js";

/**
 * The text to store in a dead-letter list for `item`. Built for the adopter's `deadLetter` sink.
 *
 * A JSON object keeps every byte it had; only its top-level `last_error` is set to `reason`, so
 * `replayDeadLetters` can move it back unchanged. Anything else (invalid JSON, or valid JSON that is
 * not an object) is stored as the JSON array `[reason, item]`: `item` is the exact original text, read
 * back with `JSON.parse(entry)[1]`, and replay and preview refuse the entry and leave it in place.
 * Never throws.
 */
export function deadLetterEntry(item: string, reason: DeadLetterReason): string {
  return isJsonObject(item) ? withLastError(item, reason) : JSON.stringify([reason, item]);
}
