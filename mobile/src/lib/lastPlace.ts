// 关掉应用时停在哪里。重新打开后回到同一个文件夹或同一篇笔记。
// 只存在这台手机。记相对笔记本的路径：应用更新后，iOS 上的绝对路径会变。

/** 从笔记本首页往里，依次打开的文件夹、笔记和图片。搜索、设置这些页面不记。 */
export interface Step { kind: "dir" | "note" | "image"; path: string }
export interface Place { book: string; steps: Step[] }

const KINDS = ["dir", "note", "image"];
/** 从笔记里的链接能一直点下去，只留最近的这么多层。 */
export const DEEPEST = 20;

export function placeOf(root: string, name: string, stack: { kind: string; path?: string }[]): Place {
  const steps = stack
    .filter((s): s is Step => KINDS.includes(s.kind) && !!s.path?.startsWith(`${root}/`))
    .map((s) => ({ kind: s.kind, path: s.path.slice(root.length + 1) }));
  return { book: name, steps: steps.slice(-DEEPEST) };
}

/** 存坏了、或者路径会跑到笔记本外面的，都当作没有记录。 */
export function parsePlace(raw: string | null): Place | null {
  try {
    const value = JSON.parse(raw ?? "null") as Place | null;
    if (typeof value?.book !== "string" || !Array.isArray(value.steps)) return null;
    const good = value.steps.every((s) =>
      KINDS.includes(s?.kind) && typeof s.path === "string" && s.path !== "" && !s.path.split("/").some((p) => p === "" || p === "." || p === ".."));
    return good ? { book: value.book, steps: value.steps.slice(-DEEPEST) } : null;
  } catch {
    return null;
  }
}
