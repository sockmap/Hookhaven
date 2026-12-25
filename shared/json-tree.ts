export type JsonNode =
  | { kind: "object"; entries: [string, JsonNode][] }
  | { kind: "array"; items: JsonNode[] }
  | { kind: "string"; value: string }
  | { kind: "number"; source: string }
  | { kind: "literal"; value: "true" | "false" | "null" };

export type JsonResult = { ok: true; node: JsonNode } | { ok: false; message: string; offset: number };

const maxDepth = 400;
const numberPattern = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

class JsonSyntaxProblem extends Error {
  readonly offset: number;
  constructor(message: string, offset: number) {
    super(message);
    this.offset = offset;
  }
}

class Reader {
  private readonly text: string;
  private position = 0;

  constructor(text: string) {
    this.text = text;
  }

  readDocument(): JsonNode {
    this.skipSpace();
    const node = this.readValue(0);
    this.skipSpace();
    if (this.position < this.text.length) this.fail("Unexpected content after the JSON value");
    return node;
  }

  private fail(message: string): never {
    throw new JsonSyntaxProblem(message, this.position);
  }

  private skipSpace(): void {
    while (" \t\n\r".includes(this.text[this.position] ?? "x")) this.position += 1;
  }

  private take(character: string): boolean {
    if (this.text[this.position] !== character) return false;
    this.position += 1;
    return true;
  }

  private readValue(depth: number): JsonNode {
    if (depth > maxDepth) this.fail(`Nested deeper than ${maxDepth} levels`);
    const character = this.text[this.position];
    if (character === undefined) this.fail("The document ends too early");
    if (character === "{") return this.readObject(depth);
    if (character === "[") return this.readArray(depth);
    if (character === '"') return { kind: "string", value: this.readString() };
    for (const literal of ["true", "false", "null"] as const) {
      if (this.text.startsWith(literal, this.position)) {
        this.position += literal.length;
        return { kind: "literal", value: literal };
      }
    }
    numberPattern.lastIndex = this.position;
    const match = numberPattern.exec(this.text);
    if (!match) this.fail("Unexpected character");
    this.position += match[0].length;
    return { kind: "number", source: match[0] };
  }

  private readString(): string {
    let end = this.position + 1;
    for (;;) {
      end = this.text.indexOf('"', end);
      if (end < 0) this.fail("Invalid string");
      let backslashes = 0;
      while (this.text[end - 1 - backslashes] === "\\") backslashes += 1;
      end += 1;
      if (backslashes % 2 === 0) break;
    }
    try {
      const value = JSON.parse(this.text.slice(this.position, end)) as string;
      this.position = end;
      return value;
    } catch {
      this.fail("Invalid string");
    }
  }

  private readObject(depth: number): JsonNode {
    this.position += 1;
    const entries: [string, JsonNode][] = [];
    this.skipSpace();
    if (this.take("}")) return { kind: "object", entries };
    for (;;) {
      this.skipSpace();
      if (this.text[this.position] !== '"') this.fail("Expected a property name");
      const key = this.readString();
      this.skipSpace();
      if (!this.take(":")) this.fail("Expected a colon");
      this.skipSpace();
      entries.push([key, this.readValue(depth + 1)]);
      this.skipSpace();
      if (this.take("}")) return { kind: "object", entries };
      if (!this.take(",")) this.fail("Expected a comma or closing brace");
    }
  }

  private readArray(depth: number): JsonNode {
    this.position += 1;
    const items: JsonNode[] = [];
    this.skipSpace();
    if (this.take("]")) return { kind: "array", items };
    for (;;) {
      this.skipSpace();
      items.push(this.readValue(depth + 1));
      this.skipSpace();
      if (this.take("]")) return { kind: "array", items };
      if (!this.take(",")) this.fail("Expected a comma or closing bracket");
    }
  }
}

export function parseJsonTree(text: string): JsonResult {
  try {
    return { ok: true, node: new Reader(text).readDocument() };
  } catch (error) {
    if (error instanceof JsonSyntaxProblem) return { ok: false, message: error.message, offset: error.offset };
    throw error;
  }
}

export function scalarText(node: JsonNode): string | null {
  if (node.kind === "string") return JSON.stringify(node.value);
  if (node.kind === "number") return node.source;
  if (node.kind === "literal") return node.value;
  return null;
}

export interface JsonStyle {
  indent: number;
  itemSeparator: string;
  keySeparator: string;
  escapeSlashes?: boolean;
}

export function serializeJson(node: JsonNode, style: JsonStyle, level = 0): string {
  const scalar = scalarText(node);
  if (scalar !== null) return style.escapeSlashes ? scalar.replaceAll("/", "\\/") : scalar;
  const isObject = node.kind === "object";
  const parts = isObject
    ? node.entries.map(
        ([key, value]) =>
          serializeJson({ kind: "string", value: key }, style) + style.keySeparator + serializeJson(value, style, level + 1),
      )
    : node.kind === "array"
      ? node.items.map((item) => serializeJson(item, style, level + 1))
      : [];
  const [open, close] = isObject ? ["{", "}"] : ["[", "]"];
  if (parts.length === 0) return open + close;
  if (style.indent === 0) return open + parts.join(style.itemSeparator) + close;
  const inner = " ".repeat(style.indent * (level + 1));
  const outer = " ".repeat(style.indent * level);
  return `${open}\n${inner}${parts.join(`,\n${inner}`)}\n${outer}${close}`;
}
