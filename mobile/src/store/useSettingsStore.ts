// 设置的保存和生效。

import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { DEFAULT_DIRS } from "../lib/fileDirs";
import { loadSettings, saveSettings, type Settings, type Theme } from "../lib/settings";
import { useAppStore } from "./useAppStore";
import { useVaultStore } from "./useVaultStore";

interface SettingsState extends Settings {
  update: (patch: Partial<Settings>) => void;
}

const systemDark = matchMedia("(prefers-color-scheme: dark)");

function showTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "system" ? systemDark.matches : theme === "dark");
}

/** 让改过的几项生效；启动时没有 before，全部生效一次。 */
function apply(now: Settings, before?: Settings) {
  const changed = (key: keyof Settings) => now[key] !== before?.[key];
  const { showToast } = useAppStore.getState();
  if (changed("theme")) {
    showTheme(now.theme);
    // 状态栏的文字颜色由系统画，要另外告诉它。
    void invoke("set_theme", { theme: now.theme }).catch((e) => showToast(String(e), "error"));
  }
  if (changed("fontSize")) document.documentElement.style.setProperty("--editor-font-size", `${now.fontSize}px`);
  if (changed("confirmRun")) {
    useAppStore.setState((s) => ({ codeRunConfig: { ...s.codeRunConfig, confirmEveryRun: now.confirmRun } }));
  }
  if (changed("vaultTtl")) {
    void useVaultStore.getState().setTtlMinutes(now.vaultTtl).catch((e) => showToast(String(e), "error"));
  }
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...loadSettings(),
  update: (patch) => {
    const before = get();
    set(patch);
    const { update: _, ...settings } = get();
    saveSettings(settings);
    apply(settings, before);
  },
}));

export const fileDirsOf = (book: string) => useSettingsStore.getState().fileDirs[book] ?? DEFAULT_DIRS;

/** 笔记本改名后设置跟着走；to 是 null 时是删除了。 */
export function moveFileDirs(from: string, to: string | null) {
  const { fileDirs: { [from]: dirs, ...rest }, update } = useSettingsStore.getState();
  if (dirs) update({ fileDirs: to === null ? rest : { ...rest, [to]: dirs } });
}

export function startSettings() {
  systemDark.addEventListener("change", () => showTheme(useSettingsStore.getState().theme));
  apply(useSettingsStore.getState());
}
