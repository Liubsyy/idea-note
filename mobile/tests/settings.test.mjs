import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULTS, FONT_MAX, FONT_MIN, parseSettings } from "../src/lib/settings.ts";

test("没有存过或存坏了，用默认值", () => {
  for (const raw of [null, "", "{", "null", "3", "[]", '{"theme":"blue","fontSize":"大","vaultTtl":7,"confirmRun":1}'])
    assert.deepEqual(parseSettings(raw), DEFAULTS);
});

test("存过的设置原样读回，缺的用默认值", () => {
  const saved = { theme: "dark", fontSize: 19, vaultTtl: -1, confirmRun: false };
  assert.deepEqual(parseSettings(JSON.stringify(saved)), saved);
  assert.deepEqual(parseSettings('{"vaultTtl":0}'), { ...DEFAULTS, vaultTtl: 0 });
});

test("字号不超出范围", () => {
  assert.equal(parseSettings('{"fontSize":99}').fontSize, FONT_MAX);
  assert.equal(parseSettings('{"fontSize":1}').fontSize, FONT_MIN);
});
