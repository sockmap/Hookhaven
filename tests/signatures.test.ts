import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { builtInSchemes, defaultCustomScheme, schemeFor, type SignatureScheme } from "../shared/providers.ts";
import type { HeaderPair } from "../shared/types.ts";
import { diagnose, verdictFor } from "../server/signatures.ts";
import { independentHmac, newSecret } from "./helpers.ts";

const now = 1_800_000_000_000;
const seconds = String(now / 1000);
const body: Buffer = Buffer.from('{"id":"evt_1","amount":12345678901234567890,"note":"a/b é"}');

function check(scheme: SignatureScheme, secret: string, headers: HeaderPair[], content: Buffer = body, others: { inboxName: string; secret: string }[] = [], receivedAt = now) {
  const context = { scheme, secrets: secret ? [secret] : [], toleranceSeconds: scheme.defaultTolerance, otherSecrets: others };
  const message = { headers, body: content, receivedAt, truncated: false };
  const diagnosis = diagnose(context, message);
  assert.equal(verdictFor(context, message), diagnosis.verdict);
  return diagnosis;
}

const mac = (secret: string | Buffer, text: string | Buffer, algorithm: "sha1" | "sha256" | "sha512" = "sha256") =>
  independentHmac(algorithm, Buffer.from(secret as string), Buffer.from(text as string));

const github = (secret: string, content: Buffer): HeaderPair[] => [["X-Hub-Signature-256", `sha256=${mac(secret, content).toString("hex")}`]];
const stripe = (secret: string, content: Buffer, time = seconds, extra = ""): HeaderPair[] => [
  ["Stripe-Signature", `t=${time},v1=${mac(secret, `${time}.${content.toString()}`).toString("hex")}${extra}`],
];

