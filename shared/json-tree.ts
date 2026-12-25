export type JsonNode =
  | { kind: "object"; entries: [string, JsonNode][] }
  | { kind: "array"; items: JsonNode[] }
  | { kind: "string"; value: string }
  | { kind: "number"; source: string }
  | { kind: "literal"; value: "true" | "false" | "null" };

export type JsonResult = { ok: true; node: JsonNode } | { ok: false; message: string; offset: number };

const maxDepth = 400;
const numberPattern = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const stringPattern = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;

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
    stringPattern.lastIndex = this.position;
    let match: RegExpExecArray | null;
    try {
      match = stringPattern.exec(this.text);
    } catch {
      this.fail("String is too long to read");
    }
    if (!match) this.fail("Invalid string");
    this.position += match[0].length;
    return JSON.parse(match[0]) as string;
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
