import assert from "node:assert/strict";
import { test } from "node:test";
import { computeLineDiff, editedText, notePath } from "../src/lib/ai/noteEdit.ts";

test("只能碰笔记本里看得见的文件", () => {
  assert.equal(notePath("/nb/甲", "工作/a.md"), "/nb/甲/工作/a.md");
  assert.equal(notePath("/nb/甲", "/nb/甲/a.md"), "/nb/甲/a.md");
  for (const bad of ["../乙/a.md", "/nb/乙/a.md", "/nb/甲2/a.md", ".git/config", ".ideanote/vault.json", "工作/../../乙/a.md", ""])
    assert.throws(() => notePath("/nb/甲", bad), undefined, bad);
});

test("替换要准确，说不清是哪一处就不改", () => {
  const edit = (args, before) => editedText("edit_note", args, before);
  assert.equal(edit({ old_string: "二", new_string: "$&2" }, "一\n二\n三"), "一\n$&2\n三");
  assert.throws(() => edit({ old_string: "四", new_string: "x" }, "一"), /找不到/);
  assert.throws(() => edit({ old_string: "一", new_string: "x" }, "一一"), /2 次/);
  assert.equal(edit({ old_string: "一", new_string: "x", replace_all: true }, "一一"), "xx");
  assert.throws(() => edit({ old_string: "", new_string: "x" }, "一"));
  assert.throws(() => edit({ old_string: "一", new_string: "一" }, "一"), /一样/);
});

test("不会弄丢加密内容", () => {
  const secret = "```secret {id=b1, v=1, key=k1, alg=xchacha20poly1305}\nQUJDREVGR0g=\n```";
  const note = `# 标题\n\n${secret}\n\n结尾`;
  assert.throws(() => editedText("write_note", { content: "# 新标题" }, note), /加密/);
  assert.throws(() => editedText("edit_note", { old_string: "QUJD", new_string: "QUJE" }, note), /加密/);
  assert.equal(editedText("write_note", { content: `新的\n\n${secret}` }, note), `新的\n\n${secret}`);
});

test("改动只列出不同的行", () => {
  assert.deepEqual(computeLineDiff("一\n二\n三\n", "一\n2\n三\n四\n"), {
    added: 2, removed: 1, rows: [{ type: "del", text: "二" }, { type: "add", text: "2" }, { type: "add", text: "四" }],
  });
});
