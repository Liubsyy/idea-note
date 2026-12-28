// 用面容或指纹解锁加密内容（src-tauri/src/biometry.rs）。
// 主密钥由系统钥匙串保管，这里只记哪些密钥打开过（设置里的 bioKeys）。

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type Biometry = "face" | "finger";
export const BIOMETRY_NAMES: Record<Biometry, string> = { face: "面容", finger: "指纹" };

export const biometryKind = () => invoke<Biometry | null>("biometry_kind");
/** 返回主密钥的标识，和 VaultStatus.keyMark 相同。 */
export const enableBiometry = (workspace: string, secret: string) => invoke<string>("biometry_enable", { workspace, secret });
export const disableBiometry = (mark: string) => invoke<void>("biometry_disable", { mark });

/** gone：钥匙串里没有了，通常是重新录入过面容或指纹。 */
export async function unlockWithBiometry(workspace: string): Promise<"ok" | "cancelled" | "gone"> {
  try {
    await invoke("biometry_unlock", { workspace });
    return "ok";
  } catch (e) {
    if (e === "cancelled" || e === "gone") return e;
    throw e;
  }
}

/** 每次用到时现查：可能刚在系统设置里改过，或者连续认错太多次暂时不能用。 */
export function useBiometry(): Biometry | null {
  const [kind, setKind] = useState<Biometry | null>(null);
  useEffect(() => {
    let live = true;
    void biometryKind().then((k) => live && setKind(k), () => {});
    return () => { live = false; };
  }, []);
  return kind;
}
