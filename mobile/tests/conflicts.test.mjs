import assert from "node:assert/strict";
import test from "node:test";
import { hasConflicts, settleConflict, splitConflicts } from "../src/lib/conflicts.ts";

const mark = (ours, theirs, n = 7) =>
  `${"<".repeat(n)} 本机\n${ours}${"=".repeat(n)}\n${theirs}${">".repeat(n)} 远端\n`;

test("逐处选择，没选的保持原样", () => {
  const text = `头\n${mark("手机\n", "电脑\n")}中\n${mark("", "电脑 2\n")}尾\n`;
  assert.equal(settleConflict(text, 0, "ours"), `头\n手机\n中\n${mark("", "电脑 2\n")}尾\n`);
  assert.equal(settleConflict(text, 1, "theirs"), `头\n${mark("手机\n", "电脑\n")}中\n电脑 2\n尾\n`);
  assert.equal(settleConflict(settleConflict(text, 0, "both"), 0, "ours"), "头\n手机\n电脑\n中\n尾\n");
  assert.equal(settleConflict(text, 9, "ours"), text);
});

test("不完整的标记和其他工具的标记不算冲突", () => {
  assert.equal(hasConflicts("<<<<<<< 本机\n甲\n=======\n乙\n"), false);
  assert.equal(hasConflicts(mark("甲\n", "乙\n").replace("本机", "HEAD")), false);
  assert.equal(hasConflicts(mark("甲\n", "乙\n").replaceAll("\n", "\r\n")), true);
});

test("正文里的等号下划线不会被当成分隔", () => {
  const text = mark("手机\n=======\n", "电脑\n=======\n", 8);
  assert.equal(settleConflict(text, 0, "ours"), "手机\n=======\n");
  assert.equal(settleConflict(text, 0, "theirs"), "电脑\n=======\n");
});

test("加密块整块地选，都留下时是两个完整的块", () => {
  const open = "```secret {v=1, key=k1, id=a}";
  const text = `头\n${open}\n${mark("AAA\nBBB\n", "CCC\n")}\`\`\`\n尾\n`;
  assert.equal(splitConflicts(text).filter((p) => p.kind === "conflict").length, 1);
  assert.equal(settleConflict(text, 0, "ours"), `头\n${open}\nAAA\nBBB\n\`\`\`\n尾\n`);
  assert.equal(settleConflict(text, 0, "both"), `头\n${open}\nAAA\nBBB\n\`\`\`\n${open}\nCCC\n\`\`\`\n尾\n`);
  // 围栏的第一行也在冲突里。
  const all = `${mark("```secret {id=a}\nAAA\n", "```secret {id=b}\nCCC\n")}\`\`\`\n尾\n`;
  assert.equal(settleConflict(all, 0, "both"), "```secret {id=a}\nAAA\n```\n```secret {id=b}\nCCC\n```\n尾\n");
});

test("一个代码块里的几处冲突合成一处", () => {
  const text = `\`\`\`js\n1\n${mark("a\n", "b\n")}2\n${mark("c\n", "d\n")}\`\`\`\n${mark("x\n", "y\n")}`;
  assert.equal(splitConflicts(text).filter((p) => p.kind === "conflict").length, 2);
  assert.equal(settleConflict(text, 0, "theirs"), `\`\`\`js\n1\nb\n2\nd\n\`\`\`\n${mark("x\n", "y\n")}`);
});

test("没有结束的代码块不会吞掉后面的正文", () => {
  const text = `${mark("```\n甲\n", "乙\n")}尾\n`;
  assert.equal(settleConflict(text, 0, "theirs"), "乙\n尾\n");
});
