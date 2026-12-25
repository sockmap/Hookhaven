import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { decodeUtf8 } from "../shared/body-kind.ts";
import { parseJsonTree, serializeJson } from "../shared/json-tree.ts";
import type { SignatureScheme } from "../shared/providers.ts";
import type {
  Diagnosis,
  DiagnosisStep,
  HashAlgorithm,
  HeaderPair,
  SecretEncoding,
  SignatureEncoding,
  SignatureVerdict,
} from "../shared/types.ts";

export interface SignedMessage {
  headers: HeaderPair[];
  body: Buffer;
  receivedAt: number;
  truncated: boolean;
}

export interface VerificationContext {
  scheme: SignatureScheme | null;
  secrets: string[];
  toleranceSeconds: number;
  otherSecrets: { inboxName: string; secret: string }[];
}

interface ReadSignature {
  signatures: string[];
  timestamp: string | null;
  id: string | null;
  problem: { title: string; detail: string; missing: boolean } | null;
}

const algorithms: HashAlgorithm[] = ["sha256", "sha1", "sha512", "sha384"];
const digestBytes: Record<HashAlgorithm, number> = { sha1: 20, sha256: 32, sha384: 48, sha512: 64 };

export function headerValues(headers: HeaderPair[], name: string): string[] {
  const wanted = name.toLowerCase();
  return headers.filter(([key]) => key.toLowerCase() === wanted).map(([, value]) => value);
}

export function decodeSecret(secret: string, encoding: SecretEncoding): Buffer | null {
  if (encoding === "utf8") return Buffer.from(secret, "utf8");
  if (encoding === "hex") return /^(?:[0-9a-f]{2})+$/i.test(secret) ? Buffer.from(secret, "hex") : null;
  const encoded = encoding === "whsec" ? secret.replace(/^whsec_/, "") : secret;
  const wellFormed = /^[A-Za-z0-9+/]+={0,2}$/.test(encoded) && encoded.replace(/=+$/, "").length % 4 !== 1;
  return wellFormed ? Buffer.from(encoded, "base64") : null;
}

function buildMessage(template: string, body: Buffer, timestamp: string, id: string): Buffer {
  const pieces = template.split(/(\{body\}|\{timestamp\}|\{id\})/).map((piece) => {
    if (piece === "{body}") return body;
    if (piece === "{timestamp}") return Buffer.from(timestamp, "latin1");
    if (piece === "{id}") return Buffer.from(id, "latin1");
    return Buffer.from(piece, "utf8");
  });
  return Buffer.concat(pieces);
}

function digest(algorithm: HashAlgorithm, key: Buffer, message: Buffer): Buffer {
  return createHmac(algorithm, key).update(message).digest();
}

function sameText(left: string, right: string): boolean {
  const leftHash = createHash("sha256").update(left).digest();
  const rightHash = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftHash, rightHash);
}

function decodeSignature(text: string, encoding: SignatureEncoding): Buffer | null {
  if (encoding === "hex") return /^(?:[0-9a-f]{2})+$/i.test(text) ? Buffer.from(text, "hex") : null;
  return /^[A-Za-z0-9+/_-]+={0,2}$/.test(text) ? Buffer.from(text, "base64url") : null;
}

function readTimestamp(scheme: SignatureScheme, message: SignedMessage, pairs: [string, string][]): string | null {
  const source = scheme.timestamp;
  if (!source) return null;
  if (source.from === "header") return headerValues(message.headers, source.name)[0] ?? null;
  if (source.from === "signature-pair") return pairs.find(([key]) => key === source.name)?.[1] ?? null;
  const parsed = parseJsonTree(decodeUtf8(message.body) ?? "");
  if (!parsed.ok || parsed.node.kind !== "object") return null;
  const field = parsed.node.entries.findLast(([key]) => key === source.name)?.[1];
  return field?.kind === "number" ? field.source : null;
}

