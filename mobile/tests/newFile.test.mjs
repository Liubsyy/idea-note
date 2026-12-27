import test from "node:test";
import assert from "node:assert/strict";
import { fullFileName, isBinaryName, typedExtension } from "../src/lib/newFile.ts";

test("没写扩展名时加上选中的类型", () => {
  assert.equal(fullFileName(" 清单 ", "csv"), "清单.csv");
});

test("名字里写了扩展名就照写的来", () => {
  assert.equal(fullFileName("a.toml", "txt"), "a.toml");
  assert.equal(fullFileName("脚本.PY", "txt"), "脚本.PY");
  assert.equal(typedExtension("脚本.PY"), "py");
});

test("名字里的点不一定是扩展名", () => {
  assert.equal(fullFileName("1.2 版", "txt"), "1.2 版.txt");
  assert.equal(fullFileName("v1.2", "json"), "v1.2.json");
  assert.equal(fullFileName("会议.纪要", "txt"), "会议.纪要.txt");
  assert.equal(fullFileName("a.", "txt"), "a..txt");
});

test("图片和文档不能当文本新建", () => {
  assert.ok(isBinaryName("图.png") && isBinaryName("报告.DOCX"));
  assert.ok(!isBinaryName("a.csv") && !isBinaryName("a.svg"));
});
