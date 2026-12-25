import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { detectBodyKind } from "../shared/body-kind.ts";
import { parseFormPairs, parseMultipart } from "../shared/forms.ts";
import { hexRows } from "../shared/hex.ts";
import { parseJsonTree, serializeJson } from "../shared/json-tree.ts";
import { visibleRuns } from "../shared/visible-text.ts";

const compact = { indent: 0, itemSeparator: ",", keySeparator: ":" };
const bytes = (text: string) => new TextEncoder().encode(text);

test("json keeps large numbers, duplicate keys and escapes", () => {
  const source = '{"n":12345678901234567890.10,"n":1e400,"s":"a\\\\\\"b","e":[],"o":{}}';
  const parsed = parseJsonTree(source);
  assert.ok(parsed.ok);
  assert.equal(serializeJson(parsed.node, compact), source);
});

test("json agrees with JSON.parse about what is valid", () => {
  const samples = ["", "{", "[1,]", '{"a"}', "01", "1.", "-", "+1", "nul", '"\\x"', '"\n"', '"\\u12"', "[1] x", " [1, 2] ", '"\\\\"', "true", "-0.5e+3", '{"a":{"b":[null,false]}}', "NaN", "'a'"];
  for (const sample of samples) {
    let valid = true;
    try {
      JSON.parse(sample);
    } catch {
      valid = false;
    }
    assert.equal(parseJsonTree(sample).ok, valid, sample);
  }
});

test("very deep json is refused instead of exhausting the stack", () => {
  assert.equal(parseJsonTree("[".repeat(200_000)).ok, false);
});

test("form pairs keep order, repeats, empty values and broken escapes", () => {
  assert.deepEqual(parseFormPairs("a=1&a=2&b&c=&d=x+y%21&e=%zz&f=1=2"), [["a", "1"], ["a", "2"], ["b", ""], ["c", ""], ["d", "x y!"], ["e", "%zz"], ["f", "1=2"]]);
});

test("multipart keeps binary parts exact and ignores look-alike boundaries", () => {
  const binary = Buffer.concat([randomBytes(5000), Buffer.from("\r\n--edgeX\r\n--edg"), randomBytes(50)]);
  const body = Buffer.concat([
    Buffer.from('--edge\r\nContent-Disposition: form-data; name="empty"\r\n\r\n\r\n--edge\r\nContent-Disposition: form-data; name="file"; filename="a\\"b.bin"\r\nContent-Type: image/png\r\n\r\n'),
    binary,
    Buffer.from("\r\n--edge--\r\n"),
  ]);
  const parsed = parseMultipart('multipart/form-data; boundary="edge"', body);
  assert.ok(parsed.ok && parsed.complete);
  assert.equal(parsed.parts.length, 2);
  assert.equal(parsed.parts[0]!.content.length, 0);
  assert.equal(parsed.parts[1]!.filename, 'a"b.bin');
  assert.deepEqual(Buffer.from(parsed.parts[1]!.content), binary);
});

test("broken multipart is reported", () => {
  assert.equal(parseMultipart("multipart/form-data", bytes("x")).ok, false);
  assert.equal(parseMultipart("multipart/form-data; boundary=a", bytes("nothing here")).ok, false);
  const cut = parseMultipart("multipart/form-data; boundary=a", bytes("--a\r\n\r\nhalf"));
  assert.ok(cut.ok && !cut.complete);
});

test("body kinds follow the type and fall back to the content", () => {
  assert.equal(detectBodyKind("", bytes("")), "empty");
  assert.equal(detectBodyKind("application/vnd.api+json; charset=utf-8", bytes("{}")), "json");
  assert.equal(detectBodyKind("", bytes(' {"a":1}')), "json");
  assert.equal(detectBodyKind("text/html", bytes("<b>x</b>")), "text");
  assert.equal(detectBodyKind("text/plain", new Uint8Array([0xff, 0xfe, 0x00])), "binary");
});

test("hex rows show offsets, bytes and printable characters", () => {
  const rows = hexRows(new Uint8Array([...bytes("ABCDEFGHIJKLMNOP"), 0, 255]), 0, 100);
  assert.deepEqual(rows[1], { offset: "00000010", bytes: ["00", "ff"], ascii: ".." });
});

test("hidden and direction-changing characters become visible", () => {
  assert.deepEqual(visibleRuns("a\u202eb\r\nc\u0000"), [
    { text: "a", marker: false },
    { text: "U+202E", marker: true },
    { text: "b\r\nc", marker: false },
    { text: "U+0000", marker: true },
  ]);
});
