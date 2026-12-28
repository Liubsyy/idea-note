// 打开应用时先验证是不是本人（src-tauri/src/app_lock.rs）。只挡住界面，和加密内容无关。

import { invoke } from "@tauri-apps/api/core";

/** unavailable：手机没有设锁屏密码，没法验证。 */
export type Verified = "ok" | "cancelled" | "unavailable";

export const verifyOwner = (reason: string) => invoke<Verified>("app_lock_verify", { reason });

export interface LockState {
  locked: boolean;
  /** 系统的验证正在进行。 */
  asking: boolean;
  error: string;
}

interface Deps {
  verify: () => Promise<Verified>;
  /** 没法验证时关掉这项设置，不把人关在外面。 */
  turnOff: () => void;
  get: () => LockState;
  set: (patch: Partial<LockState>) => void;
}

/** 弹出验证，通过就打开。没锁着，或者已经在验证时，什么也不做。 */
export async function unlock({ verify, turnOff, get, set }: Deps) {
  if (!get().locked || get().asking) return;
  set({ asking: true, error: "" });
  try {
    const result = await verify();
    if (result === "unavailable") turnOff();
    set({ asking: false, locked: result === "cancelled" });
  } catch (e) {
    set({ asking: false, error: String(e) });
  }
}
