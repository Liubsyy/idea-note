import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";

registerHooks({
  resolve: (name, context, next) =>
    name === "@tauri-apps/api/core" ? { url: "data:text/javascript,export const invoke = () => {}", shortCircuit: true } : next(name, context),
});
const { repoNameFrom, sameRepo } = await import("../src/lib/accounts.ts");

test("笔记本名字换成 平台能用的仓库名", () => {
  assert.equal(repoNameFrom("my-notes"), "my-notes");
  assert.equal(repoNameFrom("工作 notes 2026"), "notes-2026");
  assert.equal(repoNameFrom("示例笔记本"), "my-notes");
  assert.equal(repoNameFrom(".hidden."), "hidden");
});

test("认出同一个仓库", () => {
  assert.ok(sameRepo("https://github.com/Me/Notes.git", "https://github.com/me/notes/"));
  assert.ok(!sameRepo("https://github.com/me/notes", "https://github.com/me/notes2"));
});
