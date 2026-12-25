import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startApp } from "../server/app.ts";
import { requestsPerInbox } from "../server/store.ts";
import type { Inbox, RequestDetail, RequestSummary } from "../shared/types.ts";
import { call, independentHmac, newSecret, send, withApp } from "./helpers.ts";

const summaries = (app: Parameters<typeof call>[0], id: number) => call<RequestSummary[]>(app, `inboxes/${id}/requests`);

test("a request is captured byte for byte", () =>
  withApp(async (app) => {
    const inbox = await call<Inbox>(app, "inboxes", "POST", { name: "Bytes" });
    assert.match(inbox.url, /\/in\/[A-Za-z0-9_-]{24}$/);
    const body = Buffer.concat([randomBytes(70_000), Buffer.from([0, 255, 13, 10])]);
    const answer = await send(`${inbox.url}/a%2Fb/../c?x=1&x=%zz&&y`, "PUT", ["Host", "example.test", "X-MiXed", "one", "x-mixed", "two", "X-Latin", "caf\u00e9", "Content-Length", String(body.length)], body);
    assert.equal(answer.status, 200);
    const [summary] = await summaries(app, inbox.id);
    const detail = await call<RequestDetail>(app, `requests/${summary!.id}`);
    assert.equal(detail.method, "PUT");
    assert.equal(detail.path, "/a%2Fb/../c?x=1&x=%zz&&y");
    assert.deepEqual(detail.headers.slice(0, 4), [["Host", "example.test"], ["X-MiXed", "one"], ["x-mixed", "two"], ["X-Latin", "caf\u00e9"]]);
    const raw = await fetch(`${app.workbenchOrigin}/api/requests/${summary!.id}/body`, { headers: { Authorization: `Bearer ${app.token}` } });
    assert.deepEqual(Buffer.from(await raw.arrayBuffer()), body);
    assert.equal(raw.headers.get("content-type"), "application/octet-stream");
    assert.match(raw.headers.get("content-disposition") ?? "", /^attachment/);
    assert.match(raw.headers.get("content-security-policy") ?? "", /^sandbox/);
  }));

test("many methods and simultaneous senders are all kept", () =>
  withApp(async (app) => {
    const inbox = await call<Inbox>(app, "inboxes", "POST", { name: "Many" });
    const methods = ["GET", "HEAD", "POST", "PATCH", "DELETE", "OPTIONS", "PROPFIND"];
    await Promise.all(Array.from({ length: 70 }, (_, index) => send(`${inbox.url}/${index}`, methods[index % methods.length]!)));
    const stored = await summaries(app, inbox.id);
    assert.equal(new Set(stored.map(({ path }) => path)).size, 70);
    assert.equal(new Set(stored.map(({ method }) => method)).size, methods.length);
  }));

test("unknown addresses and malformed requests store nothing", () =>
  withApp(async (app) => {
    const inbox = await call<Inbox>(app, "inboxes", "POST", { name: "Quiet" });
    assert.equal((await send(`${app.captureOrigin}/in/${"A".repeat(24)}`, "POST")).status, 404);
    assert.equal((await send(`${inbox.url}x`, "POST")).status, 404);
    assert.equal((await send(`${app.captureOrigin}/api/inboxes`, "GET", ["Authorization", `Bearer ${app.token}`])).status, 404);
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = connect(Number(new URL(app.captureOrigin).port), "127.0.0.1", () => socket.write("BROKEN\r\n\r\n"));
      let text = "";
      socket.on("data", (chunk) => (text += chunk.toString()));
      socket.on("close", () => resolve(text));
      socket.on("error", reject);
    });
    assert.match(reply, /^HTTP\/1\.1 400/);
    assert.deepEqual(await summaries(app, inbox.id), []);
  }));

test("a body over the limit is cut, marked and answered with 413", () =>
  withApp(
    async (app) => {
      const inbox = await call<Inbox>(app, "inboxes", "POST", { name: "Large" });
      assert.equal((await send(inbox.url, "POST", [], Buffer.alloc(1000, 1))).status, 200);
      assert.equal((await send(inbox.url, "POST", [], Buffer.alloc(1001, 1))).status, 413);
      const [cut, whole] = await summaries(app, inbox.id);
      assert.equal(cut!.truncated, true);
      assert.equal(whole!.truncated, false);
    },
    { bodyLimit: 1000 },
  ));

test("total storage and the number of requests stay limited", () =>
  withApp(
    async (app) => {
      const inbox = await call<Inbox>(app, "inboxes", "POST", { name: "Limits" });
      for (let index = 0; index < 8; index += 1) await send(`${inbox.url}/${index}`, "POST", [], Buffer.alloc(20_000));
      const kept = await summaries(app, inbox.id);
      assert.ok(kept.length >= 3 && kept.length <= 4);
      assert.equal(kept[0]!.path, "/7");
      const small = await call<Inbox>(app, "inboxes", "POST", { name: "Count" });
      for (let index = 0; index < requestsPerInbox + 3; index += 1) await send(`${small.url}/${index}`, "GET");
      assert.ok((await summaries(app, small.id)).length <= requestsPerInbox);
    },
    { storageLimit: 100_000 },
  ));

test("the request count limit drops the oldest first", () =>
  withApp(async (app) => {
    const inbox = await call<Inbox>(app, "inboxes", "POST", { name: "Count" });
    for (let index = 0; index < requestsPerInbox + 2; index += 1) await send(`${inbox.url}/${index}`, "GET");
    const kept = await summaries(app, inbox.id);
    assert.equal(kept.length, requestsPerInbox);
    assert.equal(kept.at(-1)!.path, "/2");
  }));

