import assert from "node:assert/strict";
import test from "node:test";
import { countWords, markTerms, plainText } from "../src/lib/plainText.ts";

test("列表里的文字去掉 Markdown 标记", () => {
  assert.equal(plainText("- [ ] 买 **牛奶** 和[清单](<./a b.md>)"), "买 牛奶 和清单");
  assert.equal(plainText("> [!TIP] 提示"), "提示");
  assert.equal(plainText("| 物品 | 价格 |"), "物品  价格");
  assert.equal(plainText("![](<assets/images/a.png>)"), "图片");
  // 标签和普通的减号、井号要留着。
  assert.equal(plainText("`#日常` a-b #1"), "#日常 a-b #1");
});

test("字数不算密文、表格分隔线和代码围栏", () => {
  assert.equal(countWords("# 标题\n\n正 文\n\n| 甲 | 乙 |\n| --- | :-: |\n"), 6);
  assert.equal(countWords("正文\n```secret {v=1}\nabcdef\n```\n后面\n"), 4);
  assert.equal(countWords("```js\nab\n```\n"), 2);
  assert.equal(countWords(""), 0);
});

test("多个搜索词都标出来，特殊字符按原文匹配", () => {
  const hits = (text, q) => markTerms(text, q).filter((p) => p.hit).map((p) => p.text);
  assert.deepEqual(hits("Tauri 的图片，tauri", "tauri 图片"), ["Tauri", "图片", "tauri"]);
  assert.deepEqual(hits("C++ (a.b) axb", "c++ a.b"), ["C++", "a.b"]);
  assert.equal(markTerms("a.b 图片", "图").map((p) => p.text).join(""), "a.b 图片");
});
