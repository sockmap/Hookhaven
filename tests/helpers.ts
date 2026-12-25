import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AppOptions, type RunningApp, startApp } from "../server/app.ts";

const blockSizes = { sha1: 64, sha256: 64, sha384: 128, sha512: 128 };

export function independentHmac(algorithm: keyof typeof blockSizes, key: Buffer, message: Buffer): Buffer {
  const hash = (...parts: Buffer[]) => createHash(algorithm).update(Buffer.concat(parts)).digest();
  const block = Buffer.alloc(blockSizes[algorithm]);
  (key.length > block.length ? hash(key) : key).copy(block);
  const inner = hash(block.map((byte) => byte ^ 0x36) as Buffer, message);
  return hash(block.map((byte) => byte ^ 0x5c) as Buffer, inner);
}

export const newSecret = () => randomBytes(24).toString("hex");

export async function withApp(run: (app: RunningApp, folder: string) => Promise<void>, overrides: Partial<AppOptions> = {}): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "hookhaven-test-"));
  const app = await startApp({
    databasePath: join(folder, "hookhaven.db"),
    webRoot: fileURLToPath(new URL("../web/public", import.meta.url)),
    host: "127.0.0.1",
    port: 0,
    capturePort: 0,
    bodyLimit: 1_048_576,
    storageLimit: 8_388_608,
    ...overrides,
  });
  try {
    await run(app, folder);
  } finally {
    await app.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

export interface Answer {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

export function send(url: string, method: string, headers: string[] = [], body: Buffer = Buffer.alloc(0)): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const path = url.slice(target.origin.length) || "/";
    const hasHost = headers.some((name, index) => index % 2 === 0 && name.toLowerCase() === "host");
    const sent = hasHost ? headers : ["Host", target.host, ...headers];
    const outgoing = request({ hostname: target.hostname, port: target.port, path, method, headers: sent, agent: false }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString(), headers: response.headers }));
      response.on("error", reject);
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

export async function call<T>(app: RunningApp, path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`${app.workbenchOrigin}/api/${path}`, {
    method,
    headers: { Authorization: `Bearer ${app.token}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}
