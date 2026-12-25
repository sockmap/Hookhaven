import { randomBytes } from "node:crypto";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createCaptureHandler } from "./capture.ts";
import { Store } from "./store.ts";
import { createWorkbenchHandler } from "./workbench.ts";

export interface AppOptions {
  databasePath: string;
  webRoot: string;
  host: string;
  port: number;
  capturePort: number;
  bodyLimit: number;
  storageLimit: number;
}

export interface RunningApp {
  token: string;
  workbenchOrigin: string;
  captureOrigin: string;
  close: () => Promise<void>;
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve((server.address() as AddressInfo).port));
  });
}

function stop(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

function hostInUrl(host: string): string {
  return host.includes(":") ? `[${host}]` : host;
}

function limitedServer(listener: RequestListener): Server {
  const server = createServer({ maxHeaderSize: 65_536, requestTimeout: 60_000, headersTimeout: 20_000 }, listener);
  server.maxHeadersCount = 0;
  server.maxConnections = 128;
  return server;
}

export async function startApp(options: AppOptions): Promise<RunningApp> {
  const store = new Store(options.databasePath, options.storageLimit);
  const token = randomBytes(32).toString("base64url");
  const reachable = options.host === "0.0.0.0" || options.host === "::" ? "127.0.0.1" : options.host;
  let captureOrigin = "";
  let allowedHosts: string[] = [];
  const capture = createCaptureHandler(store, options.bodyLimit);
  const workbench = createWorkbenchHandler({
    store,
    token,
    webRoot: options.webRoot,
    allowedHosts: () => allowedHosts,
    captureOrigin: () => captureOrigin,
  });
  const captureServer = limitedServer((request, response) => {
    capture(request, response).catch(() => response.destroy());
  });
  const workbenchServer = limitedServer((request, response) => void workbench(request, response));
  try {
    const capturePort = await listen(captureServer, options.capturePort, options.host);
    const port = await listen(workbenchServer, options.port, "127.0.0.1");
    captureOrigin = `http://${hostInUrl(reachable)}:${capturePort}`;
    allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    return {
      token,
      workbenchOrigin: `http://127.0.0.1:${port}`,
      captureOrigin,
      close: async () => {
        await Promise.all([stop(captureServer), stop(workbenchServer)]);
        store.close();
      },
    };
  } catch (error) {
    await Promise.all([stop(captureServer), stop(workbenchServer)]);
    store.close();
    throw error;
  }
}
