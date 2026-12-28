// 助手改笔记时的纯计算：路径能不能碰、改完是什么样、有没有弄丢加密内容。

import { diffLines } from "diff";
import { docFromString, scanSecrets } from "../crypto/secretBlock.ts";
import { resolvePathWithinWorkspace } from "../workspacePath.ts";

export interface DiffRow { type: "add" | "del"; text: string }
export interface DiffView { added: number; removed: number; rows: DiffRow[] }

/** 只列出增加和删除的行。 */
export function computeLineDiff(before: string, after: string): DiffView {
  const rows: DiffRow[] = [];
  for (const part of diffLines(before, after)) {
    if (!part.added && !part.removed) continue;
    for (const text of part.value.replace(/\n$/, "").split("\n")) rows.push({ type: part.added ? "add" : "del", text });
  }
  const added = rows.filter((r) => r.type === "add").length;
  return { added, removed: rows.length - added, rows };
}

/** 模型给的路径换成绝对路径。只能在笔记本里，隐藏的文件（.git、加密口令、分享记录）不让碰。 */
export function notePath(root: string, input: string): string {
  const resolved = resolvePathWithinWorkspace(root, input);
  if (!resolved.ok) throw new Error("路径不在当前笔记本里");
  if (resolved.path.slice(root.length).split("/").some((part) => part.startsWith("."))) throw new Error("隐藏的文件和文件夹不能读写");
  return resolved.path;
}

/** 算出改完的内容；做不到时抛出能让模型看懂的原因。 */
export function editedText(tool: string, args: Record<string, unknown>, before: string): string {
  let after: string;
  if (tool === "write_note") {
    if (typeof args.content !== "string") throw new Error("write_note 需要 content 字符串");
    after = args.content;
  } else {
    const { old_string: from, new_string: to } = args;
    if (typeof from !== "string" || typeof to !== "string") throw new Error("edit_note 需要 old_string 和 new_string 字符串");
    if (!from) throw new Error("old_string 不能为空");
    const count = before.split(from).length - 1;
    if (!count) throw new Error("笔记里找不到 old_string，没有修改。先用 read_note 读取最新内容");
    if (count > 1 && args.replace_all !== true) throw new Error(`old_string 在笔记里出现了 ${count} 次，多带几行上下文，或者设置 replace_all`);
    // 不用 replace：它会把 $& 这样的内容当成特殊写法。
    after = before.split(from).join(to);
  }
  if (after === before) throw new Error("改完和原来一样，没有修改");
  const doc = docFromString(before);
  const lost = scanSecrets(doc).some((s) => !after.includes(before.slice(s.from, s.to)));
  if (lost) throw new Error("笔记里的加密内容要原样保留，密文改动一个字就打不开。改用 edit_note 只修改其他部分");
  return after;
}
