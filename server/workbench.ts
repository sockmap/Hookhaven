import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import type { Inbox, RequestDetail } from "../shared/types.ts";
import { verificationContext } from "./capture.ts";
import { diagnose, verdictFor } from "./signatures.ts";
import type { Store, StoredInbox } from "./store.ts";
import { asFields, inboxName, InvalidInput, verificationSettings } from "./validate.ts";

export interface WorkbenchOptions {
  store: Store;
  token: string;
  webRoot: string;
  allowedHosts: () => string[];
  captureOrigin: () => string;
}

class ApiProblem extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const maxApiBody = 65_536;
const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const securityHeaders = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cache-Control": "no-store",
};

function hasToken(request: IncomingMessage, token: string): boolean {
  const presented = createHash("sha256").update(request.headers.authorization ?? "").digest();
  return timingSafeEqual(presented, createHash("sha256").update(`Bearer ${token}`).digest());
}

function checkOrigin(request: IncomingMessage, allowedHosts: string[]): void {
  const host = request.headers.host?.toLowerCase() ?? "";
  if (!allowedHosts.includes(host)) throw new ApiProblem(421, "This Host header is not accepted.");
  const { origin } = request.headers;
  const site = request.headers["sec-fetch-site"];
  if ((origin !== undefined && origin !== `http://${host}`) || (site !== undefined && site !== "same-origin" && site !== "none")) {
    throw new ApiProblem(403, "Requests from other sites are refused.");
  }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  if (!/^application\/json\b/i.test(request.headers["content-type"] ?? "")) throw new ApiProblem(415, "Send JSON.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxApiBody) throw new ApiProblem(413, "That is too much data.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new ApiProblem(400, "The JSON is not valid.");
  }
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { ...securityHeaders, "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

function secretHint(secret: string): string {
  return secret.length >= 16 ? `••••${secret.slice(-4)}` : "••••";
}

export function createWorkbenchHandler(options: WorkbenchOptions) {
  const { store } = options;

  const present = (inbox: StoredInbox): Inbox => {
    const { secrets, ...verification } = inbox.verification;
    return {
      id: inbox.id,
      name: inbox.name,
      url: `${options.captureOrigin()}/in/${inbox.address}`,
      requestCount: store.countRequests(inbox.id),
      verification: { ...verification, secretHints: secrets.map(secretHint) },
    };
  };

  const requireInbox = (id: number): StoredInbox => {
    const inbox = store.inbox(id);
    if (!inbox) throw new ApiProblem(404, "That inbox does not exist.");
    return inbox;
  };

  const updateVerification = (id: number, value: unknown): Inbox => {
    const inbox = requireInbox(id);
    store.saveVerification(id, verificationSettings(value, inbox.verification));
    const saved = requireInbox(id);
    const context = verificationContext(store, saved);
    for (const summary of store.summaries(id)) {
      const request = store.request(summary.id);
      if (request) store.recordVerdict(request.id, verdictFor(context, request));
    }
    return present(saved);
  };

  const detail = (id: number): RequestDetail => {
    const request = store.request(id);
    if (!request) throw new ApiProblem(404, "That request is gone.");
    const { body: _body, ...rest } = request;
    return { ...rest, diagnosis: diagnose(verificationContext(store, requireInbox(request.inboxId)), request) };
  };

  const api = async (request: IncomingMessage, response: ServerResponse, path: string): Promise<void> => {
    if (!hasToken(request, options.token)) throw new ApiProblem(401, "The token is missing or wrong.");
    const [, , collection, idText, child, extra] = path.split("/");
    const id = Number(idText);
    if (extra !== undefined || (idText !== undefined && !/^\d{1,15}$/.test(idText))) throw new ApiProblem(404, "Not found.");
    const route = `${request.method} ${collection}${idText === undefined ? "" : "/id"}${child === undefined ? "" : `/${child}`}`;
    switch (route) {
      case "GET inboxes":
        return sendJson(response, 200, store.inboxes().map(present));
      case "POST inboxes":
        return sendJson(response, 201, present(store.createInbox(inboxName(asFields(await readJson(request)).name))));
      case "DELETE inboxes/id":
        if (!store.deleteInbox(id)) throw new ApiProblem(404, "That inbox does not exist.");
        return sendJson(response, 200, {});
      case "PUT inboxes/id/verification":
        return sendJson(response, 200, updateVerification(id, await readJson(request)));
      case "GET inboxes/id/requests":
        requireInbox(id);
        return sendJson(response, 200, store.summaries(id));
      case "GET requests/id":
        return sendJson(response, 200, detail(id));
      case "DELETE requests/id":
        if (!store.deleteRequest(id)) throw new ApiProblem(404, "That request is gone.");
        return sendJson(response, 200, {});
      case "GET requests/id/body": {
        const stored = store.request(id);
        if (!stored) throw new ApiProblem(404, "That request is gone.");
        response.writeHead(200, {
          ...securityHeaders,
          "Content-Security-Policy": "sandbox; default-src 'none'",
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="request-${id}.bin"`,
          "Content-Length": stored.body.length,
        });
        response.end(stored.body);
        return;
      }
      default:
        throw new ApiProblem(404, "Not found.");
    }
  };

  const asset = async (request: IncomingMessage, response: ServerResponse, path: string): Promise<void> => {
    if (request.method !== "GET" && request.method !== "HEAD") throw new ApiProblem(405, "Only GET works here.");
    const file = path === "/" ? "index.html" : /^\/(?:assets\/)?[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(path) ? path.slice(1) : null;
    const type = file ? contentTypes[extname(file)] : undefined;
    if (!file || !type) throw new ApiProblem(404, "Not found.");
    let content: Buffer;
    try {
      content = await readFile(join(options.webRoot, file));
    } catch {
      throw new ApiProblem(404, "Not found.");
    }
    response.writeHead(200, { ...securityHeaders, "Content-Type": type });
    response.end(request.method === "HEAD" ? undefined : content);
  };

  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
      checkOrigin(request, options.allowedHosts());
      const path = (request.url ?? "/").split("?")[0]!;
      await (path.startsWith("/api/") ? api(request, response, path) : asset(request, response, path));
    } catch (error) {
      const status = error instanceof ApiProblem ? error.status : error instanceof InvalidInput ? 400 : 500;
      const message = status === 500 ? "Something went wrong inside Hookhaven." : (error as Error).message;
      if (!response.headersSent) sendJson(response, status, { error: message });
      else response.destroy();
    }
  };
}
