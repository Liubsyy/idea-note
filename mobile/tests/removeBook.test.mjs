import assert from "node:assert/strict";
import { test } from "node:test";
import { removeRisk, sameName } from "../src/lib/removeBook.ts";

const status = (part) => ({
  remote: "https://github.com/me/notes.git", username: null, platform: "github",
  changes: [], total: 0, conflicts: 0, unpushed: false, last_sync: 1, ...part,
});
const change = (path) => ({ path, added: 1, removed: 0, gone: false, conflict: false });

test("只有确定远端有一样的内容，才算已同步", () => {
  assert.deepEqual(removeRisk(status({})), { kind: "synced" });
  // 改了又改回来：有提交没推送，但内容没有差别。
  assert.deepEqual(removeRisk(status({ unpushed: true })), { kind: "synced" });
  assert.deepEqual(removeRisk(status({ remote: null })), { kind: "only" });
  assert.deepEqual(removeRisk(status({ last_sync: null })), { kind: "only" });
  assert.deepEqual(removeRisk(null), { kind: "only" });
});

test("没同步的修改列出前几个，数量用总数", () => {
  const changes = ["工作/会议.md", "图.png", "1.2 版.markdown", "丁.md"].map(change);
  assert.deepEqual(removeRisk(status({ changes, total: 250 })), { kind: "unsynced", total: 250, names: ["会议", "图.png", "1.2 版"] });
});

test("输入名字确认", () => {
  assert.ok(sameName(" 我的笔记 ", "我的笔记"));
  assert.ok(sameName("caf\u00e9", "cafe\u0301"));
  assert.ok(!sameName("", "我的笔记") && !sameName("Notes", "notes"));
});
