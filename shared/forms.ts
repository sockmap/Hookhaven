import type { HeaderPair } from "./types.ts";

export interface MultipartPart {
  headers: HeaderPair[];
  name: string | null;
  filename: string | null;
  contentType: string;
  content: Uint8Array;
}

export type MultipartResult =
  | { ok: true; parts: MultipartPart[]; complete: boolean }
  | { ok: false; message: string };

const maxParts = 1000;

function decodeComponent(text: string): string {
  const spaced = text.replaceAll("+", " ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

export function parseFormPairs(text: string): HeaderPair[] {
  return text
    .split("&")
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      const separator = segment.indexOf("=");
      if (separator < 0) return [decodeComponent(segment), ""];
      return [decodeComponent(segment.slice(0, separator)), decodeComponent(segment.slice(separator + 1))];
    });
}

export function headerParameter(value: string, parameter: string): string | null {
  const pattern = /;\s*([^=;\s]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]*))/g;
  for (const match of value.matchAll(pattern)) {
    if (match[1]?.toLowerCase() !== parameter) continue;
    return match[2] !== undefined ? match[2].replace(/\\(["\\])/g, "$1") : (match[3] ?? "");
  }
  return null;
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from: number): number {
  const first = needle[0];
  if (first === undefined) return -1;
  let candidate = haystack.indexOf(first, from);
  while (candidate >= 0 && candidate + needle.length <= haystack.length) {
    let offset = 1;
    while (offset < needle.length && haystack[candidate + offset] === needle[offset]) offset += 1;
    if (offset === needle.length) return candidate;
    candidate = haystack.indexOf(first, candidate + 1);
  }
  return -1;
}

function readPart(section: Uint8Array): MultipartPart {
  const encoder = new TextEncoder();
  const startsWithBlankLine = section[0] === 13 && section[1] === 10;
  const split = startsWithBlankLine ? 0 : indexOfBytes(section, encoder.encode("\r\n\r\n"), 0);
  const headerBytes = split < 0 ? section : section.subarray(0, split);
  const contentStart = startsWithBlankLine ? 2 : split + 4;
  const content = split < 0 ? new Uint8Array() : section.subarray(contentStart);
  const headers = new TextDecoder()
    .decode(headerBytes)
    .split("\r\n")
    .filter((line) => line.includes(":"))
    .map((line): HeaderPair => {
      const separator = line.indexOf(":");
      return [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
    });
  const find = (name: string) => headers.find(([key]) => key.toLowerCase() === name)?.[1] ?? "";
  const disposition = find("content-disposition");
  return {
    headers,
    name: headerParameter(disposition, "name"),
    filename: headerParameter(disposition, "filename"),
    contentType: find("content-type"),
    content,
  };
}

function delimiterEnd(bytes: Uint8Array, position: number): { closing: boolean; next: number } | null {
  if (bytes[position] === 45 && bytes[position + 1] === 45) return { closing: true, next: position + 2 };
  let cursor = position;
  while (bytes[cursor] === 32 || bytes[cursor] === 9) cursor += 1;
  if (bytes[cursor] === 13 && bytes[cursor + 1] === 10) return { closing: false, next: cursor + 2 };
  return null;
}

export function parseMultipart(contentType: string, bytes: Uint8Array): MultipartResult {
  const boundary = headerParameter(contentType, "boundary");
  if (!boundary) return { ok: false, message: "The Content-Type header has no boundary parameter." };
  if (boundary.length > 200) return { ok: false, message: "The boundary is longer than any sender should use." };
  const delimiter = new TextEncoder().encode(`--${boundary}`);
  const lineDelimiter = new TextEncoder().encode(`\r\n--${boundary}`);
  const parts: MultipartPart[] = [];
  let start = -1;
  let search = 0;
  const opening = indexOfBytes(bytes, delimiter, 0);
  if (opening < 0) return { ok: false, message: "The boundary from the Content-Type header never appears in the body." };
  const first = delimiterEnd(bytes, opening + delimiter.length);
  if (!first) return { ok: false, message: "The opening boundary is not followed by a line break." };
  if (first.closing) return { ok: true, parts, complete: true };
  start = first.next;
  search = Math.max(0, first.next - 2);
  while (parts.length < maxParts) {
    const found = indexOfBytes(bytes, lineDelimiter, search);
    if (found < 0) {
      parts.push(readPart(bytes.subarray(start)));
      return { ok: true, parts, complete: false };
    }
    const end = delimiterEnd(bytes, found + lineDelimiter.length);
    if (!end) {
      search = found + 1;
      continue;
    }
    parts.push(readPart(bytes.subarray(start, Math.max(start, found))));
    if (end.closing) return { ok: true, parts, complete: true };
    start = end.next;
    search = Math.max(0, end.next - 2);
  }
  return { ok: false, message: `More than ${maxParts} parts; use the hex view instead.` };
}
