import { createHmac } from "node:crypto";

type Algorithm = "sha256" | "sha1" | "sha512";
type Encoding = "hex" | "base64";

const ALGORITHMS: readonly Algorithm[] = ["sha256", "sha1", "sha512"];
const ENCODINGS: readonly Encoding[] = ["hex", "base64"];

/** Every value comes from the project's Console signature settings; the signer never guesses one. */
export interface IngestSignerConfig {
  /** Non-empty. An empty or missing secret throws `missing-key`. */
  secret: string;
  /** The project's `signatureHeader`. Required: the gateway has no default. */
  headerName: string;
  /** The project's `signatureAlgorithm`. Defaults to "sha256", as the gateway does. */
  algorithm?: Algorithm;
  /** The project's `signatureEncoding`. Required: guessing it is a bare 401. */
  encoding: Encoding;
  /** The project's `signaturePrefix`, for example "sha256=". Defaults to "". */
  prefix?: string;
}

export interface SignedRequest {
  /** Exactly `{ [headerName]: prefix + digest }`. */
  headers: Record<string, string>;
  /** The same bytes passed in, never re-serialized: the gateway verifies the raw body. */
  body: Buffer;
}

export class IngestSignerError extends Error {
  constructor(readonly code: "missing-key" | "invalid-config", message: string) {
    super(message);
    this.name = "IngestSignerError";
  }
}

/** Signs the raw body of a POST to `/api/ingest/:projectId`. It never returns an unsigned request. */
export class IngestSigner {
  private readonly secret: string;
  private readonly headerName: string;
  private readonly algorithm: Algorithm;
  private readonly encoding: Encoding;
  private readonly prefix: string;

  constructor(cfg: IngestSignerConfig) {
    if (typeof cfg?.secret !== "string" || cfg.secret === "") {
      throw new IngestSignerError("missing-key", "No signing secret: set the project's signing key before sending to Slashbin.");
    }
    this.secret = cfg.secret;
    this.headerName = requireNonBlank(cfg.headerName, "headerName");
    this.encoding = requireOneOf(cfg.encoding, ENCODINGS, "encoding");
    this.algorithm = cfg.algorithm === undefined ? "sha256" : requireOneOf(cfg.algorithm, ALGORITHMS, "algorithm");
    this.prefix = cfg.prefix ?? "";
    if (typeof this.prefix !== "string") {
      throw new IngestSignerError("invalid-config", "prefix must be a string.");
    }
  }

  sign(rawBody: Buffer): SignedRequest {
    const digest = createHmac(this.algorithm, this.secret).update(rawBody).digest(this.encoding);
    return { headers: { [this.headerName]: this.prefix + digest }, body: rawBody };
  }
}

function requireNonBlank(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new IngestSignerError("invalid-config", `${name} is required: copy it from the project's Console signature settings.`);
  }
  return value;
}

function requireOneOf<T extends string>(value: unknown, allowed: readonly T[], name: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new IngestSignerError("invalid-config", `${name} must be one of ${allowed.join(", ")}; got ${JSON.stringify(value)}.`);
  }
  return value as T;
}
