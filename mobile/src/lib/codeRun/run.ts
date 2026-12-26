// 手机版的运行入口。电脑版的 run.ts 会启动本机的 python、node 等进程，手机上不行。
// 第 4 阶段在这里接入 JavaScript 的隔离运行；在那之前，代码块只显示电脑保存的结果，
// 运行按钮由 codeRunConfig.enabled 关掉，正常不会走到这里。

import { useAppStore } from "../../store/useAppStore";
import type { OutKind } from "./fenceAttrs";

export interface StartRunArgs {
  filePath: string | null;
  info: string;
  code: string;
  env?: Record<string, string>;
  inputs?: Record<string, unknown> | null;
  inputSummary?: string;
  declaredOut?: OutKind | "auto" | null;
  reveal?: boolean;
}

export async function startRun(_args: StartRunArgs): Promise<void> {
  useAppStore.getState().showToast("手机上还不能运行代码，请在电脑上运行", "info");
}

/** 打开笔记或改参数触发的运行，静默跳过。 */
export async function startAutoRun(_args: StartRunArgs): Promise<void> {}