function readPairs(header: string): [string, string][] {
  return header.split(",").map((item) => {
    const separator = item.indexOf("=");
    return separator < 0 ? [item.trim(), ""] : [item.slice(0, separator).trim(), item.slice(separator + 1).trim()];
  });
}

function presentHeader(scheme: SignatureScheme, headers: HeaderPair[]): { name: string; values: string[] } {
  const primary = headerValues(headers, scheme.signatureHeader);
  if (primary.length > 0 || !scheme.alternateHeader) return { name: scheme.signatureHeader, values: primary };
  const alternate = headerValues(headers, scheme.alternateHeader);
  return alternate.length > 0
    ? { name: scheme.alternateHeader, values: alternate }
    : { name: scheme.signatureHeader, values: [] };
}

function readSignature(scheme: SignatureScheme, message: SignedMessage): ReadSignature {
  const { name, values } = presentHeader(scheme, message.headers);
  const id = scheme.idHeader ? (headerValues(message.headers, scheme.idHeader)[0] ?? null) : null;
  const refuse = (title: string, detail: string, missing = false): ReadSignature => ({
    signatures: [],
    timestamp: null,
    id,
    problem: { title, detail, missing },
  });
  if (values.length === 0) {
    const legacy = scheme.provider === "github" && headerValues(message.headers, "X-Hub-Signature").length > 0;
    const detail = legacy
      ? "Only the legacy SHA-1 header X-Hub-Signature arrived. GitHub sends both when a secret is set, so something removed the newer one."
      : `The request has no ${name} header. Either the sender has no signing secret configured, or something on the way removed the header.`;
    return refuse(`${name} is missing`, detail, true);
  }
  if (values.length > 1 && scheme.layout === "plain") {
    return refuse(`${name} was sent ${values.length} times`, "Receivers disagree about which copy counts, so this request is ambiguous.");
  }
  const header = values.join(scheme.layout === "list" ? " " : ",");
  const pairs = scheme.layout === "pairs" ? readPairs(header) : [];
  const timestamp = readTimestamp(scheme, message, pairs);
  let signatures: string[];
  if (scheme.layout === "pairs") {
    signatures = pairs.filter(([key]) => key === scheme.prefix).map(([, value]) => value);
    if (signatures.length === 0) return refuse("No v1 signature in the header", `${name} is present but has no ${scheme.prefix}= entry.`);
  } else if (scheme.layout === "list") {
    signatures = header
      .split(" ")
      .filter((item) => item.startsWith(scheme.prefix))
      .map((item) => item.slice(scheme.prefix.length));
    if (signatures.length === 0) {
      return refuse("No v1 signature in the header", `${name} is present but no entry starts with "${scheme.prefix}".`);
    }
  } else {
    if (!header.startsWith(scheme.prefix)) {
      return refuse(`${name} has the wrong prefix`, `The value should start with "${scheme.prefix}", but it starts with "${header.slice(0, 12)}".`);
    }
    signatures = [header.slice(scheme.prefix.length)];
  }
  const read: ReadSignature = { signatures, timestamp, id, problem: null };
  if (scheme.timestamp && scheme.template.includes("{timestamp}") && timestamp === null) {
    return { ...read, problem: { title: "The signed timestamp is missing", detail: `${scheme.timestamp.name} is part of the signed text, but the request does not carry it.`, missing: true } };
  }
  if (scheme.idHeader && scheme.template.includes("{id}") && id === null) {
    return { ...read, problem: { title: `${scheme.idHeader} is missing`, detail: "The message id is part of the signed text, but the request does not carry it.", missing: true } };
  }
  return read;
}

function messageFor(scheme: SignatureScheme, read: ReadSignature, body: Buffer): Buffer {
  return buildMessage(scheme.template, body, read.timestamp ?? "", read.id ?? "");
}

function findMatchingSecret(scheme: SignatureScheme, secrets: string[], read: ReadSignature, body: Buffer): number {
  const signed = messageFor(scheme, read, body);
  return secrets.findIndex((secret) => {
    const key = decodeSecret(secret, scheme.secretEncoding);
    if (!key) return false;
    const expected = digest(scheme.algorithm, key, signed).toString(scheme.encoding);
    return read.signatures.some((signature) => sameText(signature, expected));
  });
}

