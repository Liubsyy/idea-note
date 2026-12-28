// 打开应用时的锁屏。只在启动时锁，通过后离开再回来不用重新验证。

import { create } from "zustand";
import { unlock, verifyOwner, type LockState } from "../lib/appLock";
import { loadSettings } from "../lib/settings";
import { useAppStore } from "./useAppStore";
import { useSettingsStore } from "./useSettingsStore";

// 第一次画界面之前就要知道锁没锁，所以直接读存下来的设置。
export const useAppLockStore = create<LockState>(() => ({ locked: loadSettings().appLock, asking: false, error: "" }));

export const unlockApp = () => unlock({
  verify: () => verifyOwner("打开 Idea Note"),
  turnOff: () => {
    useSettingsStore.getState().update({ appLock: false });
    useAppStore.getState().showToast("手机没有设锁屏密码，应用锁已关闭", "error");
  },
  get: useAppLockStore.getState,
  set: useAppLockStore.setState,
});

export function startAppLock() {
  const ask = () => document.visibilityState === "visible" && void unlockApp();
  // 还没通过就离开了，回来时接着验证。
  document.addEventListener("visibilitychange", ask);
  ask();
}
