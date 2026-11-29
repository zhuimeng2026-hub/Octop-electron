/**
 * Canonical hashing for a confirmed storyboard script.
 *
 * The server and the shell must agree on one hash for the same script, or
 * every render looks like "the plan changed". The Go shell used Go's
 * `json.Marshal` over a value decoded with `UseNumber`, which canonicalises in
 * two ways `JSON.stringify` does not:
 *
 * 1. Object keys are sorted (Go marshals maps in sorted key order).
 * 2. Numbers keep their original literal (`UseNumber` never rewrites `1.50`
 *    as `1.5`, and never loses precision on a large integer).
 *
 * `JSON.parse` throws both away, so this module keeps a token tree that
 * remembers how each number was written, and re-emits it in canonical form.
 *
 * The result is compared between two documents the *same* server produced (the
 * saved storyboard and the script inside the downloaded package), so the
 * escaping style only has to be self-consistent, not identical to Go's.
 */

import { createHash } from "node:crypto";

type Node =
  | { kind: "null" }
  | { kind: "bool"; value: boolean }
  | { kind: "number"; raw: string }
  | { kind: "string"; value: string }
  | { kind: "array"; items: Node[] }
  | { kind: "object"; entries: [string, Node][] };

class JsonReader {
  private pos = 0;
  private root: Node | null = null;
  private readonly text: string;
  /** Original byte span of each parsed value, so a field can be re-emitted. */
  private readonly spans = new WeakMap<Node, { start: number; end: number }>();

  constructor(text: string) {
    this.text = text;
  }

  parse(): Node {
    this.skipWhitespace();
    const node = this.readValue();
    this.skipWhitespace();
    if (this.pos !== this.text.length) throw new Error("trailing content after JSON value");
    this.root = node;
    return node;
  }

  /** Original text of a top-level object field's value, like Go's RawMessage. */
  rawField(key: string): string | null {
    const root = this.root ?? this.parse();
    if (root.kind !== "object") return null;
    const entry = root.entries.find(([name]) => name === key);
    if (!entry) return null;
    const span = this.spans.get(entry[1]);
    return span ? this.text.slice(span.start, span.end) : null;
  }

  private skipWhitespace(): void {
    while (this.pos < this.text.length) {
      const code = this.text.charCodeAt(this.pos);
      // space, tab, newline, carriage return
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
        this.pos++;
        continue;
      }
      return;
    }
  }

  private expect(char: string): void {
    if (this.text[this.pos] !== char) throw new Error(`expected ${char} at ${this.pos}`);
    this.pos++;
  }

  private readValue(): Node {
    const start = this.pos;
    let node: Node;
    const char = this.text[this.pos];
    if (char === "{") node = this.readObject();
    else if (char === "[") node = this.readArray();
    else if (char === '"') node = { kind: "string", value: this.readString() };
    else if (char === "t") node = this.readLiteral("true", { kind: "bool", value: true });
    else if (char === "f") node = this.readLiteral("false", { kind: "bool", value: false });
    else if (char === "n") node = this.readLiteral("null", { kind: "null" });
    else node = this.readNumber();
    this.spans.set(node, { start, end: this.pos });
    return node;
  }

  private readLiteral(word: string, node: Node): Node {
    if (this.text.slice(this.pos, this.pos + word.length) !== word) {
      throw new Error(`invalid literal at ${this.pos}`);
    }
    this.pos += word.length;
    return node;
  }

  private readNumber(): Node {
    const start = this.pos;
    if (this.text[this.pos] === "-") this.pos++;
    while (this.pos < this.text.length && /[0-9eE+.-]/.test(this.text[this.pos] as string)) {
      this.pos++;
    }
    const raw = this.text.slice(start, this.pos);
    if (!raw || !Number.isFinite(Number(raw))) throw new Error(`invalid number at ${start}`);
    return { kind: "number", raw };
  }

  private readString(): string {
    this.expect('"');
    let out = "";
    while (this.pos < this.text.length) {
      const char = this.text[this.pos] as string;
      if (char === '"') {
        this.pos++;
        return out;
      }
      if (char === "\\") {
        this.pos++;
        const escape = this.text[this.pos] as string;
        this.pos++;
        switch (escape) {
          case '"':
          case "\\":
          case "/":
            out += escape;
            break;
          case "b":
            out += "\b";
            break;
          case "f":
            out += "\f";
            break;
          case "n":
            out += "\n";
            break;
          case "r":
            out += "\r";
            break;
          case "t":
            out += "\t";
            break;
          case "u": {
            const hex = this.text.slice(this.pos, this.pos + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error(`invalid unicode escape at ${this.pos}`);
            this.pos += 4;
            out += String.fromCharCode(parseInt(hex, 16));
            break;
          }
          default:
            throw new Error(`invalid escape \\${escape} at ${this.pos}`);
        }
        continue;
      }
      out += char;
      this.pos++;
    }
    throw new Error("unterminated string");
  }

  private readArray(): Node {
    this.expect("[");
    const items: Node[] = [];
    this.skipWhitespace();
    if (this.text[this.pos] === "]") {
      this.pos++;
      return { kind: "array", items };
    }
    for (;;) {
      this.skipWhitespace();
      items.push(this.readValue());
      this.skipWhitespace();
      const char = this.text[this.pos];
      if (char === ",") {
        this.pos++;
        continue;
      }
      if (char === "]") {
        this.pos++;
        return { kind: "array", items };
      }
      throw new Error(`expected , or ] at ${this.pos}`);
    }
  }

  private readObject(): Node {
    this.expect("{");
    const entries: [string, Node][] = [];
    this.skipWhitespace();
    if (this.text[this.pos] === "}") {
      this.pos++;
      return { kind: "object", entries };
    }
    for (;;) {
      this.skipWhitespace();
      const key = this.readString();
      this.skipWhitespace();
      this.expect(":");
      this.skipWhitespace();
      entries.push([key, this.readValue()]);
      this.skipWhitespace();
      const char = this.text[this.pos];
      if (char === ",") {
        this.pos++;
        continue;
      }
      if (char === "}") {
        this.pos++;
        return { kind: "object", entries };
      }
      throw new Error(`expected , or } at ${this.pos}`);
    }
  }
}

