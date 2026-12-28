// 插入的图片和附件存到哪里。每个笔记本分开设置，规则和电脑版相同，只是没有“绝对目录”：
// 手机上的应用只能写自己的目录，而且应用更新后绝对路径会变。

/** project：从笔记本根目录算起；relative：从笔记所在的目录算起。 */
export type FileBase = "project" | "relative";
export type FileKind = "image" | "attachment";
export interface FileDir {
  base: FileBase;
  /** 子目录，不带首尾的斜杠。空的就直接放在 base 里。 */
  sub: string;
}
export type FileDirs = Record<FileKind, FileDir>;

/** 与电脑版的默认目录一致，两端插入的图片放在同一处。 */
export const DEFAULT_DIRS: FileDirs = {
  image: { base: "project", sub: "assets/images" },
  attachment: { base: "project", sub: "assets/files" },
};

/** 整理填写的子目录，如“/图片\\2026/”变成“图片/2026”。不能用时抛出原因。 */
export function cleanSub(input: string): string {
  const parts = input.split(/[\\/]+/).map((p) => p.trim()).filter((p) => p && p !== ".");
  if (parts.includes("..")) throw new Error("不能用 .. 指到上一级");
  if (parts.some((p) => p.startsWith("."))) throw new Error("文件夹名字不能以点开头，否则会被当成隐藏文件");
  if (parts.some((p) => /[:<>]/.test(p))) throw new Error("文件夹名字里不能有 : < >");
  return parts.join("/");
}

const parseDir = (value: unknown, fallback: FileDir): FileDir => {
  const { base, sub } = (value ?? {}) as Partial<Record<keyof FileDir, unknown>>;
  if ((base !== "project" && base !== "relative") || typeof sub !== "string") return fallback;
  try {
    return { base, sub: cleanSub(sub) };
  } catch {
    return fallback;
  }
};

/** 笔记本名 → 设置。 */
export function parseFileDirs(value: unknown): Record<string, FileDirs> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([book, dirs]) => [book, {
    image: parseDir(dirs?.image, DEFAULT_DIRS.image),
    attachment: parseDir(dirs?.attachment, DEFAULT_DIRS.attachment),
  }]));
}

export const BASE_NAMES: Record<FileBase, string> = { project: "笔记本根目录", relative: "笔记所在目录" };
export const dirLabel = ({ base, sub }: FileDir) => BASE_NAMES[base] + (sub && `/${sub}`);
