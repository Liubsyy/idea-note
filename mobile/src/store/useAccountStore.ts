// GitHub、Gitee 账号。登录在系统浏览器里完成，结果由后端用事件送回来。

import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { accountList, accountLogin, accountLogout, PLATFORM_NAMES, type AccountInfo, type Platform } from "../lib/accounts";
import { useAppStore } from "./useAppStore";

interface AccountState {
  accounts: AccountInfo[];
  /** 正在等用户在网页上登录。 */
  signing: Platform | null;
  /** 要用户在网页上输入的验证码。 */
  code: string | null;
  error: string;
  load: () => Promise<void>;
  signIn: (platform: Platform) => Promise<void>;
  /** 不再等这次登录。已经登录的账号不受影响。 */
  stopWaiting: () => void;
  signOut: (platform: Platform) => Promise<void>;
}

const withLogin = (accounts: AccountInfo[], platform: Platform, login: string | null) =>
  accounts.map((a) => (a.platform === platform ? { ...a, login } : a));

/** 第几次登录。连着点两次时，只认最后一次的验证码。 */
let attempt = 0;

export const useAccountStore = create<AccountState>((set) => ({
  accounts: [],
  signing: null,
  code: null,
  error: "",
  load: async () => {
    try {
      set({ accounts: await accountList() });
    } catch (e) {
      set({ error: String(e) });
    }
  },
  signIn: async (platform) => {
    const mine = ++attempt;
    set({ signing: platform, code: null, error: "" });
    try {
      const code = await accountLogin(platform);
      if (mine === attempt) set({ code });
    } catch (e) {
      if (mine === attempt) set({ error: String(e) });
    }
  },
  stopWaiting: () => {
    attempt++;
    set({ signing: null, code: null, error: "" });
  },
  signOut: async (platform) => {
    const { showToast } = useAppStore.getState();
    try {
      await accountLogout(platform);
      set((s) => ({ accounts: withLogin(s.accounts, platform, null) }));
      showToast(`已退出 ${PLATFORM_NAMES[platform]}，手机上的笔记还在`);
    } catch (e) {
      showToast(String(e), "error");
    }
  },
}));

export const useLogin = (platform: Platform | null | undefined) =>
  useAccountStore((s) => s.accounts.find((a) => a.platform === platform)?.login ?? null);

/** 打开登录页；没登录时同时开始登录。 */
export function openAccount(platform: Platform, purpose: "clone" | "attach" | "login" | "account") {
  const { accounts, signIn } = useAccountStore.getState();
  if (!accounts.find((a) => a.platform === platform)?.login) void signIn(platform);
  useAppStore.getState().push({ kind: "account", platform, purpose });
}

export async function listenForAccounts() {
  await listen<{ platform: Platform; login: string | null; error: string | null }>("account-login", ({ payload }) => {
    const { platform, login, error } = payload;
    if (login) useAccountStore.setState((s) => ({ accounts: withLogin(s.accounts, platform, login), signing: null, code: null, error: "" }));
    else useAccountStore.setState({ code: null, error: error ?? "登录没有完成" });
  });
  await useAccountStore.getState().load();
}

/** 克隆或关联仓库的入口。没有配置平台登录时，直接到手填地址的页面。 */
export function openRemote(purpose: "clone" | "attach") {
  const kind = useAccountStore.getState().accounts.some((a) => a.configured) ? "source" : "remote";
  useAppStore.getState().push({ kind, purpose });
}
