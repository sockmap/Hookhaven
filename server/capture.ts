import type { IncomingMessage, ServerResponse } from "node:http";
import type { HeaderPair } from "../shared/types.ts";
import type { Store, StoredInbox } from "./store.ts";
import { type SignedMessage, type VerificationContext, verdictFor } from "./signatures.ts";
import { schemeFor } from "../shared/providers.ts";

export function verificationContext(store: Store, inbox: StoredInbox): VerificationContext {
  const { provider, custom, secrets, toleranceSeconds } = inbox.verification;
  const otherSecrets = store
    .inboxes()
    .filter(({ id }) => id !== inbox.id)
    .flatMap(({ name, verification }) => verification.secrets.map((secret) => ({ inboxName: name, secret })));
  return { scheme: schemeFor(provider, custom), secrets, toleranceSeconds, otherSecrets };
}

function headerPairs(rawHeaders: string[]): HeaderPair[] {
  const pairs: HeaderPair[] = [];
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) pairs.push([rawHeaders[index]!, rawHeaders[index + 1]!]);
  return pairs;
}

function readBody(request: IncomingMessage, limit: number): Promise<{ body: Buffer; size: number; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size <= limit) return;
      request.removeAllListeners("data");
      request.pause();
      resolve({ body: Buffer.concat(chunks).subarray(0, limit), size, truncated: true });
    });
    request.once("end", () => resolve({ body: Buffer.concat(chunks), size, truncated: false }));
    request.once("error", reject);
    request.once("close", () => reject(new Error("The sender disconnected.")));
  });
}

function answer(response: ServerResponse, status: number, message: object, close = false): void {
  const body = JSON.stringify(message);
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
    ...(close ? { Connection: "close" } : {}),
  });
  response.end(body);
}

export function createCaptureHandler(store: Store, bodyLimit: number) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const target = request.url ?? "/";
    const address = /^(?:https?:\/\/[^/?#]*)?\/in\/([A-Za-z0-9_-]{24})(?=[/?#]|$)/i.exec(target)?.[1];
    const inbox = address ? store.inboxByAddress(address) : null;
    if (!inbox) {
      answer(response, 404, { error: "No inbox at this address." }, true);
      return;
    }
    const receivedAt = Date.now();
    const started = performance.now();
    let read: Awaited<ReturnType<typeof readBody>>;
    try {
      read = await readBody(request, bodyLimit);
    } catch {
      response.destroy();
      return;
    }
    const current = store.inbox(inbox.id);
    if (!current) {
      answer(response, 404, { error: "No inbox at this address." }, true);
      return;
    }
    const message: SignedMessage = { headers: headerPairs(request.rawHeaders), body: read.body, receivedAt, truncated: read.truncated };
    const status = read.truncated ? 413 : 200;
    store.addRequest({
      inboxId: inbox.id,
      receivedAt,
      method: request.method ?? "",
      target,
      httpVersion: request.httpVersion,
      headers: message.headers,
      body: read.body,
      bodySize: read.size,
      truncated: read.truncated,
      respondedStatus: status,
      bodyMs: performance.now() - started,
      verdict: verdictFor(verificationContext(store, current), message),
    });
    if (read.truncated) answer(response, 413, { error: `Bodies can be at most ${bodyLimit} bytes.` }, true);
    else answer(response, 200, { received: true });
  };
}
