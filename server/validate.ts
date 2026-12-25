import { validateHeaderName } from "node:http";
import { schemeFor } from "../shared/providers.ts";
import type { CustomScheme, ProviderId } from "../shared/types.ts";
import { decodeSecret } from "./signatures.ts";
import type { StoredVerification } from "./store.ts";

export class InvalidInput extends Error {}

const providers: ProviderId[] = ["none", "github", "stripe", "slack", "shopify", "standard", "linear", "custom"];

export function asFields(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new InvalidInput("Expected an object.");
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, maximum: number): string {
  if (typeof value !== "string") throw new InvalidInput(`${label} must be text.`);
  if (value.length > maximum) throw new InvalidInput(`${label} can be at most ${maximum} characters.`);
  return value;
}

function choice<T extends string>(value: unknown, label: string, options: readonly T[]): T {
  if (!options.includes(value as T)) throw new InvalidInput(`${label} must be one of: ${options.join(", ")}.`);
  return value as T;
}

function headerName(value: unknown, label: string, optional: boolean): string {
  const name = text(value, label, 200).trim();
  if (!name && optional) return "";
  try {
    validateHeaderName(name);
    return name;
  } catch {
    throw new InvalidInput(`${label} is not a valid header name.`);
  }
}

export function inboxName(value: unknown): string {
  const name = text(value, "The name", 60).trim();
  if (!name) throw new InvalidInput("Give the inbox a name.");
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new InvalidInput("The name cannot contain control characters.");
  return name;
}

function customScheme(value: unknown): CustomScheme {
  const fields = asFields(value);
  const timestampHeader = headerName(fields.timestampHeader, "The timestamp header", true);
  const idHeader = headerName(fields.idHeader, "The id header", true);
  const template = text(fields.template, "The signed text", 200);
  if (template.split("{body}").length !== 2) throw new InvalidInput("The signed text must contain {body} exactly once.");
  if (template.includes("{timestamp}") && !timestampHeader) throw new InvalidInput("The signed text uses {timestamp}, so name the timestamp header.");
  if (template.includes("{id}") && !idHeader) throw new InvalidInput("The signed text uses {id}, so name the id header.");
  return {
    algorithm: choice(fields.algorithm, "The hash", ["sha1", "sha256", "sha384", "sha512"] as const),
    encoding: choice(fields.encoding, "The encoding", ["hex", "base64", "base64url"] as const),
    signatureHeader: headerName(fields.signatureHeader, "The signature header", false),
    prefix: text(fields.prefix, "The prefix", 40),
    template,
    timestampHeader,
    timestampUnit: choice(fields.timestampUnit, "The timestamp unit", ["s", "ms"] as const),
    idHeader,
    secretEncoding: choice(fields.secretEncoding, "The secret format", ["utf8", "hex", "base64", "whsec"] as const),
  };
}

export function verificationSettings(value: unknown, current: StoredVerification): StoredVerification {
  const fields = asFields(value);
  const provider = choice(fields.provider, "The provider", providers);
  const custom = customScheme(fields.custom ?? current.custom);
  const secret = fields.secret === undefined ? null : text(fields.secret, "The secret", 1000);
  const secrets = secret === null ? current.secrets : secret === "" ? [] : [secret];
  const tolerance = fields.toleranceSeconds;
  if (typeof tolerance !== "number" || !Number.isInteger(tolerance) || tolerance < 0 || tolerance > 604_800) {
    throw new InvalidInput("The tolerance must be a whole number from 0 to 604800 seconds.");
  }
  const encoding = schemeFor(provider, custom)?.secretEncoding;
  if (encoding && secrets.some((entry) => decodeSecret(entry, encoding) === null)) {
    throw new InvalidInput(encoding === "whsec" ? "The secret must be whsec_ followed by base64 text." : `The secret is not valid ${encoding} text.`);
  }
  return { provider, custom, secrets, toleranceSeconds: tolerance };
}
