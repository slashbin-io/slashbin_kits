/**
 * Text-level access to the top-level `attempts` member of a queue item.
 *
 * The kit must change only `attempts`. Round-tripping an item through JSON.parse / JSON.stringify
 * rewrites caller numbers (9007199254740993 becomes ...992, 1e400 becomes null, -0 becomes 0), so the
 * item is edited as text: every byte outside the `attempts` value is carried over unchanged.
 */

interface Member {
  key: string;
  valueStart: number;
  valueEnd: number;
}

interface ScannedObject {
  members: Member[];
  /** Index just after the last member's value; where a new member is inserted. */
  insertAt: number;
}

const WHITESPACE = new Set([" ", "\t", "\n", "\r"]);

function skipWhitespace(raw: string, from: number): number {
  let at = from;
  while (at < raw.length && WHITESPACE.has(raw[at] as string)) at++;
  return at;
}

/** Index just after the string token that opens at `start` (a double quote). */
function endOfString(raw: string, start: number): number {
  let at = start + 1;
  while (raw[at] !== '"') at += raw[at] === "\\" ? 2 : 1;
  return at + 1;
}

/** Index just after the JSON value that starts at `start`. Input must already be valid JSON. */
function endOfValue(raw: string, start: number): number {
  const first = raw[start];
  if (first === '"') return endOfString(raw, start);
  if (first === "{" || first === "[") {
    let depth = 0;
    let at = start;
    do {
      const ch = raw[at];
      if (ch === '"') {
        at = endOfString(raw, at);
        continue;
      }
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") depth--;
      at++;
    } while (depth > 0);
    return at;
  }
  let at = start;
  while (at < raw.length && !WHITESPACE.has(raw[at] as string) && !",}]".includes(raw[at] as string)) at++;
  return at;
}

/** Scans the members of a JSON object string already validated by JSON.parse. */
function scanObject(raw: string): ScannedObject {
  const members: Member[] = [];
  let at = skipWhitespace(raw, 0) + 1; // past "{"
  let insertAt = at;
  for (;;) {
    at = skipWhitespace(raw, at);
    if (raw[at] === "}") return { members, insertAt };
    if (raw[at] === ",") {
      at++;
      continue;
    }
    const keyEnd = endOfString(raw, at);
    const key = JSON.parse(raw.slice(at, keyEnd)) as string;
    at = skipWhitespace(raw, keyEnd) + 1; // past ":"
    const valueStart = skipWhitespace(raw, at);
    const valueEnd = endOfValue(raw, valueStart);
    members.push({ key, valueStart, valueEnd });
    insertAt = valueEnd;
    at = valueEnd;
  }
}

/** The item's `attempts` as a non-negative integer, 0 when absent or not one. Last duplicate key wins, as in JSON.parse. */
export function readAttempts(raw: string): number {
  const found = scanObject(raw).members.filter((m) => m.key === "attempts");
  const last = found[found.length - 1];
  if (last === undefined) return 0;
  const value: unknown = JSON.parse(raw.slice(last.valueStart, last.valueEnd));
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

/** The item with every top-level member named `key` set to `valueText` (JSON text), or appended when absent; every other byte is unchanged. */
function withMember(raw: string, key: string, valueText: string): string {
  const { members, insertAt } = scanObject(raw);
  const existing = members.filter((m) => m.key === key);
  if (existing.length === 0) {
    const member = `${JSON.stringify(key)}:${valueText}`;
    return `${raw.slice(0, insertAt)}${members.length > 0 ? "," : ""}${member}${raw.slice(insertAt)}`;
  }
  let out = "";
  let from = 0;
  for (const m of existing) {
    out += raw.slice(from, m.valueStart) + valueText;
    from = m.valueEnd;
  }
  return out + raw.slice(from);
}

/** The item with its top-level `attempts` set to `attempts`; every other byte is unchanged. */
export function withAttempts(raw: string, attempts: number): string {
  return withMember(raw, "attempts", String(attempts));
}

/** The item with its top-level `last_error` set to `reason`; every other byte is unchanged. */
export function withLastError(raw: string, reason: string): string {
  return withMember(raw, "last_error", JSON.stringify(reason));
}

/** True when `raw` parses as a JSON object (not null, an array or a scalar). */
export function isJsonObject(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}
