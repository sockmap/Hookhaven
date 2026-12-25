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

export interface ResponseSettings {
  status: number;
  headers: HeaderPair[];
  body: string;
  delayMs: number;
  failFirst: number;
  failStatus: number;
  failKeyHeader: string;
}

export interface RetentionSettings {
  maxRequests: number;
  maxAgeHours: number;
}

export interface Inbox {
  id: number;
  name: string;
  address: string;
  url: string;
  createdAt: number;
  requestCount: number;
  storedBytes: number;
  lastReceivedAt: number | null;
  response: ResponseSettings;
  verification: VerificationSettings;
  retention: RetentionSettings;
  replayTarget: string;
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
  respondedStatus: number | null;
  deliberateFailure: boolean;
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

export interface RequestDetail extends RequestSummary {
  httpVersion: string;
  headers: HeaderPair[];
  bodyMs: number;
  responseMs: number | null;
  diagnosis: Diagnosis;
  replays: ReplayRecord[];
}

export interface ReplayInput {
  url: string;
  method: string;
  headers: HeaderPair[];
  bodyBase64: string | null;
  resign: boolean;
  followRedirects: boolean;
}

export interface ReplayRecord {
  id: number;
  requestId: number;
  startedAt: number;
  method: string;
  url: string;
  edited: boolean;
  resigned: boolean;
  status: number | null;
  durationMs: number;
  error: string | null;
  redirects: string[];
  responseHeaders: HeaderPair[];
  responseBodyBase64: string;
  responseTruncated: boolean;
}

export interface Workspace {
  version: string;
  captureOrigin: string;
  storage: { usedBytes: number; limitBytes: number; maxBodyBytes: number };
  allowedHosts: string[];
  lockedHosts: string[];
}

export type LiveEvent =
  | { type: "request"; request: RequestSummary }
  | { type: "responded"; id: number; inboxId: number; status: number }
  | { type: "inbox"; inboxId: number }
  | { type: "removed"; inboxId: number };
