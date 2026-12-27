import assert from "node:assert/strict";
import { test } from "node:test";
import { bookHues, bookInitial, HUES } from "../src/lib/bookBadge.ts";

test("笔记本的颜色互不相同，和排列顺序无关", () => {
  const names = ["测试", "示例笔记本", "工作", "生活", "notes", "日记", "读书", "旅行"];
  const hues = bookHues(names);
  assert.equal(new Set(hues.values()).size, HUES);
  assert.deepEqual([...bookHues([...names].reverse())].sort(), [...hues].sort());
  const more = bookHues([...names, "第九个", "测试"]);
  assert.equal(more.size, 9);
  assert.ok([...more.values()].every((h) => h >= 0 && h < HUES));
});

test("色块上的字", () => {
  assert.equal(bookInitial("测试"), "测");
  assert.equal(bookInitial("my-notes"), "M");
  assert.equal(bookInitial("《读书》"), "读");
  assert.equal(bookInitial("🌱"), "🌱");
});
