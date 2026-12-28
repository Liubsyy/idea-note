import assert from "node:assert/strict";
import test from "node:test";
import { wordAt } from "../src/lib/editMenu.ts";

const at = (text, pos) => { const w = wordAt(text, pos); return w && text.slice(...w); };

test("长按选中按着的那个词", () => {
  assert.equal(at("hello world", 0), "hello");
  assert.equal(at("hello world", 8), "world");
  assert.equal(at("今天开会，记得带电脑", 6), "记得");
});

test("空白、标点和末尾没有词可选", () => {
  assert.equal(at("hello world", 5), null);
  assert.equal(at("好，走", 1), null);
  assert.equal(at("hello", 5), null);
  assert.equal(at("", 0), null);
});
