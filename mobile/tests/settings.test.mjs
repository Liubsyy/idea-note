import assert from "node:assert/strict";
import test from "node:test";

import { cleanSub, DEFAULT_DIRS, dirLabel } from "../src/lib/fileDirs.ts";
import { DEFAULTS, FONT_MAX, FONT_MIN, parseSettings } from "../src/lib/settings.ts";

test("没有存过或存坏了，用默认值", () => {
  for (const raw of [null, "", "{", "null", "3", "[]", '{"theme":"blue","fontSize":"大","appLock":1,"vaultTtl":7,"bioKeys":"k1","confirmRun":1,"askEdit":0,"aiModel":2,"thinking":"超高","fileDirs":[]}'])
    assert.deepEqual(parseSettings(raw), DEFAULTS);
});

test("存过的设置原样读回，缺的用默认值", () => {
  const saved = { theme: "dark", fontSize: 19, appLock: true, vaultTtl: -1, bioKeys: ["k1"], confirmRun: false, askEdit: false, aiModel: "a::b", thinking: "high",
    fileDirs: { 工作: { image: { base: "relative", sub: "" }, attachment: { base: "project", sub: "附件/2026" } } } };
  assert.deepEqual(parseSettings(JSON.stringify(saved)), saved);
  assert.deepEqual(parseSettings('{"vaultTtl":0}'), { ...DEFAULTS, vaultTtl: 0 });
});

test("字号不超出范围", () => {
  assert.equal(parseSettings('{"fontSize":99}').fontSize, FONT_MAX);
  assert.equal(parseSettings('{"fontSize":1}').fontSize, FONT_MIN);
});

test("图片目录：整理写法，不让写到笔记本外面", () => {
  assert.equal(cleanSub(" /图片\\2026// 1月/ "), "图片/2026/1月");
  assert.equal(cleanSub("./assets"), "assets");
  assert.equal(cleanSub(" / "), "");
  for (const bad of ["../外面", "a/../../b", ".git", "a/.隐藏", "C:/图", "a<b"]) assert.throws(() => cleanSub(bad), bad);
});

test("图片目录：存坏的那一项用默认值，不影响另一项", () => {
  const { fileDirs } = parseSettings('{"fileDirs":{"甲":{"image":{"base":"absolute","sub":"/Users"},"attachment":{"base":"relative","sub":"附件"}},"乙":null}}');
  assert.deepEqual(fileDirs, { 甲: { image: DEFAULT_DIRS.image, attachment: { base: "relative", sub: "附件" } }, 乙: DEFAULT_DIRS });
  assert.equal(dirLabel(DEFAULT_DIRS.image), "笔记本根目录/assets/images");
  assert.equal(dirLabel({ base: "relative", sub: "" }), "笔记所在目录");
});