test("the independent signer reproduces RFC 4231 case 2 and long keys of case 6", () => {
  assert.equal(mac("Jefe", "what do ya want for nothing?").toString("hex"), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  const longKey = Buffer.alloc(131, 0xaa);
  assert.equal(mac(longKey, "Test Using Larger Than Block-Size Key - Hash Key First").toString("hex"), "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54");
});

test("GitHub's documented example verifies", () => {
  const headers: HeaderPair[] = [["X-Hub-Signature-256", "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17"]];
  assert.equal(check(builtInSchemes.github, "It's a Secret to Everybody", headers, Buffer.from("Hello, World!")).verdict, "valid");
});

test("every provider accepts independently signed requests and rejects one changed byte", () => {
  const secret = newSecret();
  const key = randomBytes(24);
  const linearBody = Buffer.from(`{"action":"create","webhookTimestamp":${now - 5000}}`);
  const cases: [SignatureScheme, string, HeaderPair[], Buffer][] = [
    [builtInSchemes.github, secret, github(secret, body), body],
    [builtInSchemes.stripe, `whsec_${secret}`, stripe(`whsec_${secret}`, body), body],
    [builtInSchemes.slack, secret, [["x-slack-request-timestamp", seconds], ["x-slack-signature", `v0=${mac(secret, `v0:${seconds}:${body.toString()}`).toString("hex")}`]], body],
    [builtInSchemes.shopify, secret, [["X-Shopify-Hmac-Sha256", mac(secret, body).toString("base64")]], body],
    [builtInSchemes.shopify, secret, [["Shopify-Hmac-Sha256", mac(secret, body).toString("base64")]], body],
    [builtInSchemes.standard, `whsec_${key.toString("base64")}`, [["webhook-id", "msg_1"], ["webhook-timestamp", seconds], ["webhook-signature", `v1a,AAAA v1,${mac(key, `msg_1.${seconds}.${body.toString()}`).toString("base64")}`]], body],
    [builtInSchemes.linear, secret, [["Linear-Signature", mac(secret, linearBody).toString("hex")]], linearBody],
  ];
  for (const [scheme, configured, headers, content] of cases) {
    assert.equal(check(scheme, configured, headers, content).verdict, "valid", scheme.label);
    const changed = Buffer.from(content);
    changed[3] = changed[3]! ^ 1;
    assert.equal(check(scheme, configured, headers, changed).verdict, "invalid", scheme.label);
    assert.equal(check(scheme, configured, [], content).verdict, "missing", scheme.label);
    assert.equal(check(scheme, "", headers, content).verdict, "unchecked", scheme.label);
  }
});

test("a custom scheme with its own template, hash and encoding verifies", () => {
  const custom = { ...defaultCustomScheme, algorithm: "sha512" as const, encoding: "base64url" as const, prefix: "sig-", template: "{id}|{timestamp}|{body}", timestampHeader: "X-Time", timestampUnit: "ms" as const, idHeader: "X-Id" };
  const secret = newSecret();
  const headers: HeaderPair[] = [["X-Id", "7"], ["X-Time", String(now)], ["X-Signature", `sig-${mac(secret, `7|${now}|${body.toString()}`, "sha512").toString("base64url")}`]];
  assert.equal(check(schemeFor("custom", custom)!, secret, headers).verdict, "valid");
  assert.equal(check(schemeFor("custom", custom)!, secret, headers.slice(1)).verdict, "missing");
});

test("a valid signature outside the tolerance is stale in both directions, and the limit itself is accepted", () => {
  const secret = newSecret();
  const old = check(builtInSchemes.stripe, secret, stripe(secret, body), body, [], now + 301_000);
  assert.equal(old.verdict, "stale");
  assert.match(old.headline, /too old/);
  assert.equal(check(builtInSchemes.stripe, secret, stripe(secret, body), body, [], now + 300_000).verdict, "valid");
  assert.match(check(builtInSchemes.stripe, secret, stripe(secret, body), body, [], now - 301_000).headline, /future/);
});

test("a wrong secret is only proven when another inbox holds the right one", () => {
  const secret = newSecret();
  const other = newSecret();
  const unknown = check(builtInSchemes.github, secret, github(other, body));
  assert.equal(unknown.certainty, "undetermined");
  const known = check(builtInSchemes.github, secret, github(other, body), body, [{ inboxName: "Billing", secret: other }]);
  assert.equal(known.certainty, "proven");
  assert.match(known.steps[1]!.detail, /Billing/);
});

test("reformatted bodies, line endings and secret whitespace are recognised", () => {
  const secret = newSecret();
  const spaced = Buffer.from('{\n  "id": "evt_1",\n  "amount": 12345678901234567890,\n  "note": "a/b é"\n}');
  for (const [sent, received] of [
    [body, spaced],
    [spaced, body],
    [body, Buffer.concat([body, Buffer.from("\n")])],
    [Buffer.from("a\nb"), Buffer.from("a\r\nb")],
  ] as const) {
    const result = check(builtInSchemes.github, secret, github(secret, sent), received);
    assert.equal(result.verdict, "invalid");
    assert.equal(result.headline, "The body changed on the way");
    assert.equal(result.certainty, "proven");
  }
  assert.match(check(builtInSchemes.github, `${secret}\n`, github(secret, body)).headline, /secret differs/);
});

test("wrong hash, wrong writing and malformed signatures are told apart", () => {
  const secret = newSecret();
  const signed = mac(secret, body);
  const result = (value: string) => check(builtInSchemes.github, secret, [["X-Hub-Signature-256", value]]).headline;
  assert.match(result(`sha256=${signed.toString("hex").toUpperCase()}`), /written differently/);
  assert.match(result(`sha256=${mac(secret, body, "sha1").toString("hex")}`), /another hash/);
  assert.match(result(`sha256=${signed.toString("hex").slice(0, 40)}`), /malformed/);
  assert.match(result(signed.toString("hex")), /wrong prefix/);
  assert.match(result("sha256="), /malformed/);
});

test("Stripe's unsigned hints are clues and never make a signature valid", () => {
  const secret = `whsec_${newSecret()}`;
  const wrong = `whsec_${newSecret()}x`;
  const mask = `,secret=whsec_${"*".repeat(secret.length - 10)}${secret.slice(-4)}`;
  const suffix = `,payload=${createHash("sha256").update(body).digest("hex").slice(-8)}`;
  const bySecret = check(builtInSchemes.stripe, wrong, stripe(secret, body, seconds, mask));
  assert.equal(bySecret.certainty, "indicated");
  assert.match(bySecret.headline, /wrong secret/);
  const byBody = check(builtInSchemes.stripe, secret, stripe(secret, body, seconds, mask + suffix), Buffer.from('{"id":"evt_2"}'));
  assert.match(byBody.headline, /changed body/);
  assert.equal(byBody.verdict, "invalid");
});

test("a duplicated signature header is refused as ambiguous", () => {
  const secret = newSecret();
  assert.equal(check(builtInSchemes.github, secret, [...github(secret, body), ...github(newSecret(), body)]).verdict, "invalid");
});

test("random header values never throw and never verify", () => {
  const secret = newSecret();
  for (let round = 0; round < 500; round += 1) {
    const noise = randomBytes(round % 90).toString("latin1");
    for (const scheme of Object.values(builtInSchemes)) {
      if (scheme.provider === "standard") continue;
      const headers: HeaderPair[] = [[scheme.signatureHeader, scheme.prefix + noise], ["X-Slack-Request-Timestamp", noise]];
      assert.notEqual(check(scheme, secret, headers).verdict, "valid");
    }
  }
});
