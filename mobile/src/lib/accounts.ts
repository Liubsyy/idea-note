// src-tauri/src/accounts.rs 里的 GitHub、Gitee 登录和仓库命令。

import { invoke } from "@tauri-apps/api/core";

export type Platform = "github" | "gitee";
export const PLATFORM_NAMES: Record<Platform, string> = { github: "GitHub", gitee: "Gitee" };

export interface AccountInfo {
  platform: Platform;
  /** 应用里填好了登录配置；没填时只能手填地址和令牌。 */
  configured: boolean;
  /** 登录时要显示验证码，由用户到网页上输入。 */
  device: boolean;
  login: string | null;
  /** 官网地址，如 https://github.com */
  web: string;
}

export interface Repo {
  /** 在 Gitee 上可以是中文，和网址里的不一定相同。 */
  name: string;
  full_name: string;
  private: boolean;
  url: string;
  pushed_at: string | null;
  writable: boolean;
}

export const accountList = () => invoke<AccountInfo[]>("account_list");
/** 开始登录，结果由 account-login 事件送回来。返回验证码时，要由用户打开网页输入；返回 null 表示已经打开浏览器。 */
export const accountLogin = (platform: Platform) => invoke<string | null>("account_login", { platform });
/** 打开 GitHub 上输入验证码的页面。 */
export const githubEnterCode = () => invoke<void>("github_enter_code");
export const accountLogout = (platform: Platform) => invoke<void>("account_logout", { platform });
/** null：还没有在 GitHub 上授权 Idea Note 访问任何仓库。 */
export const accountRepos = (platform: Platform) => invoke<Repo[] | null>("account_repos", { platform });
export const accountCreateRepo = (platform: Platform, name: string) => invoke<Repo>("account_create_repo", { platform, name });
/** 只有 GitHub 能选择授权哪些仓库；Gitee 一次授权账号下的全部仓库。 */
export const githubChooseRepos = () => invoke<void>("github_choose_repos");

/** 仓库网址里的名字只能用字母、数字、点、横线和下划线。 */
export function repoNameFrom(book: string): string {
  const name = book.replace(/[^\w.-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  return /[A-Za-z0-9]/.test(name) ? name : "my-notes";
}

/** 是不是同一个仓库，不管大小写和结尾的 .git。 */
export const sameRepo = (a: string, b: string) => {
  const plain = (url: string) => url.replace(/\/+$/, "").replace(/\.git$/i, "").toLowerCase();
  return plain(a) === plain(b);
};
