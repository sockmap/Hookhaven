import type { JsonNode } from "./json-tree.ts";
import { scalarText } from "./json-tree.ts";
import type { HeaderPair } from "./types.ts";

export interface LineChange {
  kind: "same" | "removed" | "added";
  text: string;
  leftLine: number | null;
  rightLine: number | null;
}

export interface ValueChange {
  kind: "removed" | "added" | "changed";
  path: string;
  left: string | null;
  right: string | null;
}

const maxEditDistance = 2000;

function backtrack(trace: Int32Array[], left: string[], right: string[], offset: number): LineChange[] {
  const changes: LineChange[] = [];
  let x = left.length;
  let y = right.length;
  for (let distance = trace.length - 1; distance >= 0; distance -= 1) {
    const frontier = trace[distance]!;
    const diagonal = x - y;
    const down =
      diagonal === -distance ||
      (diagonal !== distance && frontier[offset + diagonal - 1]! < frontier[offset + diagonal + 1]!);
    const previousDiagonal = down ? diagonal + 1 : diagonal - 1;
    const previousX = distance === 0 ? 0 : frontier[offset + previousDiagonal]!;
    const previousY = distance === 0 ? 0 : previousX - previousDiagonal;
    while (x > previousX && y > previousY) {
      changes.push({ kind: "same", text: left[x - 1]!, leftLine: x, rightLine: y });
      x -= 1;
      y -= 1;
    }
    if (distance === 0) break;
    if (down) changes.push({ kind: "added", text: right[y - 1]!, leftLine: null, rightLine: y });
    else changes.push({ kind: "removed", text: left[x - 1]!, leftLine: x, rightLine: null });
    x = previousX;
    y = previousY;
  }
  return changes.reverse();
}

export function diffLines(leftText: string, rightText: string): LineChange[] | null {
  const left = leftText.split("\n");
  const right = rightText.split("\n");
  const limit = Math.min(left.length + right.length, maxEditDistance);
  const offset = limit + 1;
  const frontier = new Int32Array(2 * limit + 3);
  const trace: Int32Array[] = [];
  for (let distance = 0; distance <= limit; distance += 1) {
    trace.push(frontier.slice());
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const down =
        diagonal === -distance ||
        (diagonal !== distance && frontier[offset + diagonal - 1]! < frontier[offset + diagonal + 1]!);
      let x = down ? frontier[offset + diagonal + 1]! : frontier[offset + diagonal - 1]! + 1;
      while (x < left.length && x - diagonal < right.length && left[x] === right[x - diagonal]) x += 1;
      frontier[offset + diagonal] = x;
      if (x >= left.length && x - diagonal >= right.length) return backtrack(trace, left, right, offset);
    }
  }
  return null;
}

function renderNode(node: JsonNode): string {
  const scalar = scalarText(node);
  if (scalar !== null) return scalar;
  if (node.kind === "object") return `{ ${node.entries.length} ${node.entries.length === 1 ? "key" : "keys"} }`;
  return node.kind === "array" ? `[ ${node.items.length} ${node.items.length === 1 ? "item" : "items"} ]` : "";
}

function childPath(path: string, key: string): string {
  return /^[A-Za-z_][\w-]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

function childrenOf(node: JsonNode, path: string): Map<string, JsonNode> {
  const children = new Map<string, JsonNode>();
  if (node.kind === "object") for (const [key, value] of node.entries) children.set(childPath(path, key), value);
  if (node.kind === "array") node.items.forEach((value, index) => children.set(`${path}[${index}]`, value));
  return children;
}

export function diffJson(left: JsonNode, right: JsonNode, path = "$"): ValueChange[] {
  const comparable = left.kind === right.kind && (left.kind === "object" || left.kind === "array");
  if (!comparable) {
    const before = renderNode(left);
    const after = renderNode(right);
    if (left.kind === right.kind && before === after) return [];
    return [{ kind: "changed", path, left: before, right: after }];
  }
  const leftChildren = childrenOf(left, path);
  const rightChildren = childrenOf(right, path);
  const changes: ValueChange[] = [];
  for (const [childKey, child] of leftChildren) {
    const other = rightChildren.get(childKey);
    if (other) for (const change of diffJson(child, other, childKey)) changes.push(change);
    else changes.push({ kind: "removed", path: childKey, left: renderNode(child), right: null });
  }
  for (const [childKey, child] of rightChildren) {
    if (!leftChildren.has(childKey)) {
      changes.push({ kind: "added", path: childKey, left: null, right: renderNode(child) });
    }
  }
  return changes;
}

function groupHeaders(headers: HeaderPair[]): Map<string, string> {
  const grouped = new Map<string, string[]>();
  for (const [name, value] of headers) {
    const key = name.toLowerCase();
    grouped.set(key, [...(grouped.get(key) ?? []), value]);
  }
  return new Map([...grouped].map(([name, values]) => [name, values.join("\n")]));
}

export function diffHeaders(left: HeaderPair[], right: HeaderPair[]): ValueChange[] {
  const before = groupHeaders(left);
  const after = groupHeaders(right);
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  return names.flatMap((name): ValueChange[] => {
    const leftValue = before.get(name) ?? null;
    const rightValue = after.get(name) ?? null;
    if (leftValue === rightValue) return [];
    const kind = leftValue === null ? "added" : rightValue === null ? "removed" : "changed";
    return [{ kind, path: name, left: leftValue, right: rightValue }];
  });
}