/** Sort by UTF-8 bytes, the way Go orders map keys. */
function compareKeys(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function emit(node: Node): string {
  switch (node.kind) {
    case "null":
      return "null";
    case "bool":
      return node.value ? "true" : "false";
    case "number":
      return node.raw;
    case "string":
      return JSON.stringify(node.value);
    case "array":
      return `[${node.items.map(emit).join(",")}]`;
    case "object": {
      const entries = [...node.entries].sort((a, b) => compareKeys(a[0], b[0]));
      return `{${entries.map(([key, value]) => `${JSON.stringify(key)}:${emit(value)}`).join(",")}}`;
    }
  }
}

/**
 * SHA-256 of the canonical script, used to detect a changed plan.
 *
 * The server hashes the exact bytes it wrote into the package
 * (`script_sha256` in the manifest), and the shell compares the canonical form
 * of the saved storyboard against the canonical form of that file. The two
 * byte streams differ in whitespace, but they describe the same value, and
 * that is what the check is for.
 */
export function semanticScriptHash(raw: string | Buffer): string {
  const text = typeof raw === "string" ? raw : raw.toString("utf8");
  return createHash("sha256").update(emit(new JsonReader(text).parse()), "utf8").digest("hex");
}

/**
 * Hash the `script` field of a storyboard draft response, byte for byte.
 *
 * The Go shell decodes the response into `json.RawMessage` so the script's
 * number literals survive verbatim, then hashes that raw value. Parsing with
 * `JSON.parse` first would normalise `1.0` to `1` and break the equality check
 * against the package's script file. This function keeps the field's original
 * text, exactly as Go does.
 */
export function draftScriptHash(raw: string | Buffer): string {
  const text = typeof raw === "string" ? raw : raw.toString("utf8");
  const reader = new JsonReader(text);
  const scriptRaw = reader.rawField("script");
  if (scriptRaw === null) throw new Error("missing script field");
  return semanticScriptHash(scriptRaw);
}

/**
 * SHA-256 of the package's script file, byte for byte.
 *
 * The manifest stores the digest of the exact bytes the server wrote, so the
 * package check must use the raw file and not the canonical form.
 */
export function scriptFileHash(raw: Buffer): string {
  return createHash("sha256").update(raw).digest("hex");
}