test("the API refuses missing tokens, other origins and other hosts", () =>
  withApp(async (app) => {
    const url = `${app.workbenchOrigin}/api/inboxes`;
    const host = new URL(url).host;
    const good = ["Host", host, "Authorization", `Bearer ${app.token}`];
    assert.equal((await send(url, "GET", good)).status, 200);
    assert.equal((await send(url, "GET", ["Host", host])).status, 401);
    assert.equal((await send(url, "GET", ["Host", host, "Authorization", `Bearer ${app.token.slice(1)}`])).status, 401);
    assert.equal((await send(`${url}?token=${app.token}`, "GET", ["Host", host])).status, 401);
    assert.equal((await send(url, "GET", ["Host", "evil.test", ...good.slice(2)])).status, 421);
    assert.equal((await send(app.workbenchOrigin, "GET", ["Host", "evil.test"])).status, 421);
    for (const origin of ["http://evil.test", "null", app.captureOrigin]) {
      const refused = await send(url, "GET", [...good, "Origin", origin]);
      assert.equal(refused.status, 403);
      assert.equal(refused.headers["access-control-allow-origin"], undefined);
    }
    assert.equal((await send(url, "GET", [...good, "Sec-Fetch-Site", "same-site"])).status, 403);
    assert.equal((await send(url, "POST", [...good, "Content-Type", "text/plain"], Buffer.from('{"name":"x"}'))).status, 415);
    assert.equal((await send(url, "POST", [...good, "Content-Type", "application/json"], Buffer.alloc(70_000, 32))).status, 413);
  }));

test("asset paths cannot leave the web folder and carry a strict policy", () =>
  withApp(async (app) => {
    const logo = await send(`${app.workbenchOrigin}/logo.svg`, "GET");
    assert.equal(logo.status, 200);
    assert.match(String(logo.headers["content-security-policy"]), /script-src 'self'.*require-trusted-types-for 'script'/);
    for (const path of ["/../index.html", "/..%2findex.html", "/assets/../../index.html", "/..\\index.html", "/.env", "//logo.svg"]) {
      assert.equal((await send(`${app.workbenchOrigin}${path}`, "GET")).status, 404, path);
    }
  }));

test("secrets are never returned, and saving one checks stored requests again", () =>
  withApp(async (app, folder) => {
    const inbox = await call<Inbox>(app, "inboxes", "POST", { name: "Signed" });
    const secret = newSecret();
    const body = Buffer.from('{"zen":"Keep it logically awesome."}');
    const signature = independentHmac("sha256", Buffer.from(secret), body).toString("hex");
    await send(inbox.url, "POST", ["X-Hub-Signature-256", `sha256=${signature}`], body);
    assert.equal((await summaries(app, inbox.id))[0]!.verdict, "unchecked");
    const settings = { provider: "github", toleranceSeconds: 0, secret };
    const saved = await call<Inbox>(app, `inboxes/${inbox.id}/verification`, "PUT", settings);
    assert.equal(JSON.stringify(saved).includes(secret), false);
    assert.equal((await summaries(app, inbox.id))[0]!.verdict, "valid");
    await call(app, `inboxes/${inbox.id}/verification`, "PUT", { provider: "github", toleranceSeconds: 0 });
    assert.equal((await summaries(app, inbox.id))[0]!.verdict, "valid");
    await call(app, `inboxes/${inbox.id}/verification`, "PUT", { ...settings, secret: newSecret() });
    assert.equal((await summaries(app, inbox.id))[0]!.verdict, "invalid");
    assert.ok(readFileSync(join(folder, "hookhaven.db")).length > 0);
  }));

test("invalid settings are refused with a reason", () =>
  withApp(async (app) => {
    const inbox = await call<Inbox>(app, "inboxes", "POST", { name: "Strict" });
    const path = `inboxes/${inbox.id}/verification`;
    const { custom } = inbox.verification;
    await assert.rejects(call(app, "inboxes", "POST", { name: "  " }), /400.*name/);
    await assert.rejects(call(app, path, "PUT", { provider: "nobody", toleranceSeconds: 0 }), /400/);
    await assert.rejects(call(app, path, "PUT", { provider: "github", toleranceSeconds: -1 }), /400.*tolerance/);
    await assert.rejects(call(app, path, "PUT", { provider: "standard", toleranceSeconds: 0, secret: "whsec_not base64" }), /400.*base64/);
    await assert.rejects(call(app, path, "PUT", { provider: "custom", toleranceSeconds: 0, custom: { ...custom, template: "{timestamp}" } }), /400.*\{body\}/);
    await assert.rejects(call(app, path, "PUT", { provider: "custom", toleranceSeconds: 0, custom: { ...custom, signatureHeader: "bad name" } }), /400.*header name/);
    await assert.rejects(call(app, "inboxes/999", "DELETE"), /404/);
  }));

test("requests survive a restart, the token does not, and deleting an inbox removes them", () =>
  withApp(async (app, folder) => {
    const inbox = await call<Inbox>(app, "inboxes", "POST", { name: "Lasting" });
    await send(inbox.url, "POST", [], Buffer.from("kept"));
    const [stored] = await summaries(app, inbox.id);
    const second = await startApp({
      databasePath: join(folder, "hookhaven.db"),
      webRoot: fileURLToPath(new URL("../web/public", import.meta.url)),
      host: "127.0.0.1",
      port: 0,
      capturePort: 0,
      bodyLimit: 1000,
      storageLimit: 1_000_000,
    });
    try {
      assert.notEqual(second.token, app.token);
      assert.equal((await summaries(second, inbox.id)).length, 1);
      await call(second, `inboxes/${inbox.id}`, "DELETE");
      await assert.rejects(call(second, `requests/${stored!.id}`), /404/);
      assert.equal((await send(inbox.url, "POST")).status, 404);
    } finally {
      await second.close();
    }
  }));
