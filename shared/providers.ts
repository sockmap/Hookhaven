import type { CustomScheme, HashAlgorithm, ProviderId, SecretEncoding, SignatureEncoding } from "./types.ts";

export type TimestampSource =
  | { from: "header"; name: string; unit: "s" | "ms" }
  | { from: "signature-pair"; name: string; unit: "s" | "ms" }
  | { from: "json-body"; name: string; unit: "s" | "ms" };

export interface SignatureScheme {
  provider: ProviderId;
  label: string;
  algorithm: HashAlgorithm;
  encoding: SignatureEncoding;
  signatureHeader: string;
  alternateHeader: string | null;
  layout: "plain" | "pairs" | "list";
  prefix: string;
  template: string;
  timestamp: TimestampSource | null;
  idHeader: string | null;
  secretEncoding: SecretEncoding;
  defaultTolerance: number;
  documentation: string | null;
  summary: string;
}

export const builtInSchemes: Record<Exclude<ProviderId, "none" | "custom">, SignatureScheme> = {
  github: {
    provider: "github",
    label: "GitHub",
    algorithm: "sha256",
    encoding: "hex",
    signatureHeader: "X-Hub-Signature-256",
    alternateHeader: null,
    layout: "plain",
    prefix: "sha256=",
    template: "{body}",
    timestamp: null,
    idHeader: null,
    secretEncoding: "utf8",
    defaultTolerance: 0,
    documentation: "https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries",
    summary: "HMAC-SHA256 of the raw body, hex, after sha256=. There is no timestamp, so age cannot be checked.",
  },
  stripe: {
    provider: "stripe",
    label: "Stripe",
    algorithm: "sha256",
    encoding: "hex",
    signatureHeader: "Stripe-Signature",
    alternateHeader: null,
    layout: "pairs",
    prefix: "v1",
    template: "{timestamp}.{body}",
    timestamp: { from: "signature-pair", name: "t", unit: "s" },
    idHeader: null,
    secretEncoding: "utf8",
    defaultTolerance: 300,
    documentation: "https://docs.stripe.com/webhooks/signature",
    summary: "HMAC-SHA256 of timestamp.body, hex, in the v1 entries. The whole whsec_ string is the key.",
  },
  slack: {
    provider: "slack",
    label: "Slack",
    algorithm: "sha256",
    encoding: "hex",
    signatureHeader: "X-Slack-Signature",
    alternateHeader: null,
    layout: "plain",
    prefix: "v0=",
    template: "v0:{timestamp}:{body}",
    timestamp: { from: "header", name: "X-Slack-Request-Timestamp", unit: "s" },
    idHeader: null,
    secretEncoding: "utf8",
    defaultTolerance: 300,
    documentation: "https://docs.slack.dev/authentication/verifying-requests-from-slack/",
    summary: "HMAC-SHA256 of v0:timestamp:body, hex, after v0=.",
  },
  shopify: {
    provider: "shopify",
    label: "Shopify",
    algorithm: "sha256",
    encoding: "base64",
    signatureHeader: "X-Shopify-Hmac-Sha256",
    alternateHeader: "Shopify-Hmac-Sha256",
    layout: "plain",
    prefix: "",
    template: "{body}",
    timestamp: null,
    idHeader: null,
    secretEncoding: "utf8",
    defaultTolerance: 0,
    documentation: "https://shopify.dev/docs/apps/build/webhooks/verify-deliveries",
    summary: "HMAC-SHA256 of the raw body, base64, keyed with the app's client secret. There is no timestamp.",
  },
  standard: {
    provider: "standard",
    label: "Standard Webhooks",
    algorithm: "sha256",
    encoding: "base64",
    signatureHeader: "webhook-signature",
    alternateHeader: null,
    layout: "list",
    prefix: "v1,",
    template: "{id}.{timestamp}.{body}",
    timestamp: { from: "header", name: "webhook-timestamp", unit: "s" },
    idHeader: "webhook-id",
    secretEncoding: "whsec",
    defaultTolerance: 300,
    documentation: "https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md",
    summary: "HMAC-SHA256 of id.timestamp.body, base64, after v1. The key is the base64 text after whsec_, decoded.",
  },
  linear: {
    provider: "linear",
    label: "Linear",
    algorithm: "sha256",
    encoding: "hex",
    signatureHeader: "Linear-Signature",
    alternateHeader: null,
    layout: "plain",
    prefix: "",
    template: "{body}",
    timestamp: { from: "json-body", name: "webhookTimestamp", unit: "ms" },
    idHeader: null,
    secretEncoding: "utf8",
    defaultTolerance: 60,
    documentation: "https://linear.app/developers/webhooks",
    summary: "HMAC-SHA256 of the raw body, hex. The timestamp is webhookTimestamp inside the JSON body.",
  },
};

export const defaultCustomScheme: CustomScheme = {
  algorithm: "sha256",
  encoding: "hex",
  signatureHeader: "X-Signature",
  prefix: "",
  template: "{body}",
  timestampHeader: "",
  timestampUnit: "s",
  idHeader: "",
  secretEncoding: "utf8",
};

export function schemeFor(provider: ProviderId, custom: CustomScheme): SignatureScheme | null {
  if (provider === "none") return null;
  if (provider !== "custom") return builtInSchemes[provider];
  return {
    provider,
    label: "Custom HMAC",
    algorithm: custom.algorithm,
    encoding: custom.encoding,
    signatureHeader: custom.signatureHeader,
    alternateHeader: null,
    layout: "plain",
    prefix: custom.prefix,
    template: custom.template,
    timestamp: custom.timestampHeader
      ? { from: "header", name: custom.timestampHeader, unit: custom.timestampUnit }
      : null,
    idHeader: custom.idHeader || null,
    secretEncoding: custom.secretEncoding,
    defaultTolerance: 300,
    documentation: null,
    summary: "Your own HMAC layout.",
  };
}
