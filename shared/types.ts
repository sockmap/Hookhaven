export type HeaderPair = [name: string, value: string];

export type HashAlgorithm = "sha1" | "sha256" | "sha384" | "sha512";
export type SignatureEncoding = "hex" | "base64" | "base64url";
export type SecretEncoding = "utf8" | "hex" | "base64" | "whsec";
export type ProviderId =
  | "none"
  | "github"
  | "stripe"
  | "slack"
  | "shopify"
  | "standard"
  | "linear"
  | "custom";

export interface CustomScheme {
  algorithm: HashAlgorithm;
  encoding: SignatureEncoding;
  signatureHeader: string;
  prefix: string;
  template: string;
  timestampHeader: string;
  timestampUnit: "s" | "ms";
  idHeader: string;
  secretEncoding: SecretEncoding;
}

export interface VerificationSettings {
  provider: ProviderId;
  secretHints: string[];
  toleranceSeconds: number;
  custom: CustomScheme;
}

export type SignatureVerdict =
  | "unchecked"
  | "valid"
  | "stale"
  | "invalid"
  | "missing";

export interface RequestSummary {
  id: number;
  inboxId: number;
  receivedAt: number;
  method: string;
  target: string;
  path: string;
  contentType: string;
  bodySize: number;
  truncated: boolean;
  respondedStatus: number;
  verdict: SignatureVerdict;
}

export interface DiagnosisStep {
  outcome: "pass" | "fail" | "info";
  title: string;
  detail: string;
}

export interface Diagnosis {
  verdict: SignatureVerdict;
  headline: string;
  certainty: "proven" | "indicated" | "undetermined";
  steps: DiagnosisStep[];
  expected: string | null;
  received: string[];
}

export interface Inbox {
  id: number;
  name: string;
  url: string;
  requestCount: number;
  verification: VerificationSettings;
}

export interface RequestDetail extends RequestSummary {
  httpVersion: string;
  headers: HeaderPair[];
  bodyMs: number;
  diagnosis: Diagnosis;
}
