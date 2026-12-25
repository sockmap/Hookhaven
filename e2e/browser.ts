import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";
import type { Inbox } from "../shared/types.ts";
import { independentHmac, newSecret, send } from "../tests/helpers.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const pictures = join(root, "test-output");
const folder = mkdtempSync(join(tmpdir(), "hookhaven-e2e-"));
const hostile = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>\u202e';

function startServer(): Promise<{ child: ChildProcess; address: string }> {
  const child = spawn(process.execPath, [join(root, "dist/server/cli.js"), "start", "--port", "42300", "--capture-port", "42301", "--data", folder], { stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const address = /http:\/\/\S+#token=\S+/.exec(output)?.[0];
      if (address) resolve({ child, address });
    });
    child.stderr.on("data", (chunk: Buffer) => reject(new Error(chunk.toString())));
    child.once("exit", () => reject(new Error("Hookhaven stopped early.")));
  });
}

async function fitsWidth(page: Page): Promise<void> {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

async function contrastProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const parse = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
    const luminance = (color: number[]) => {
      const [red, green, blue] = color.slice(0, 3).map((part) => (part / 255 <= 0.04045 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
    };
    const background = (element: Element | null): number[] => {
      if (!element) return [255, 255, 255];
      const color = parse(getComputedStyle(element).backgroundColor);
      return color.length === 4 && color[3]! < 1 ? background(element.parentElement) : color;
    };
    return [...document.querySelectorAll("body *")]
      .filter((element) => (element as HTMLElement).offsetParent && [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim()))
      .flatMap((element) => {
        const levels = [luminance(parse(getComputedStyle(element).color)), luminance(background(element))].sort((a, b) => b - a);
        const ratio = (levels[0]! + 0.05) / (levels[1]! + 0.05);
        return ratio < 4.5 ? [`${element.textContent!.slice(0, 30)} ${ratio.toFixed(2)}`] : [];
      });
  });
}

const server = await startServer();
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  mkdirSync(pictures, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "light", reducedMotion: "reduce" });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));

  const origin = new URL(server.address).origin;
  await page.goto(origin);
  await page.getByText("This harbour is closed").waitFor();
  await page.goto("about:blank");
  await page.goto(server.address);
  await page.getByText("No inboxes yet").waitFor();
  assert.equal(new URL(page.url()).hash, "");

  await page.getByLabel("New inbox name").fill("Billing hooks");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Billing hooks" }).waitFor();
  const address = await page.locator("code").innerText();

  const secret = newSecret();
  await page.getByRole("button", { name: "Signature check" }).click();
  await page.getByLabel("Sender").selectOption("github");
  await page.getByLabel("Signing secret").fill(secret);
  await page.getByRole("button", { name: "Save signature check" }).click();
  await page.getByText("Saved. Stored requests were checked again.").waitFor();
  await page.getByRole("button", { name: "Signature check", exact: true }).click();

  const body = Buffer.from(JSON.stringify({ event: "push", amount: 42, note: hostile }));
  const signature = `sha256=${independentHmac("sha256", Buffer.from(secret), body).toString("hex")}`;
  const headers = ["Content-Type", "application/json", "X-Hub-Signature-256", signature, "X-Note", hostile.slice(0, -1)];
  await send(`${address}/good`, "POST", headers, body);
  await page.getByRole("button", { name: /POST \/good.*Signature valid/ }).click();
  await page.getByText("Signed by the holder of the GitHub secret").waitFor();
  assert.match(await page.getByLabel("Body text").innerText(), /<script>window\.pwned=1<\/script>U\+202E/);
  await page.getByRole("button", { name: "Hex" }).click();
  await page.getByLabel("Body bytes").getByText("00000000  7b 22 65").waitFor();
  await fitsWidth(page);
  await page.screenshot({ path: join(pictures, "light.png") });
  assert.deepEqual(await contrastProblems(page), []);

  await send(`${address}/changed`, "POST", headers, Buffer.concat([body, Buffer.from("\n")]));
  await page.getByRole("button", { name: /POST \/changed.*Signature invalid/ }).click();
  await page.getByRole("heading", { name: "The body changed on the way" }).waitFor();
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.screenshot({ path: join(pictures, "dark.png") });
  assert.deepEqual(await contrastProblems(page), []);

  const bodies: [string, string, string, string][] = [
    ["html", "text/html", hostile, "Text"],
    ["form", "application/x-www-form-urlencoded", `a=${encodeURIComponent(hostile)}&a=2`, "Form"],
    ["parts", "multipart/form-data; boundary=q", `--q\r\nContent-Disposition: form-data; name="${hostile.slice(0, 20)}'"\r\n\r\n${hostile}\r\n--q--`, "Multipart"],
  ];
  for (const [path, type, content, view] of bodies) {
    await send(`${address}/${path}`, "POST", ["Content-Type", type], Buffer.from(content));
    await page.getByRole("button", { name: new RegExp(`POST /${path}`) }).click();
    await page.getByRole("button", { name: view, exact: true, pressed: true }).waitFor();
    await page.getByLabel("Body", { exact: true }).getByText("onerror").first().waitFor();
  }
  assert.equal(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned), undefined);
  assert.equal(await page.locator('article img, article script, article iframe').count(), 0);

  await page.setViewportSize({ width: 390, height: 844 });
  await fitsWidth(page);
  await page.getByRole("button", { name: "All requests" }).click();
  await page.getByRole("button", { name: /POST \/form/ }).waitFor();
  await fitsWidth(page);
  await page.screenshot({ path: join(pictures, "mobile.png") });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  assert.deepEqual(await contrastProblems(page), []);
  assert.deepEqual(problems, []);

  const stranger = await context.newPage();
  await stranger.route("http://other.test/", (route) => route.fulfill({ contentType: "text/html", body: "<p>other site</p>" }));
  await stranger.goto("http://other.test/");
  const reached = await stranger.evaluate(async (url) => {
    try {
      return (await fetch(url, { headers: { Authorization: "Bearer guess" } })).status;
    } catch {
      return "blocked";
    }
  }, `${origin}/api/inboxes`);
  assert.equal(reached, "blocked");
  await stranger.close();

  await page.getByRole("button", { name: "Delete inbox" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByText("No inboxes yet").waitFor();
  const token = new URLSearchParams(new URL(server.address).hash.slice(1)).get("token");
  const remaining = (await (await fetch(`${origin}/api/inboxes`, { headers: { Authorization: `Bearer ${token}` } })).json()) as Inbox[];
  assert.equal(remaining.length, 0);
  process.stdout.write("Browser run passed.\n");
} finally {
  await browser.close();
  const stopped = new Promise((resolve) => server.child.once("exit", resolve));
  server.child.kill();
  await stopped;
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
}
