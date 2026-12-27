// src-tauri/src/git.rs 里的同步命令。一次同步由 store/useSyncStore.ts 按顺序调用。

import { Channel, invoke } from "@tauri-apps/api/core";
import type { Platform } from "./accounts";
import type { Book } from "./fs";

export interface Change {
  /** 相对笔记本根目录。 */
  path: string;
  added: number;
  removed: number;
  gone: boolean;
  conflict: boolean;
}

export interface GitStatus {
  remote: string | null;
  username: string | null;
  /** 用哪个平台的账号同步；null 是手填的令牌。 */
  platform: Platform | null;
  /** 还没推送的修改，有冲突的在前。文件很多时只列出一部分，总数看 total。 */
  changes: Change[];
  total: number;
  conflicts: number;
  unpushed: boolean;
  last_sync: number | null;
}

export interface CloneProgress { received: number; total: number; bytes: number }

/** same：没有新内容；deferred：远端改了正在编辑的笔记；unresolved：上次的冲突还没选完。 */
export type Merged = "same" | "updated" | "deferred" | "unresolved";
export type Pushed = "done" | "rejected" | "unresolved";

export const gitStatus = (path: string) => invoke<GitStatus>("git_status", { path });
export const gitCommit = (path: string, message: string) => invoke<boolean>("git_commit", { path, message });
export const gitFetch = (path: string) => invoke<void>("git_fetch", { path });
export const gitMerge = (path: string, message: string, editing: string | null) =>
  invoke<Merged>("git_merge", { path, message, editing });
export const gitPush = (path: string) => invoke<Pushed>("git_push", { path });

/** 手填的用户名和令牌，或者登录好的平台账号。 */
export type Credentials = readonly [username: string, token: string, platform: Platform | null];
export const using = (platform: Platform): Credentials => ["", "", platform];

export const gitAttach = (path: string, url: string, ...[username, token, platform]: Credentials) =>
  invoke<void>("git_attach", { path, url, username, token, platform });
export const gitSetLogin = (path: string, ...[username, token, platform]: Credentials) =>
  invoke<void>("git_set_login", { path, username, token, platform });

export function gitClone(url: string, username: string, token: string, platform: Platform | null, onProgress: (p: CloneProgress) => void): Promise<Book> {
  const channel = new Channel<CloneProgress>();
  channel.onmessage = onProgress;
  return invoke<Book>("git_clone", { url, username, token, platform, onProgress: channel });
}

/** 和电脑版相同的提交说明。 */
export const syncMessage = () => `sync: ${new Date().toLocaleString("zh-CN", { hour12: false })}`;

/** 界面上显示的地址，不带 https:// 和 .git。 */
export const shortUrl = (url: string) => url.replace(/^https?:\/\//, "").replace(/\.git$/, "");
