// 笔记里的合并冲突。标记由 src-tauri/src/git.rs 写入，两边的名字要一致：
//
//     <<<<<<< 本机
//     手机上的内容
//     =======
//     远端的内容
//     >>>>>>> 远端
//
// 正文里本来就有一行 ======= 时，标记会更长，三处长度总是相同。

import { isCloseFenceFor, openingFenceOf, type FenceMarker } from "./codeRun/fenceAttrs.ts";

export type Choice = "ours" | "theirs" | "both";

export type Part =
  | { kind: "text"; lines: string[] }
  | { kind: "conflict"; ours: string[]; theirs: string[]; raw: string[] };

type Conflict = Extract<Part, { kind: "conflict" }>;
type Fence = FenceMarker | null;

const START = /^(<{7,}) 本机\r?$/;

export const hasConflicts = (text: string): boolean =>
  /^<{7,} 本机\r?$/m.test(text) && splitConflicts(text).some((p) => p.kind === "conflict");

/** 从第 i 行开始的一处冲突；标记不完整时返回 null，按普通文字处理。 */
function conflictAt(lines: string[], i: number): Conflict | null {
  const size = START.exec(lines[i])?.[1].length;
  if (!size) return null;
  const find = (mark: string, from: number) => {
    for (let k = from; k < lines.length; k++) if (lines[k].replace(/\r$/, "") === mark) return k;
    return -1;
  };
  const middle = find("=".repeat(size), i + 1);
  const end = middle < 0 ? -1 : find(`${">".repeat(size)} 远端`, middle + 1);
  if (end < 0) return null;
  return {
    kind: "conflict",
    ours: lines.slice(i + 1, middle),
    theirs: lines.slice(middle + 1, end),
    raw: lines.slice(i, end + 1),
  };
}

/** 读过这些行之后，处在哪个代码围栏里。 */
function fenceAfter(fence: Fence, lines: string[]): Fence {
  for (const line of lines) {
    if (!fence) fence = openingFenceOf(line);
    else if (isCloseFenceFor(line, fence)) fence = null;
  }
  return fence;
}

/**
 * 把正文分成普通文字和冲突。冲突落在代码围栏里时，扩大到整个围栏：加密块的密文
 * 只留下一半就再也解不开，代码块两边各取一段也没有意义。
 */
export function splitConflicts(text: string): Part[] {
  const lines = text.split("\n");
  const items: (string | Conflict)[] = [];
  for (let i = 0; i < lines.length; i++) {
    const conflict = conflictAt(lines, i);
    items.push(conflict ?? lines[i]);
    if (conflict) i += conflict.raw.length - 1;
  }

  const parts: Part[] = [];
  let plain: string[] = [];
  let fence: Fence = null;
  let opened = 0; // 当前围栏的第一行在 plain 里的位置
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (typeof item === "string") {
      const next = fenceAfter(fence, [item]);
      if (!fence && next) opened = plain.length;
      fence = next;
      plain.push(item);
      continue;
    }
    const before = fence ? plain.slice(opened) : [];
    let ours = fenceAfter(fence, item.ours);
    let theirs = fenceAfter(fence, item.theirs);
    const whole: Conflict = {
      kind: "conflict",
      ours: [...before, ...item.ours],
      theirs: [...before, ...item.theirs],
      raw: [...before, ...item.raw],
    };
    let end = i;
    while ((ours || theirs) && end + 1 < items.length) {
      const next = items[++end];
      const [a, b, raw] = typeof next === "string" ? [[next], [next], [next]] : [next.ours, next.theirs, next.raw];
      whole.ours.push(...a);
      whole.theirs.push(...b);
      whole.raw.push(...raw);
      ours = fenceAfter(ours, a);
      theirs = fenceAfter(theirs, b);
    }
    // 围栏一直没有结束，扩大没有意义，只处理标记里的内容。
    const closed = !ours && !theirs;
    if (closed && fence) plain = plain.slice(0, opened);
    if (plain.length) parts.push({ kind: "text", lines: plain });
    parts.push(closed ? whole : item);
    plain = [];
    opened = 0;
    if (closed) {
      fence = null;
      i = end;
    } else {
      fence = fenceAfter(fence, item.ours);
    }
  }
  if (plain.length) parts.push({ kind: "text", lines: plain });
  return parts;
}

/** 处理第 index 处冲突（从 0 数），其余的保持原样。 */
export function settleConflict(text: string, index: number, choice: Choice): string {
  let seen = -1;
  return splitConflicts(text)
    .flatMap((part) => {
      if (part.kind === "text") return part.lines;
      if (++seen !== index) return part.raw;
      if (choice === "ours") return part.ours;
      return choice === "theirs" ? part.theirs : [...part.ours, ...part.theirs];
    })
    .join("\n");
}