function ageSeconds(scheme: SignatureScheme, timestamp: string, receivedAt: number): number | null {
  if (!/^\d{1,16}$/.test(timestamp) || !scheme.timestamp) return null;
  const millis = scheme.timestamp.unit === "s" ? Number(timestamp) * 1000 : Number(timestamp);
  return (receivedAt - millis) / 1000;
}

export function describeDuration(seconds: number): string {
  const total = Math.round(Math.abs(seconds));
  const units: [string, number][] = [["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]];
  for (const [index, [name, size]] of units.entries()) {
    if (total < size && size > 1) continue;
    const count = Math.floor(total / size);
    const smaller = units[index + 1];
    const rest = smaller ? Math.floor((total % size) / smaller[1]) : 0;
    const lead = `${count} ${name}${count === 1 ? "" : "s"}`;
    return smaller && rest > 0 ? `${lead} ${rest} ${smaller[0]}${rest === 1 ? "" : "s"}` : lead;
  }
  return "0 seconds";
}

export function verdictFor(context: VerificationContext, message: SignedMessage): SignatureVerdict {
  const { scheme, secrets, toleranceSeconds } = context;
  if (!scheme || secrets.length === 0 || message.truncated) return "unchecked";
  const read = readSignature(scheme, message);
  if (read.problem) return read.problem.missing ? "missing" : "invalid";
  if (findMatchingSecret(scheme, secrets, read, message.body) < 0) return "invalid";
  if (!scheme.timestamp || toleranceSeconds === 0) return "valid";
  const age = read.timestamp === null ? null : ageSeconds(scheme, read.timestamp, message.receivedAt);
  return age !== null && Math.abs(age) <= toleranceSeconds ? "valid" : "stale";
}

interface Finding {
  title: string;
  detail: string;
}

function matchesAnyDigest(read: ReadSignature, expected: Buffer): boolean {
  return read.signatures.some((signature) =>
    (["hex", "base64"] as const).some((encoding) => {
      const bytes = decodeSignature(signature, encoding);
      return bytes !== null && bytes.length === expected.length && timingSafeEqual(bytes, expected);
    }),
  );
}

function findWritingDifference(scheme: SignatureScheme, secrets: string[], read: ReadSignature, body: Buffer): Finding | null {
  const layouts: { label: string; message: Buffer }[] = [{ label: "", message: messageFor(scheme, read, body) }];
  if (scheme.template !== "{body}") layouts.push({ label: "the body alone", message: body });
  for (const secret of secrets) {
    const key = decodeSecret(secret, scheme.secretEncoding);
    if (!key) continue;
    for (const layout of layouts) {
      for (const algorithm of algorithms) {
        if (!matchesAnyDigest(read, digest(algorithm, key, layout.message))) continue;
        if (layout.label) {
          return { title: "The sender signed different text", detail: `The secret is right, but the signature covers ${layout.label} instead of ${scheme.template}.` };
        }
        if (algorithm !== scheme.algorithm) {
          return { title: "The sender used another hash", detail: `The secret and body are right, but this is HMAC-${algorithm.toUpperCase()} and ${scheme.label} expects ${scheme.algorithm.toUpperCase()}.` };
        }
        return { title: "The digest is right but written differently", detail: `The secret and body are right. A strict receiver still rejects it, because it expects lowercase, standard ${scheme.encoding} text with the usual padding.` };
      }
    }
  }
  return null;
}

function secretVariants(secret: string): { value: Buffer | null; cause: string }[] {
  const variants: { value: Buffer | null; cause: string }[] = [];
  if (secret.trim() !== secret) {
    variants.push({ value: Buffer.from(secret.trim()), cause: "The secret saved here has spaces or a line break around it." });
  }
  variants.push({ value: Buffer.from(`${secret}\n`), cause: "The sender's secret ends with a line break that is not in the one saved here." });
  if (secret.startsWith("whsec_")) {
    variants.push({ value: Buffer.from(secret.slice(6)), cause: "The sender used the secret without its whsec_ prefix, as plain text." });
  }
  variants.push({ value: Buffer.from(secret), cause: "The sender used the secret as plain text instead of decoding it." });
  variants.push({ value: decodeSecret(secret, "whsec"), cause: "The sender decoded the secret from base64 before using it." });
  variants.push({ value: decodeSecret(secret, "hex"), cause: "The sender decoded the secret from hex before using it." });
  return variants;
}

function findSecretDifference(context: VerificationContext, scheme: SignatureScheme, read: ReadSignature, body: Buffer): Finding | null {
  const signed = messageFor(scheme, read, body);
  const matches = (key: Buffer | null) => key !== null && matchesAnyDigest(read, digest(scheme.algorithm, key, signed));
  for (const secret of context.secrets) {
    const found = secretVariants(secret).find(({ value }) => matches(value));
    if (found) return { title: "The secret differs in how it is written", detail: `${found.cause} The body is unchanged.` };
  }
  const owner = context.otherSecrets.find(({ secret }) => matches(decodeSecret(secret, scheme.secretEncoding)));
  if (!owner) return null;
  return { title: "Wrong secret", detail: `The request was signed with the secret saved for the inbox "${owner.inboxName}". The body is unchanged.` };
}

function bodyVariants(body: Buffer): { value: Buffer; change: string }[] {
  const variants: { value: Buffer; change: string }[] = [];
  const text = decodeUtf8(body);
  if (text === null) return variants;
  const add = (value: string, change: string) => {
    if (value !== text) variants.push({ value: Buffer.from(value, "utf8"), change });
  };
  add(text.replace(/\r?\n$/, ""), "a line break was added at the end");
  add(`${text}\n`, "a line break at the end was removed");
  add(text.replaceAll("\r\n", "\n"), "line endings were changed from LF to CRLF");
  add(text.replace(/\r?\n/g, "\r\n"), "line endings were changed from CRLF to LF");
  add(text.replace(/^\ufeff/, ""), "a byte order mark was added");
  add(text.trim(), "whitespace was added around it");
  const parsed = parseJsonTree(text.trim());
  if (!parsed.ok) return variants;
  const reformatted = "the JSON was parsed and written again with other spacing or escapes";
  const styles = [
    { indent: 0, itemSeparator: ",", keySeparator: ":" },
    { indent: 0, itemSeparator: ",", keySeparator: ":", escapeSlashes: true },
    { indent: 0, itemSeparator: ", ", keySeparator: ": " },
    { indent: 2, itemSeparator: ",", keySeparator: ": " },
    { indent: 4, itemSeparator: ",", keySeparator: ": " },
  ];
  for (const style of styles) add(serializeJson(parsed.node, style), reformatted);
  return variants;
}

function findBodyDifference(scheme: SignatureScheme, secrets: string[], read: ReadSignature, body: Buffer): Finding | null {
  for (const variant of bodyVariants(body)) {
    if (findMatchingSecret(scheme, secrets, read, variant.value) >= 0) {
      return { title: "The body changed on the way", detail: `The secret is right. The signature fits the body as it was before ${variant.change}.` };
    }
  }
  return null;
}

function readStripeHints(scheme: SignatureScheme, secrets: string[], message: SignedMessage): Finding | null {
  if (scheme.provider !== "stripe") return null;
  const pairs = readPairs(headerValues(message.headers, scheme.signatureHeader).join(","));
  const masked = pairs.find(([key]) => key === "secret")?.[1] ?? "";
  if (masked.includes("*") && masked.length <= 100) {
    const fits = secrets.some((secret) => secret.length === masked.length && secret.slice(-4) === masked.slice(-4));
    if (!fits) {
      return { title: "Probably the wrong secret", detail: `Stripe's header says the signing secret is ${masked.length} characters long and ends in ${masked.slice(-4)}. No secret saved here fits. This hint is not signed, so treat it as a clue.` };
    }
  }
  const payload = pairs.find(([key]) => key === "payload")?.[1]?.toLowerCase() ?? "";
  if (/^[0-9a-f]{8}$/.test(payload)) {
    const actual = createHash("sha256").update(message.body).digest("hex").slice(-8);
    if (actual !== payload) {
      return { title: "Probably a changed body", detail: `Stripe's header says the body's SHA-256 ends in ${payload}, but the received body's ends in ${actual}. This hint is not signed, so treat it as a clue.` };
    }
  }
  return null;
}

function timestampStep(scheme: SignatureScheme, read: ReadSignature, message: SignedMessage, tolerance: number, proven: boolean): DiagnosisStep {
  if (!scheme.timestamp) {
    return { outcome: "info", title: "No timestamp in this scheme", detail: `${scheme.label} does not sign a time, so an old request that is sent again looks exactly like a new one.` };
  }
  const age = read.timestamp === null ? null : ageSeconds(scheme, read.timestamp, message.receivedAt);
  if (age === null) {
    return { outcome: "fail", title: "The timestamp cannot be read", detail: `${scheme.timestamp.name} is ${read.timestamp === null ? "missing" : "not a whole number"}, so the age is unknown.` };
  }
  const distance = `${describeDuration(age)} ${age >= 0 ? "before" : "after"} it arrived`;
  const trust = proven ? "" : " The signature does not match, so this time could be forged.";
  if (tolerance === 0) return { outcome: "info", title: "Age is not checked", detail: `The request is dated ${distance}. The tolerance is set to 0.${trust}` };
  if (Math.abs(age) <= tolerance) return { outcome: "pass", title: "The timestamp is fresh", detail: `The request is dated ${distance}; up to ${describeDuration(tolerance)} is allowed.${trust}` };
  return { outcome: "fail", title: age > 0 ? "The timestamp is too old" : "The timestamp is in the future", detail: `The request is dated ${distance}; only ${describeDuration(tolerance)} is allowed. ${age > 0 ? "It was delayed or replayed, or a clock is wrong." : "One of the two clocks is wrong."}${trust}` };
}

function plain(verdict: SignatureVerdict, headline: string, steps: DiagnosisStep[] = []): Diagnosis {
  return { verdict, headline, certainty: "proven", steps, expected: null, received: [] };
}

function explainMismatch(context: VerificationContext, scheme: SignatureScheme, read: ReadSignature, message: SignedMessage): { finding: Finding; certainty: Diagnosis["certainty"] } {
  const size = digestBytes[scheme.algorithm];
  const wellFormed = read.signatures.some((signature) => decodeSignature(signature, scheme.encoding)?.length === size);
  const proven =
    findWritingDifference(scheme, context.secrets, read, message.body) ??
    findSecretDifference(context, scheme, read, message.body) ??
    findBodyDifference(scheme, context.secrets, read, message.body);
  if (proven) return { finding: proven, certainty: "proven" };
  if (!wellFormed) {
    return {
      finding: { title: "The signature is malformed", detail: `It should be ${size} bytes of ${scheme.encoding}. This value was cut off, or it is not a ${scheme.algorithm.toUpperCase()} signature.` },
      certainty: "proven",
    };
  }
  const hint = readStripeHints(scheme, context.secrets, message);
  if (hint) return { finding: hint, certainty: "indicated" };
  return {
    finding: { title: "Wrong secret or changed content", detail: "An HMAC only says that something differs, not what. Common spacing, line ending and secret mistakes were tried and none explains it. Compare the secret with the one at the sender first, then compare the body with the sender's log." },
    certainty: "undetermined",
  };
}

export function diagnose(context: VerificationContext, message: SignedMessage): Diagnosis {
  const { scheme, secrets, toleranceSeconds } = context;
  if (!scheme) return plain("unchecked", "No signature scheme is set for this inbox");
  if (secrets.length === 0) return plain("unchecked", `Add the ${scheme.label} signing secret to check this request`);
  if (message.truncated) return plain("unchecked", "The body went over the size limit and was cut, so its signature cannot be checked");
  const read = readSignature(scheme, message);
  if (read.problem) {
    return {
      ...plain(read.problem.missing ? "missing" : "invalid", read.problem.title, [{ outcome: "fail", title: read.problem.title, detail: read.problem.detail }]),
      received: read.signatures,
    };
  }
  const steps: DiagnosisStep[] = [
    { outcome: "pass", title: "The signature header is readable", detail: `${read.signatures.length} ${read.signatures.length === 1 ? "signature" : "signatures"} found in ${presentHeader(scheme, message.headers).name}.` },
  ];
  const firstKey = secrets.map((secret) => decodeSecret(secret, scheme.secretEncoding)).find((key) => key !== null);
  if (!firstKey) {
    const detail = scheme.secretEncoding === "whsec" ? "It should be whsec_ followed by base64 text." : `It is not valid ${scheme.secretEncoding} text.`;
    return { ...plain("invalid", "The saved secret cannot be decoded", [...steps, { outcome: "fail", title: "The saved secret cannot be decoded", detail }]), received: read.signatures };
  }
  const expected = digest(scheme.algorithm, firstKey, messageFor(scheme, read, message.body)).toString(scheme.encoding);
  const match = findMatchingSecret(scheme, secrets, read, message.body);
  if (match < 0) {
    const { finding, certainty } = explainMismatch(context, scheme, read, message);
    steps.push({ outcome: "fail", ...finding }, timestampStep(scheme, read, message, toleranceSeconds, false));
    return { verdict: "invalid", headline: finding.title, certainty, steps, expected, received: read.signatures };
  }
  steps.push({ outcome: "pass", title: "Secret and body are right", detail: secrets.length > 1 ? `Secret ${match + 1} of ${secrets.length} matches.` : `HMAC-${scheme.algorithm.toUpperCase()} over ${scheme.template} matches.` });
  const time = timestampStep(scheme, read, message, toleranceSeconds, true);
  steps.push(time);
  const verdict = time.outcome === "fail" ? "stale" : "valid";
  const headline = verdict === "valid" ? `Signed by the holder of the ${scheme.label} secret` : time.title;
  const matchedKey = decodeSecret(secrets[match]!, scheme.secretEncoding)!;
  return { verdict, headline, certainty: "proven", steps, expected: digest(scheme.algorithm, matchedKey, messageFor(scheme, read, message.body)).toString(scheme.encoding), received: read.signatures };
}

export function signHeaders(scheme: SignatureScheme, secret: string, headers: HeaderPair[], body: Buffer, now: number): HeaderPair[] {
  const key = decodeSecret(secret, scheme.secretEncoding);
  if (!key) throw new Error("The saved secret cannot be decoded, so the request cannot be signed.");
  const replaced = [scheme.signatureHeader, scheme.alternateHeader ?? ""];
  if (scheme.timestamp?.from === "header") replaced.push(scheme.timestamp.name);
  const dropped = new Set(replaced.map((name) => name.toLowerCase()));
  const kept = headers.filter(([name]) => !dropped.has(name.toLowerCase()));
  const timestamp = scheme.timestamp?.unit === "ms" ? String(now) : String(Math.floor(now / 1000));
  let id = "";
  if (scheme.idHeader) {
    const existing = headerValues(kept, scheme.idHeader)[0];
    id = existing ?? `msg_${randomUUID().replaceAll("-", "")}`;
    if (!existing) kept.push([scheme.idHeader, id]);
  }
  const signature = digest(scheme.algorithm, key, buildMessage(scheme.template, body, timestamp, id)).toString(scheme.encoding);
  if (scheme.timestamp?.from === "header") kept.push([scheme.timestamp.name, timestamp]);
  const { name } = presentHeader(scheme, headers);
  const value = scheme.layout === "pairs" ? `t=${timestamp},${scheme.prefix}=${signature}` : scheme.prefix + signature;
  return [...kept, [name, value]];
}
