// 手机上的设置。只存在这台手机，不进笔记本。

import type { ThinkingLevel } from "./ai/types";
import { parseFileDirs, type FileDirs } from "./fileDirs.ts";

export type Theme = "system" | "light" | "dark";

export interface Settings {
  theme: Theme;
  /** 正文字号，像素。 */
  fontSize: number;
  /** 启动应用时要先验证是本人，离开再回来不用。只挡住界面，和加密内容的口令、bioKeys 无关。 */
  appLock: boolean;
  /** 解锁后多久自动上锁，分钟。-1 用完就锁，0 不计时。离开应用总会上锁。 */
  vaultTtl: number;
  /** 打开了面容或指纹解锁的密钥。更换密钥后编号会变，要重新打开。 */
  bioKeys: string[];
  /** 点“运行”时先问一次。 */
  confirmRun: boolean;
  /** 助手改笔记前先给用户看改动。 */
  askEdit: boolean;
  /** 助手用哪个模型，见 modelSelection.ts。 */
  aiModel: string | null;
  thinking: ThinkingLevel;
  /** 图片和附件存到哪里，按笔记本的名字记。没有改过的不在里面。 */
  fileDirs: Record<string, FileDirs>;
}

export const FONT_MIN = 13;
export const FONT_MAX = 24;
/** 和电脑版相同。 */
export const TTL_OPTIONS = [-1, 1, 5, 15, 30, 60, 0];
export const DEFAULTS: Settings = { theme: "system", fontSize: 16, appLock: false, vaultTtl: 15, bioKeys: [], confirmRun: true, askEdit: true, aiModel: null, thinking: "default", fileDirs: {} };

const KEY = "idea-note-mobile:settings";
const LEVELS: ThinkingLevel[] = ["default", "low", "medium", "high", "xhigh", "max"];

/** 逐项检查，不认识的值用默认值。 */
export function parseSettings(raw: string | null): Settings {
  let saved: Partial<Record<keyof Settings, unknown>> = {};
  try {
    const value: unknown = JSON.parse(raw ?? "{}");
    if (value && typeof value === "object") saved = value;
  } catch {
    // 存坏了就从默认值重新开始。
  }
  const { theme, fontSize, appLock, vaultTtl, bioKeys, confirmRun, askEdit, aiModel, thinking, fileDirs } = saved;
  return {
    theme: theme === "light" || theme === "dark" ? theme : DEFAULTS.theme,
    fontSize: typeof fontSize === "number" && Number.isFinite(fontSize)
      ? Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(fontSize)))
      : DEFAULTS.fontSize,
    appLock: typeof appLock === "boolean" ? appLock : DEFAULTS.appLock,
    vaultTtl: TTL_OPTIONS.includes(vaultTtl as number) ? (vaultTtl as number) : DEFAULTS.vaultTtl,
    bioKeys: Array.isArray(bioKeys) ? bioKeys.filter((k): k is string => typeof k === "string") : DEFAULTS.bioKeys,
    confirmRun: typeof confirmRun === "boolean" ? confirmRun : DEFAULTS.confirmRun,
    askEdit: typeof askEdit === "boolean" ? askEdit : DEFAULTS.askEdit,
    aiModel: typeof aiModel === "string" ? aiModel : DEFAULTS.aiModel,
    thinking: LEVELS.includes(thinking as ThinkingLevel) ? (thinking as ThinkingLevel) : DEFAULTS.thinking,
    fileDirs: parseFileDirs(fileDirs),
  };
}

export const loadSettings = () => parseSettings(localStorage.getItem(KEY));
export const saveSettings = (settings: Settings) => localStorage.setItem(KEY, JSON.stringify(settings));

export const ttlLabel = (minutes: number) =>
  minutes < 0 ? "用完就锁" : minutes === 0 ? "不计时" : `${minutes} 分钟`;
