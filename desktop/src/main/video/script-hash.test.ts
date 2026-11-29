import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { draftScriptHash, scriptFileHash, semanticScriptHash } from "./script-hash";

function sha(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

test("semantic hash sorts object keys regardless of insertion order", () => {
  const a = '{"b":1,"a":{"d":2,"c":3}}';
  const b = '{"a":{"c":3,"d":2},"b":1}';
  assert.equal(semanticScriptHash(a), semanticScriptHash(b));
  assert.equal(semanticScriptHash(a), sha('{"a":{"c":3,"d":2},"b":1}'));
});

test("semantic hash preserves number literals, unlike JSON.stringify", () => {
  // Go decodes with UseNumber, so 1.0 and 9007199254740993 keep their bytes.
  const a = semanticScriptHash('{"x":1.0,"y":9007199254740993}');
  const b = semanticScriptHash('{"x":1,"y":9007199254740993}');
  assert.notEqual(a, b, "1.0 must hash differently from 1");
  assert.equal(a, sha('{"x":1.0,"y":9007199254740993}'));
});

test("semantic hash ignores whitespace but not values", () => {
  assert.equal(semanticScriptHash(' { "a" : [ 1 , 2 ] } '), semanticScriptHash('{"a":[1,2]}'));
  assert.notEqual(semanticScriptHash('{"a":1}'), semanticScriptHash('{"a":2}'));
});

test("semantic hash handles escaped strings and unicode keys", () => {
  // \uXXXX escapes decode to real characters; emit re-encodes them the way
  // Go's json.Marshal does (literal UTF-8, `\n` as an escape).
  const raw = '{"\\u4e2d\\u6587":"line\\nbreak"}';
  assert.equal(semanticScriptHash(raw), sha('{"中文":"line\\nbreak"}'));
});

test("script file hash is byte-for-byte, not canonical", () => {
  const raw = Buffer.from('{ "a" : 1 }', "utf8");
  assert.equal(scriptFileHash(raw), createHash("sha256").update(raw).digest("hex"));
  assert.notEqual(scriptFileHash(raw), scriptFileHash(Buffer.from('{"a":1}')));
});

test("draftScriptHash extracts only the script field's original bytes", () => {
  // The surrounding response has whitespace and reordered keys; the script's
  // number literal 1.0 must survive to match the package's script.json.
  const response =
    '{"confirmed":true,"script":{"z":1.0,"a":"x"},"project":"p"}';
  const expected = sha('{"a":"x","z":1.0}');
  assert.equal(draftScriptHash(response), expected);
  // Reordering keys outside "script" or changing whitespace does not matter.
  assert.equal(draftScriptHash(response.replace('"project":"p"', '"project":"q"')), expected);
  assert.equal(draftScriptHash(response.replace(":true", ": true")), expected);
});

test("draftScriptHash throws when the script field is absent", () => {
  assert.throws(() => draftScriptHash('{"confirmed":true}'), /missing script field/);
});
