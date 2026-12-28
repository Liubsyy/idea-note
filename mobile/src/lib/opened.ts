// 每篇笔记最后一次打开的时间，“最近笔记”用它和修改时间一起排。
// 只存在这台手机。记相对笔记本的路径：应用更新后，iOS 上的绝对路径会变。

import type { Overview } from "./fs";

/** 笔记本名 → 笔记的相对路径 → 打开时间（毫秒）。 */
export type Opened = Record<string, Record<string, number>>;

const KEY = "idea-note-mobile:opened";
/** 每个笔记本只留最近这么多条，够排出“最近笔记”就行。 */
export const KEEP = 50;

export function parseOpened(raw: string | null): Opened {
  const out: Opened = {};
  try {
    const value: unknown = JSON.parse(raw ?? "{}");
    for (const [book, notes] of Object.entries(value ?? {})) {
      const good = Object.entries(notes ?? {}).filter((e): e is [string, number] => Number.isSafeInteger(e[1]) && (e[1] as number) >= 0);
      if (good.length) out[book] = Object.fromEntries(good);
    }
  } catch {
    // 存坏了就重新开始记。
  }
  return out;
}

export function withOpened(all: Opened, book: string, note: string, at: number): Opened {
  const newest = Object.entries({ ...all[book], [note]: at }).sort((a, b) => b[1] - a[1]).slice(0, KEEP);
  return { ...all, [book]: Object.fromEntries(newest) };
}

/** 笔记或文件夹改名、移动之后，记录跟着走。 */
export function withMoved(all: Opened, book: string, from: string, to: string): Opened {
  if (!all[book]) return all;
  const moved = Object.entries(all[book]).map(([note, at]) =>
    [note === from || note.startsWith(`${from}/`) ? to + note.slice(from.length) : note, at] as const);
  return { ...all, [book]: Object.fromEntries(moved) };
}

export function withoutBook(all: Opened, book: string): Opened {
  const { [book]: _gone, ...rest } = all;
  return rest;
}

export function withBookRenamed(all: Opened, from: string, to: string): Opened {
  const { [from]: notes, ...rest } = all;
  return notes ? { ...rest, [to]: notes } : all;
}

const read = () => parseOpened(localStorage.getItem(KEY));
const write = (all: Opened) => localStorage.setItem(KEY, JSON.stringify(all));
const basename = (root: string) => root.slice(root.lastIndexOf("/") + 1);
const within = (root: string, path: string) => path.slice(root.length + 1);

export const noteOpened = (root: string, path: string) => write(withOpened(read(), basename(root), within(root, path), Date.now()));
export const openedMoved = (root: string, from: string, to: string) => write(withMoved(read(), basename(root), within(root, from), within(root, to)));
export const openedBookRenamed = (from: string, to: string) => write(withBookRenamed(read(), from, to));
export const forgetOpened = (root: string) => write(withoutBook(read(), basename(root)));

/** 这个笔记本里各篇笔记的打开时间。 */
export const openedIn = (root: string) => read()[basename(root)] ?? {};

/** 上次读到的“最近笔记”，按刚才打开过的先排好，重新读完时列表不会再跳。 */
export function reorder(recent: Overview["recent"], root: string, opened = openedIn(root)): Overview["recent"] {
  return recent
    .map((r) => ({ ...r, at: Math.max(r.at, opened[within(root, r.path)] ?? 0) }))
    .sort((a, b) => b.at - a.at);
}
