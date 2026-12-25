export type BodyKind = "json" | "form" | "multipart" | "text" | "binary" | "empty";

const textTypes = /^(text\/|application\/(xml|javascript|x-ndjson|graphql|x-yaml|yaml|toml)|[^;]+\+xml)/i;

export function mediaType(contentType: string): string {
  return (contentType.split(";")[0] ?? "").trim().toLowerCase();
}

export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function looksBinary(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, 4096);
  for (const byte of sample) {
    if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13 && byte !== 12 && byte !== 27) return true;
  }
  return decodeUtf8(bytes) === null;
}

function startsLikeJson(bytes: Uint8Array): boolean {
  for (const byte of bytes.subarray(0, 64)) {
    if (byte === 32 || byte === 9 || byte === 10 || byte === 13) continue;
    return byte === 0x7b || byte === 0x5b;
  }
  return false;
}

export function detectBodyKind(contentType: string, bytes: Uint8Array): BodyKind {
  if (bytes.length === 0) return "empty";
  const type = mediaType(contentType);
  if (type === "multipart/form-data" || type.startsWith("multipart/")) return "multipart";
  if (type === "application/x-www-form-urlencoded") return "form";
  if (type === "application/json" || type.endsWith("+json")) return "json";
  if (looksBinary(bytes)) return "binary";
  if (startsLikeJson(bytes)) return "json";
  if (textTypes.test(type)) return "text";
  return "text";
}
