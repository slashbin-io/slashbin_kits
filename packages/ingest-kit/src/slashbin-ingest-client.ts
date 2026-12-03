import type { IngestSigner } from "./ingest-signer.js";

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_TIMEOUT_MS = 30_000;
/** The wait before attempt 2, 3, 4 when the gateway sends no usable `Retry-After`. */
const BACKOFF_LADDER_MS = [1000, 2000, 4000] as const;

export interface SlashbinIngestClientOptions {
  /** No trailing slash. The request URL is `${baseUrl}/api/ingest/${projectId}`. */
  baseUrl: string;
  /** Non-empty. URL-encoded in the path. */
  projectId: string;
  /** Every send is signed through it; there is no unsigned path. */
  signer: IngestSigner;
  /** Integer >= 1. Defaults to 3. */
  maxAttempts?: number;
  /** Per-attempt timeout. Defaults to 30000. */
  timeoutMs?: number;
  /** Injectable for tests. */
  fetch?: typeof fetch;
}

export type SendResult =
  /** `status` is 2xx. */
  | { ok: true; status: number; attempts: number }
  /** `status` null means a network error or timeout. `error` is a short message, never a header value or key. */
  | { ok: false; status: number | null; retryable: boolean; attempts: number; error: string };

type Attempt =
  | { kind: "success"; status: number }
  | { kind: "retry"; status: number | null; error: string; retryAfterMs: number | null }
  | { kind: "refused"; status: number; error: string };

/**
 * The one outbound client from your ingest service into Slashbin. It holds no state and touches no
 * queue: the caller's claim owns the item and acts on the returned `SendResult`.
 */
export class SlashbinIngestClient {
  private readonly url: string;
  private readonly signer: IngestSigner;
  private readonly maxAttempts: number;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(opts: SlashbinIngestClientOptions) {
    if (typeof opts?.baseUrl !== "string" || opts.baseUrl.trim() === "") {
      throw new TypeError("baseUrl is required.");
    }
    if (typeof opts.projectId !== "string" || opts.projectId.trim() === "") {
      throw new TypeError("projectId is required.");
    }
    if (opts.signer === undefined || opts.signer === null) {
      throw new TypeError("signer is required: every send into Slashbin is signed.");
    }
    this.maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    if (!Number.isInteger(this.maxAttempts) || this.maxAttempts < 1) {
      throw new TypeError("maxAttempts must be an integer >= 1.");
    }
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new TypeError("timeoutMs must be a positive number.");
    }
    this.url = `${opts.baseUrl}/api/ingest/${encodeURIComponent(opts.projectId)}`;
    this.signer = opts.signer;
    this.fetchFn = opts.fetch ?? fetch;
  }

  /**
   * Posts the same bytes, with the same signature, on every attempt. Retries a network error, a
   * timeout, 429 and 5xx; any other 4xx stops at once. Never throws for an HTTP or network outcome.
   */
  async send(rawBody: Buffer): Promise<SendResult> {
    const request = this.signer.sign(rawBody);
    const headers = { "content-type": "application/json", ...request.headers };

    let last: Attempt & { kind: "retry" } = { kind: "retry", status: null, error: "no attempt made", retryAfterMs: null };
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      const outcome = await this.post(headers, request.body);
      if (outcome.kind === "success") return { ok: true, status: outcome.status, attempts: attempt };
      if (outcome.kind === "refused") {
        return { ok: false, status: outcome.status, retryable: false, attempts: attempt, error: outcome.error };
      }
      last = outcome;
      if (attempt < this.maxAttempts) await sleep(outcome.retryAfterMs ?? backoffMs(attempt));
    }
    return { ok: false, status: last.status, retryable: true, attempts: this.maxAttempts, error: last.error };
  }

  private async post(headers: Record<string, string>, body: Buffer): Promise<Attempt> {
    let response: Response;
    // Buffer is a valid fetch body at runtime; the DOM lib's BodyInit just does not list it.
    try {
      response = await this.fetchFn(this.url, { method: "POST", headers, body: body as BodyInit, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      return { kind: "retry", status: null, error: timedOut ? "request timed out" : "network error", retryAfterMs: null };
    }
    // The body is never read into the result (a gateway error body may echo what we sent), only released.
    void response.body?.cancel().catch(() => undefined);

    const { status } = response;
    if (status >= 200 && status < 300) return { kind: "success", status };
    const error = `gateway responded ${status}`;
    if (status === 429 || status >= 500) {
      return { kind: "retry", status, error, retryAfterMs: parseRetryAfterMs(response.headers.get("retry-after")) };
    }
    return { kind: "refused", status, error };
  }
}

/** An integer count of seconds only; an HTTP date or anything else falls back to the ladder. */
function parseRetryAfterMs(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value.trim())) return null;
  return Number(value.trim()) * 1000;
}

function backoffMs(failedAttempt: number): number {
  return BACKOFF_LADDER_MS[Math.min(failedAttempt, BACKOFF_LADDER_MS.length) - 1]!;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
