// 手机上的设置。只存在这台手机，不进笔记本。

export type Theme = "system" | "light" | "dark";

export interface Settings {
  theme: Theme;
  /** 正文字号，像素。 */
  fontSize: number;
  /** 解锁后多久自动上锁，分钟。-1 用完就锁，0 不计时。离开应用总会上锁。 */
  vaultTtl: number;
  /** 点“运行”时先问一次。 */
  confirmRun: boolean;
}

export const FONT_MIN = 13;
export const FONT_MAX = 24;
/** 和电脑版相同。 */
export const TTL_OPTIONS = [-1, 1, 5, 15, 30, 60, 0];
export const DEFAULTS: Settings = { theme: "system", fontSize: 16, vaultTtl: 15, confirmRun: true };

const KEY = "idea-note-mobile:settings";

/** 逐项检查，不认识的值用默认值。 */
export function parseSettings(raw: string | null): Settings {
  let saved: Partial<Record<keyof Settings, unknown>> = {};
  try {
    const value: unknown = JSON.parse(raw ?? "{}");
    if (value && typeof value === "object") saved = value;
  } catch {
    // 存坏了就从默认值重新开始。
  }
  const { theme, fontSize, vaultTtl, confirmRun } = saved;
  return {
    theme: theme === "light" || theme === "dark" ? theme : DEFAULTS.theme,
    fontSize: typeof fontSize === "number" && Number.isFinite(fontSize)
      ? Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(fontSize)))
      : DEFAULTS.fontSize,
    vaultTtl: TTL_OPTIONS.includes(vaultTtl as number) ? (vaultTtl as number) : DEFAULTS.vaultTtl,
    confirmRun: typeof confirmRun === "boolean" ? confirmRun : DEFAULTS.confirmRun,
  };
}

export const loadSettings = () => parseSettings(localStorage.getItem(KEY));
export const saveSettings = (settings: Settings) => localStorage.setItem(KEY, JSON.stringify(settings));

export const ttlLabel = (minutes: number) =>
  minutes < 0 ? "用完就锁" : minutes === 0 ? "不计时" : `${minutes} 分钟`;
