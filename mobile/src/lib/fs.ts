import { tr } from "../i18n/core.ts";
// Thin typed wrappers around the Rust file commands defined in
// src-tauri/src/lib.rs. 拷贝自电脑版，去掉了手机上没有的命令，加了手机版的笔记本命令。

import { invoke } from "@tauri-apps/api/core";
import { abortable, throwIfAborted } from "./ai/cancellation";
import { openedIn } from "./opened";

export interface FileNode {
  name: string;
  path: string;
  is_dir: boolean;
  children?: FileNode[] | null;
  /** Last-modified time in epoch milliseconds (files only). */
  mtime?: number | null;
  /** First content line of a markdown note (sidebar notes-mode preview). */
  excerpt?: string | null;
  /** The entry itself is a symlink (`is_dir` describes its target). */
  is_symlink?: boolean;
}

/** One `search_notes` match: filename hits have `line: null`, content hits
 *  carry the 1-based line number and a trimmed snippet. */
export interface SearchHit {
  path: string;
  name: string;
  line: number | null;
  snippet: string | null;
  /** 手机版加的：这个文件里一共有几行匹配。 */
  total: number;
}

export function searchNotes(dir: string, query: string, signal?: AbortSignal): Promise<SearchHit[]> {
  return abortable(signal, async () => {
    const requestId = crypto.randomUUID();
    const cancel = () => {
      void invoke("cancel_note_search", { requestId }).catch((error) => {
        console.warn(tr("无法取消笔记搜索"), error);
      });
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      // Registration acknowledges the ID before any scan starts. If stop
      // beats registration, the finally block cancels the newly registered ID.
      await invoke("prepare_note_search", { requestId });
      throwIfAborted(signal);
      return await invoke<SearchHit[]>("search_notes", { dir, query, requestId });
    } finally {
      signal?.removeEventListener("abort", cancel);
      cancel();
    }
  });
}

export const readFile = (path: string) =>
  invoke<string>("read_file", { path });

/** Cheap stat (mtime in epoch ms + byte size) for detecting external changes
 *  without reading the file. Returns null when it's gone or unreadable. */
export async function fileStat(
  path: string,
): Promise<{ mtime: number; size: number } | null> {
  try {
    const [mtime, size] = await invoke<[number, number]>("file_stat", { path });
    return { mtime, size };
  } catch {
    return null;
  }
}

/** Whether `path` is a directory (for bare OS paths, e.g. drag-and-drop). */
export const pathIsDir = (path: string) => invoke<boolean>("is_dir", { path });

export const writeFile = (path: string, content: string) =>
  invoke<void>("write_file", { path, content });

let pathsCreated: (paths: string[]) => void = () => {};
/** Register the one listener told about paths the app itself just created
 *  (new, pasted, dropped, renamed or moved files), so the store can add them
 *  to git. */
export function onPathsCreated(listener: (paths: string[]) => void): void {
  pathsCreated = listener;
}
/** Report paths the app created by other means (e.g. saving a draft). */
export function notifyPathsCreated(paths: (string | null | undefined)[]): void {
  const created = paths.filter((p): p is string => !!p);
  if (created.length) pathsCreated(created);
}
/** Resolve a creating command and report what it created. */
export async function reportCreated<T extends string | string[] | null>(request: Promise<T>): Promise<T> {
  const result = await request;
  notifyPathsCreated(Array.isArray(result) ? result : [result]);
  return result;
}

/** Write raw bytes into `dir/name` (created if needed; clashes get a " 2"
 *  suffix). Returns the path actually written. Backs pasting an image blob. */
export const writeBinaryFile = (dir: string, name: string, data: number[]) =>
  reportCreated(invoke<string>("write_binary_file", { dir, name, data }));

/** 把已有的文件复制到目录里，重名时加编号。返回实际写入的路径。 */
export const saveFileToDir = (src: string, dir: string, name: string) =>
  reportCreated(invoke<string>("save_file_to_dir", { src, dir, name }));

export const createFile = (dir: string, name: string) =>
  reportCreated(invoke<string>("create_file", { dir, name }));

export const createFolder = (dir: string, name: string) =>
  invoke<string>("create_folder", { dir, name });

export const renamePath = (path: string, newName: string) =>
  reportCreated(invoke<string>("rename", { path, newName }));

/** Move `path` into `destDir`, keeping its name. Returns the new path. */
export const movePath = (path: string, destDir: string) =>
  reportCreated(invoke<string>("move_path", { path, destDir }));

export const deletePath = (path: string) => invoke<void>("delete", { path });

/** Depth-first lookup of a node by its path within a file tree. */
export function findNode(nodes: FileNode[], path: string): FileNode | null {
  for (const node of nodes) {
    if (node.path === path) return node;
    if (node.children) {
      const found = findNode(node.children, path);
      if (found) return found;
    }
  }
  return null;
}

/** True for markdown files (the only type that gets live-preview + toolbar). */
export const isMarkdownFile = (path: string) => /\.(md|markdown)$/i.test(path);

/** True for image files we can display directly in an <img>. */
export const isImageFile = (path: string) =>
  /\.(png|jpe?g|gif|webp|bmp|svg|avif|ico)$/i.test(path);

export const isSvgFile = (path: string) => /\.svg$/i.test(path);

/** SVG remains an image for embeds/icons, but its document is editable text. */
export const isBinaryImageFile = (path: string) =>
  isImageFile(path) && !isSvgFile(path);

/** Basename helper that works for both `/` and `\` separators. */
export function basename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** Parent directory of a path. */
export function dirname(path: string): string {
  const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return idx >= 0 ? path.slice(0, idx) : path;
}

/* ------------------------------ 手机版的笔记本 ------------------------------ */

export interface Book {
  name: string;
  path: string;
  /** 关联的远程仓库地址；只存在手机上的笔记本是 null。 */
  remote: string | null;
}

/** 首页和子目录里的一行。 */
export interface Entry {
  name: string;
  path: string;
  is_dir: boolean;
  mtime: number;
  /** 文件夹里直接有几项。 */
  items: number;
  todos: number;
  locked: boolean;
}

export interface Folder { name: string; path: string; depth: number }

/** 最近笔记和用到的标签。at 是最后一次打开或修改的时间，line 是原样的 Markdown。 */
export interface Overview {
  recent: { path: string; at: number; line: string; todos: number; locked: boolean }[];
  tags: { name: string; count: number }[];
}

export const listBooks = () => invoke<Book[]>("books_list");
export const createBook = (name: string) => invoke<Book>("book_create", { name });
export const renameBook = (name: string, newName: string) => invoke<Book>("book_rename", { name, newName });
/** 只删手机上的这一份，远程仓库不受影响。 */
export const removeBook = (name: string) => invoke<void>("book_remove", { name });
export const browse = (path: string) => invoke<Entry[]>("browse", { path });
export const bookOverview = (path: string) => invoke<Overview>("book_overview", { path, opened: openedIn(path) });
export const listFolders = (path: string) => invoke<Folder[]>("list_folders", { path });
