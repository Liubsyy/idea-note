// 从手机上删除笔记本之前，判断会丢掉什么。

import type { GitStatus } from "./git";

export type RemoveRisk =
  /** 远端有一样的内容。 */
  | { kind: "synced" }
  /** 有修改还没推送，names 是其中几个文件。 */
  | { kind: "unsynced"; total: number; names: string[] }
  /** 没有别的副本，或者查不出来有没有。 */
  | { kind: "only" };

const SHOWN = 3;

/** status 为 null 表示没查出来，按最坏的情况提醒。 */
export function removeRisk(status: GitStatus | null): RemoveRisk {
  // 从来没有同步成功过，远端不一定有东西。
  if (!status?.remote || !status.last_sync) return { kind: "only" };
  if (!status.total) return { kind: "synced" };
  const names = status.changes.slice(0, SHOWN).map((c) => c.path.replace(/^.*\//, "").replace(/\.(md|markdown)$/i, ""));
  return { kind: "unsynced", total: status.total, names };
}

/** 输入的名字对不对。同一个字在文件名和输入法里可能是不同的 Unicode 写法。 */
export const sameName = (typed: string, name: string) => typed.trim().normalize() === name.trim().normalize();
