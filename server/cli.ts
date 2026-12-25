#!/usr/bin/env node
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { startApp } from "./app.ts";

const usage = `Hookhaven: a local webhook workbench

Usage: hookhaven start [options]

  --port <n>           workbench port (default 42300, always on 127.0.0.1)
  --capture-port <n>   port that receives webhooks (default 42301)
  --capture-host <ip>  address that receives webhooks (default 127.0.0.1)
  --data <folder>      where to keep the database (default ~/.hookhaven)
  --max-body <MiB>     largest body to accept (default 5)
  --max-storage <MiB>  total stored requests; the oldest go first (default 256)
  --help               show this text
`;

function wholeNumber(value: string, name: string, minimum: number, maximum: number): number {
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < minimum || number > maximum) {
    throw new Error(`--${name} must be a whole number from ${minimum} to ${maximum}.`);
  }
  return number;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: "string", default: "42300" },
      "capture-port": { type: "string", default: "42301" },
      "capture-host": { type: "string", default: "127.0.0.1" },
      data: { type: "string", default: join(homedir(), ".hookhaven") },
      "max-body": { type: "string", default: "5" },
      "max-storage": { type: "string", default: "256" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help || positionals.length !== 1 || positionals[0] !== "start") {
    process.stdout.write(usage);
    process.exitCode = values.help ? 0 : 2;
    return;
  }
  const maxBody = wholeNumber(values["max-body"], "max-body", 1, 64);
  const maxStorage = wholeNumber(values["max-storage"], "max-storage", 1, 4096);
  if (maxStorage < maxBody * 2) throw new Error("--max-storage must be at least twice --max-body.");
  const port = wholeNumber(values.port, "port", 0, 65_535);
  const capturePort = wholeNumber(values["capture-port"], "capture-port", 0, 65_535);
  mkdirSync(values.data, { recursive: true, mode: 0o700 });
  const app = await startApp({
    databasePath: join(values.data, "hookhaven.db"),
    webRoot: fileURLToPath(new URL("../web", import.meta.url)),
    host: values["capture-host"],
    port,
    capturePort,
    bodyLimit: maxBody * 1_048_576,
    storageLimit: maxStorage * 1_048_576,
  });
  process.stdout.write(`Workbench  ${app.workbenchOrigin}/#token=${app.token}\nWebhooks   ${app.captureOrigin}/in/<address>\nPress Ctrl+C to stop.\n`);
  const shutDown = () => void app.close().then(() => process.exit(0));
  process.once("SIGINT", shutDown);
  process.once("SIGTERM", shutDown);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : "Hookhaven could not start."}\n`);
  process.exitCode = 1;
});
