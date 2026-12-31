import { SharingSettings } from "./ShareDialog";
import { tr, currentLanguage } from "../i18n/core.ts";
import { changeLanguage, isAppLanguage, LANGUAGE_OPTIONS } from "../i18n/core";
import { useLanguage } from "../i18n/react";
import { useCallback, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getAllWebviewWindows } from "@tauri-apps/api/webviewWindow";
import { emit, listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  ArrowDownUp,
  Bot,
  Check,
  Copy,
  DownloadCloud,
  FolderOpen,
  GitBranch,
  Image as ImageIcon,
  Keyboard,
  ListTree,
  Lock,
  Minus,
  Moon,
  Palette,
  PenLine,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Share2,
  Sun,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  vaultChangePassword,
  vaultErrorMessage,
  vaultInit,
  vaultRegenerateRecovery,
  vaultRotateMasterKey,
  vaultStatus,
  type VaultRotationResult,
  type VaultStatus,
} from "../lib/crypto/vault";
import { vaultSetupStage } from "../lib/crypto/setupStage";
import {
  VAULT_EVENT,
  VAULT_LOCK_REQUEST,
  VAULT_ROTATION_ACK,
  VAULT_ROTATION_END,
  VAULT_ROTATION_PREPARE,
  type VaultRotationAck,
} from "../store/useVaultStore";
import {
  AI_SESSION_HISTORY_LIMIT_MAX,
  AI_SESSION_HISTORY_LIMIT_MIN,
  VAULT_TTL_OPTIONS,
  useAppStore,
  readSyncConfig,
  saveSyncConfig,
  readAttachmentConfig,
  saveAttachmentConfig,
  ensureSyncConfigsLoaded,
  readGlobalProxy,
  saveGlobalProxy,
  ensureGlobalProxyLoaded,
  readCommitMessageConfig,
  saveCommitMessageConfig,
  SYNC_REQUEST_EVENT,
  SYNC_STATE_EVENT,
  SYNC_CONFIG_EVENT,
  GIT_PROXY_EVENT,
  GIT_ATTACHED_EVENT,
  WORKSPACE_OPEN_EVENT,
  SETTINGS_CONTEXT_EVENT,
  EDITOR_FONT_OPTIONS,
  editorFontStack,
  HEADING_SCALE_MIN,
  HEADING_SCALE_MAX,
  FONT_WEIGHT_MIN,
  FONT_WEIGHT_MAX,
  FONT_WEIGHT_STEP,
  editorStrongFontWeight,
  type AiModel,
  type AiProvider,
  type AttachmentConfig,
  type AttachmentLocation,
  type CommitMessageConfig,
  type SyncConfig,
  type SyncState,
} from "../store/useAppStore";
import { fetchUpstreamModels } from "../lib/ai/modelCatalog";
import { defaultCommitConvention } from "../lib/ai/commitMessage";
import {
  CODE_RUN_FONT_SIZE_MAX,
  CODE_RUN_FONT_SIZE_MIN,
  DEFAULT_TIMEOUT_MS,
  isBuiltinLang,
  parseRunnerDraft,
  splitArgs,
  type CodeRunConfig,
  type CodeRunner,
  type RunnerDraft,
} from "../lib/codeRun/runners";
import {
  firstModelSelection,
  modelIdsOf,
  modelSelectionKey,
  modelSelectionLabel,
} from "../lib/ai/modelSelection";
import { ModelPicker } from "./ModelPicker";
import {
  attachRemote,
  cloneRemote,
  getGitInfo,
  gitRun,
  initLocalRepo,
  repoNameFromUrl,
  type GitInfo,
} from "../lib/git";
import { basename, readFile, writeFile } from "../lib/fs";
import { copyText } from "../lib/clipboard";
import {
  BUILTIN_THEMES,
  THEME_TOKEN_GROUPS,
  normalizeCustomTheme,
  newThemeId,
  type ThemeDef,
} from "../themes";
import {
  APP_COMMANDS,
  SYNC_COMMANDS,
  canonicalKey,
  EDITOR_COMMANDS,
  effectiveKey,
  formatKey,
  keyFromEvent,
  matchesAppCommand,
  type ShortcutDef,
} from "../lib/codemirror/keybindings";

type TabId =
  | "appearance"
  | "editor"
  | "shortcuts"
  | "sidebar"
  | "attachments"
  | "coderun"
  | "models"
  | "sync"
  | "security"
  | "sharing";

interface Tab {
  id: TabId;
  label: string;
  caption: string;
  icon: React.ReactNode;
}

const tabs: Tab[] = [
  { id: "appearance", get label() { return tr("外观"); }, get caption() { return tr("主题、缩放与布局"); }, icon: <Sun size={16} /> },
  { id: "sidebar", get label() { return tr("左侧列表"); }, get caption() { return tr("各模式字体大小"); }, icon: <ListTree size={16} /> },
  { id: "editor", get label() { return tr("编辑器"); }, get caption() { return tr("字体、字号与行高"); }, icon: <PenLine size={16} /> },
  { id: "shortcuts", get label() { return tr("快捷键"); }, get caption() { return tr("编辑器快捷键自定义"); }, icon: <Keyboard size={16} /> },
  { id: "attachments", get label() { return tr("图片/附件"); }, get caption() { return tr("粘贴文件的保存目录"); }, icon: <ImageIcon size={16} /> },
  { id: "coderun", get label() { return tr("代码块执行"); }, get caption() { return tr("可运行的代码块语言"); }, icon: <Play size={16} /> },
  { id: "models", get label() { return tr("AI笔记助手"); }, get caption() { return tr("模型、字号与 API Key"); }, icon: <Bot size={16} /> },
  { id: "sync", get label() { return tr("远程同步"); }, get caption() { return tr("Git 仓库同步"); }, icon: <ArrowDownUp size={16} /> },
  { id: "security", get label() { return tr("加密"); }, get caption() { return tr("笔记内容加密口令"); }, icon: <Lock size={16} /> },
  { id: "sharing", get label() { return tr("分享服务"); }, get caption() { return tr("链接分享与服务配置"); }, icon: <Share2 size={16} /> },
];

/** Initial tab from the `tab` URL param (set by openSettings), else 外观. */
function readInitialTab(): TabId {
  const tab = new URLSearchParams(window.location.search).get("tab");
  return tabs.some((t) => t.id === tab) ? (tab as TabId) : "appearance";
}

/**
 * The settings UI. Rendered as the sole content of a standalone, frameless
 * Tauri window (label "settings") — see `openSettings` in the store. Being a
 * real OS window means it can be dragged anywhere on screen (including off the
 * main window) and is non-modal, so the main editor stays fully usable.
 * The top bars carry `data-tauri-drag-region` for native window drag.
 */
export function SettingsWindow() {
  useLanguage();
  const themeId = useAppStore((s) => s.themeId);
  const customThemes = useAppStore((s) => s.customThemes);
  const setTheme = useAppStore((s) => s.setTheme);
  const addCustomTheme = useAppStore((s) => s.addCustomTheme);
  const updateCustomTheme = useAppStore((s) => s.updateCustomTheme);
  const deleteCustomTheme = useAppStore((s) => s.deleteCustomTheme);
  const showToast = useAppStore((s) => s.showToast);
  const editorFontSize = useAppStore((s) => s.editorFontSize);
  const setEditorFontSize = useAppStore((s) => s.setEditorFontSize);
  const editorLineHeight = useAppStore((s) => s.editorLineHeight);
  const setEditorLineHeight = useAppStore((s) => s.setEditorLineHeight);
  const editorFontFamily = useAppStore((s) => s.editorFontFamily);
  const setEditorFontFamily = useAppStore((s) => s.setEditorFontFamily);
  const editorFontWeight = useAppStore((s) => s.editorFontWeight);
  const setEditorFontWeight = useAppStore((s) => s.setEditorFontWeight);
  const editorHeadingScale = useAppStore((s) => s.editorHeadingScale);
  const setEditorHeadingScale = useAppStore((s) => s.setEditorHeadingScale);
  const editorLineNumbers = useAppStore((s) => s.editorLineNumbers);
  const setEditorLineNumbers = useAppStore((s) => s.setEditorLineNumbers);
  const editorMaxTabs = useAppStore((s) => s.editorMaxTabs);
  const setEditorMaxTabs = useAppStore((s) => s.setEditorMaxTabs);
  const editorKeybindings = useAppStore((s) => s.editorKeybindings);
  const setEditorKeybinding = useAppStore((s) => s.setEditorKeybinding);
  const resetEditorKeybindings = useAppStore((s) => s.resetEditorKeybindings);
  const aiAssistantFontSize = useAppStore((s) => s.aiAssistantFontSize);
  const setAiAssistantFontSize = useAppStore((s) => s.setAiAssistantFontSize);
  const aiSessionHistoryLimit = useAppStore((s) => s.aiSessionHistoryLimit);
  const setAiSessionHistoryLimit = useAppStore((s) => s.setAiSessionHistoryLimit);
  const compactSidebar = useAppStore((s) => s.compactSidebar);
  const setCompactSidebar = useAppStore((s) => s.setCompactSidebar);
  const compactEditor = useAppStore((s) => s.compactEditor);
  const setCompactEditor = useAppStore((s) => s.setCompactEditor);
  const uiZoom = useAppStore((s) => s.uiZoom);
  const setUiZoom = useAppStore((s) => s.setUiZoom);
  const sidebarFilesFontSize = useAppStore((s) => s.sidebarFilesFontSize);
  const sidebarNotesFontSize = useAppStore((s) => s.sidebarNotesFontSize);
  const sidebarOutlineFontSize = useAppStore((s) => s.sidebarOutlineFontSize);
  const setSidebarFontSize = useAppStore((s) => s.setSidebarFontSize);
  const sidebarFontWeight = useAppStore((s) => s.sidebarFontWeight);
  const setSidebarFontWeight = useAppStore((s) => s.setSidebarFontWeight);

  const [activeTab, setActiveTab] = useState<TabId>(readInitialTab);
  const active = tabs.find((t) => t.id === activeTab)!;

  // The settings window has no tabs, so the close-tab shortcut closes the
  // window itself. A key being recorded never gets here (the recorder stops it).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (!matchesAppCommand("closeTab", e, useAppStore.getState().editorKeybindings)) return;
      e.preventDefault();
      void getCurrentWindow().close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // When an already-open settings window is reopened on a specific tab (e.g. the
  // empty-state 远程同步 button), switch to it.
  useEffect(() => {
    const un = listen<{ tab?: string }>(SETTINGS_CONTEXT_EVENT, ({ payload }) => {
      if (payload.tab && tabs.some((t) => t.id === payload.tab))
        setActiveTab(payload.tab as TabId);
    });
    return () => void un.then((fn) => fn());
  }, []);

  return (
    <div
      className="flex h-screen w-screen overflow-hidden text-[13px]"
      style={{ background: "var(--bg)", color: "var(--text)" }}
    >
      {/* ---- Left navigation ---- */}
      <aside
        className="flex w-[188px] shrink-0 flex-col"
        style={{ background: "var(--sidebar-bg)" }}
      >
        <div
          data-tauri-drag-region
          className="flex h-[52px] shrink-0 select-none items-end px-4 pb-2"
        >
          <span className="text-[13px] font-semibold tracking-wide" style={{ color: "var(--text)" }}>
            {tr("设置")}</span>
        </div>

        <nav className="flex-1 space-y-0.5 px-2.5 py-1">
          {tabs.map((tab) => (
            <NavItem
              key={tab.id}
              tab={tab}
              active={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
            />
          ))}
        </nav>

        <div className="select-none px-4 pb-3 text-[11px]" style={{ color: "var(--text-muted)" }}>
          Idea Note
        </div>
      </aside>

      {/* ---- Content ---- */}
      <section
        className="flex min-w-0 flex-1 flex-col"
        style={{ borderLeft: "1px solid var(--border)" }}
      >
        <header
          data-tauri-drag-region
          className="flex h-[52px] shrink-0 select-none items-center gap-3 pl-6 pr-3"
        >
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[14px] font-semibold leading-tight" style={{ color: "var(--text)" }}>
              {active.label}
            </h2>
            <p className="truncate text-[11px] leading-tight" style={{ color: "var(--text-muted)" }}>
              {active.caption}
            </p>
          </div>
          <IconButton title={tr("关闭")} onClick={() => getCurrentWindow().close()}>
            <X size={16} />
          </IconButton>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-1">
          {activeTab === "appearance" && (
            <div className="space-y-4">
              <Card>
                <Row title="语言 / Language" desc={tr("切换后立即生效，并同步到所有窗口")}>
                  <select
                    aria-label="语言 / Language"
                    value={currentLanguage()}
                    onChange={(event) => {
                      if (!isAppLanguage(event.target.value)) return;
                      try { changeLanguage(event.target.value); }
                      catch (error) { showToast(tr("保存语言设置失败：{{0}}", { 0: String(error) }), "error"); }
                    }}
                    className="rounded-md border px-3 py-1.5 text-[12px]"
                    style={{ background: "var(--bg)", color: "var(--text)", borderColor: "var(--border)" }}
                  >
                    {LANGUAGE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </Row>
              </Card>
              <ThemeSection
                themeId={themeId}
                customThemes={customThemes}
                setTheme={setTheme}
                addCustomTheme={addCustomTheme}
                updateCustomTheme={updateCustomTheme}
                deleteCustomTheme={deleteCustomTheme}
                showToast={showToast}
              />

              <Card>
                <Row title={tr("界面缩放")} desc={tr("放大或缩小整个应用界面")}>
                  <Stepper
                    value={uiZoom}
                    min={0.8}
                    max={1.5}
                    step={0.05}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={setUiZoom}
                  />
                </Row>
              </Card>
            </div>
          )}

          {activeTab === "editor" && (
            <div className="space-y-4">
              <Card>
                <Row title={tr("字号")} desc={tr("编辑区正文与标题的基准大小")}>
                  <Stepper
                    value={editorFontSize}
                    min={12}
                    max={22}
                    step={1}
                    format={(v) => `${v}px`}
                    onChange={setEditorFontSize}
                  />
                </Row>
                <Row title={tr("标题大小")} desc={tr("统一缩放各级标题（相对正文，100% 为默认）")}>
                  <Stepper
                    value={editorHeadingScale}
                    min={HEADING_SCALE_MIN}
                    max={HEADING_SCALE_MAX}
                    step={0.05}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={setEditorHeadingScale}
                  />
                </Row>
                <Row title={tr("行高")} desc={tr("行与行之间的垂直间距")}>
                  <Stepper
                    value={editorLineHeight}
                    min={1.3}
                    max={2.2}
                    step={0.05}
                    format={(v) => v.toFixed(2)}
                    onChange={setEditorLineHeight}
                  />
                </Row>
                <Row title={tr("字体")} desc={tr("编辑区正文字体（代码块仍用等宽字体）")}>
                  <div className="w-[148px]">
                    <Select
                      value={editorFontFamily}
                      options={EDITOR_FONT_OPTIONS.map((o) => ({
                        value: o.value,
                        label: o.label,
                      }))}
                      onChange={setEditorFontFamily}
                    />
                  </div>
                </Row>
                <Row title={tr("字重")} desc={tr("编辑区正文的粗细；400 常规、500 中等、600 半粗")}>
                  <Stepper
                    value={editorFontWeight}
                    min={FONT_WEIGHT_MIN}
                    max={FONT_WEIGHT_MAX}
                    step={FONT_WEIGHT_STEP}
                    format={(v) => String(v)}
                    onChange={setEditorFontWeight}
                  />
                </Row>
                <Row title={tr("显示行号")} desc={tr("在 Markdown 源码模式和其他文本文件中显示")}>
                  <Toggle checked={editorLineNumbers} onChange={setEditorLineNumbers} />
                </Row>
                <Row title={tr("同时打开文件数")} desc={tr("编辑器标签栏最多保留的文件数，超出后自动关闭最早的")}>
                  <Stepper
                    value={editorMaxTabs}
                    min={1}
                    max={20}
                    step={1}
                    format={(v) => tr("{{0}} 个", { 0: v })}
                    onChange={setEditorMaxTabs}
                  />
                </Row>
                <Row title={tr("紧凑排版")} desc={tr("收紧行距与标题间距，一屏显示更多内容")}>
                  <Toggle checked={compactEditor} onChange={setCompactEditor} />
                </Row>
              </Card>

              <Preview label={tr("预览")}>
                <div
                  style={{
                    fontSize: editorFontSize,
                    lineHeight: compactEditor ? editorLineHeight * 0.78 : editorLineHeight,
                    fontFamily: editorFontStack(editorFontFamily),
                    fontWeight: editorFontWeight,
                    color: "var(--text)",
                  }}
                >
                  <div
                    className="m-0 min-w-0"
                    style={{
                      // Mirrors .cm-md-h2 (1.8× base) scaled by the heading setting.
                      fontSize: editorFontSize * 1.8 * editorHeadingScale,
                      // Same derivation the editor uses, so the preview shows
                      // headings lifting away from a heavy body weight.
                      fontWeight: editorStrongFontWeight(editorFontWeight),
                      lineHeight: 1.3,
                      marginBottom: "0.35em",
                    }}
                  >
                    {tr("标题示例 Heading")}</div>
                  <div
                    className="grid gap-x-3"
                    style={{ gridTemplateColumns: editorLineNumbers ? "2.5em 1fr" : "1fr" }}
                  >
                    {editorLineNumbers && (
                      <div
                        className="select-none text-right tabular-nums"
                        style={{ color: "var(--text-muted)" }}
                      >
                        1<br />2
                      </div>
                    )}
                    <p className="m-0 min-w-0">
                      {tr("灵感稍纵即逝，随手记下。")}<br />
                      The quick brown fox jumps over the lazy dog.
                    </p>
                  </div>
                </div>
              </Preview>
            </div>
          )}

          {activeTab === "shortcuts" && (
            <ShortcutsTab
              overrides={editorKeybindings}
              onSet={setEditorKeybinding}
              onResetAll={resetEditorKeybindings}
            />
          )}

          {activeTab === "sidebar" && (
            <div className="space-y-4">
              <Card>
                <Row title={tr("紧凑侧栏")} desc={tr("减小列表的行间距，一屏显示更多")}>
                  <Toggle checked={compactSidebar} onChange={setCompactSidebar} />
                </Row>
                <Row title={tr("文件模式")} desc={tr("完整文件树列表的字体大小")}>
                  <Stepper
                    value={sidebarFilesFontSize}
                    min={11}
                    max={20}
                    step={1}
                    format={(v) => `${v}px`}
                    onChange={(v) => setSidebarFontSize("files", v)}
                  />
                </Row>
                <Row title={tr("笔记模式")} desc={tr("Markdown 笔记列表的字体大小")}>
                  <Stepper
                    value={sidebarNotesFontSize}
                    min={11}
                    max={20}
                    step={1}
                    format={(v) => `${v}px`}
                    onChange={(v) => setSidebarFontSize("notes", v)}
                  />
                </Row>
                <Row title={tr("预览大纲")} desc={tr("标题大纲列表的字体大小")}>
                  <Stepper
                    value={sidebarOutlineFontSize}
                    min={11}
                    max={20}
                    step={1}
                    format={(v) => `${v}px`}
                    onChange={(v) => setSidebarFontSize("outline", v)}
                  />
                </Row>
                <Row title={tr("字重")} desc={tr("所有列表共用的粗细；400 常规、500 中等、600 半粗")}>
                  <Stepper
                    value={sidebarFontWeight}
                    min={FONT_WEIGHT_MIN}
                    max={FONT_WEIGHT_MAX}
                    step={FONT_WEIGHT_STEP}
                    format={(v) => String(v)}
                    onChange={setSidebarFontWeight}
                  />
                </Row>
              </Card>

              <Preview label={tr("预览")}>
                <div className={compactSidebar ? "space-y-1" : "space-y-3"}>
                  {(
                    [
                      [tr("文件模式"), sidebarFilesFontSize, tr("笔记目录/会议记录.md")],
                      [tr("笔记模式"), sidebarNotesFontSize, tr("产品想法")],
                      [tr("预览大纲"), sidebarOutlineFontSize, tr("一、功能设计")],
                    ] as const
                  ).map(([label, size, sample]) => (
                    <div key={label} className="flex items-baseline gap-3">
                      <span
                        className="w-16 shrink-0 text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {label}
                      </span>
                      <span
                        style={{
                          fontSize: size,
                          fontWeight: sidebarFontWeight,
                          color: "var(--tree-text)",
                        }}
                      >
                        {sample}
                      </span>
                    </div>
                  ))}
                </div>
              </Preview>
            </div>
          )}

          {activeTab === "attachments" && <AttachmentsTab />}

          {activeTab === "coderun" && <CodeRunTab />}

          {activeTab === "models" && (
            <ModelsTab
              aiAssistantFontSize={aiAssistantFontSize}
              setAiAssistantFontSize={setAiAssistantFontSize}
              aiSessionHistoryLimit={aiSessionHistoryLimit}
              setAiSessionHistoryLimit={setAiSessionHistoryLimit}
            />
          )}
          {activeTab === "sync" && <SyncTab />}
          {activeTab === "security" && <SecurityTab />}
          {activeTab === "sharing" && <SharingSettings />}
        </div>
      </section>
    </div>
  );
}

/* ------------------------------- sync tab ------------------------------- */

/** Opener-window context: which workspace to sync and which main window runs
 *  it. Arrives via the URL at window creation, via an event when refocused. */
function readSyncContext(): { ws: string | null; src: string } {
  const params = new URLSearchParams(window.location.search);
  return { ws: params.get("ws"), src: params.get("src") ?? "main" };
}

/** Ask every main window to either freeze a clean matching workspace or report
 * why it cannot. The settings window calls the backend only after every live
 * window has acknowledged, so another clean buffer cannot later overwrite the
 * migrated ciphertext. */
async function prepareVaultRotation(workspace: string, operation: string) {
  const targets = (await getAllWebviewWindows())
    .map((window) => window.label)
    .filter((label) => label === "main" || label.startsWith("main-"));
  if (targets.length === 0) throw tr("找不到主窗口，请重新打开工作区后再试。");

  const expected = new Set(targets);
  const acknowledgements = new Map<string, VaultRotationAck>();
  let unlisten: (() => void) | undefined;
  let timer: number | undefined;
  const all = new Promise<VaultRotationAck[]>((resolve, reject) => {
    void listen<VaultRotationAck>(VAULT_ROTATION_ACK, ({ payload }) => {
      if (payload.operation !== operation || !expected.has(payload.window)) return;
      acknowledgements.set(payload.window, payload);
      if (acknowledgements.size === expected.size) {
        window.clearTimeout(timer);
        unlisten?.();
        resolve([...acknowledgements.values()]);
      }
    }).then((stop) => {
      unlisten = stop;
      timer = window.setTimeout(() => {
        stop();
        reject(tr("有主窗口未响应，请关闭多余窗口后重试。"));
      }, 5000);
      void emit(VAULT_ROTATION_PREPARE, { operation, workspace, targets });
    });
  });

  try {
    const replies = await all;
    const matching = replies.filter((reply) => reply.matches);
    if (matching.length === 0) throw tr("没有打开该工作区的主窗口。");
    const blocked = matching.find((reply) => !reply.ready);
    if (blocked) throw tr("无法重置 MK：{{0}}。请先保存后重试。", { 0: blocked.reason ?? tr("存在未保存内容") });
  } catch (error) {
    await emit(VAULT_ROTATION_END, { operation, workspace, reload: false });
    throw error;
  }
}

const finishVaultRotation = (workspace: string, operation: string, reload: boolean) =>
  emit(VAULT_ROTATION_END, { operation, workspace, reload });

const SYNC_STATE_LABEL: Record<SyncState, string> = {
  get idle() { return tr("尚未同步"); },
  get syncing() { return tr("同步中…"); },
  get success() { return tr("同步成功"); },
  get conflict() { return tr("有冲突待处理"); },
  get error() { return tr("同步失败"); },
};

/**
 * The "快捷键" tab: every customisable editor command with its current binding.
 * Click a key chip and press the desired combo to rebind; Esc cancels,
 * Delete/Backspace restores that command's default.
 */
function ShortcutsTab({
  overrides,
  onSet,
  onResetAll,
}: {
  overrides: Record<string, string>;
  onSet: (commandId: string, key: string | null) => void;
  onResetAll: () => void;
}) {
  useLanguage();
  // Effective key -> command ids, so a combo bound to two commands is flagged.
  const keyUsers = new Map<string, string[]>();
  for (const cmd of [...APP_COMMANDS, ...EDITOR_COMMANDS]) {
    const k = canonicalKey(effectiveKey(cmd, overrides));
    keyUsers.set(k, [...(keyUsers.get(k) ?? []), cmd.id]);
  }
  const hasOverrides = Object.keys(overrides).length > 0;
  const groups: { id: string; label: string; commands: ShortcutDef[] }[] = [
    { id: "app", label: tr("标签页"), commands: APP_COMMANDS.filter((cmd) => !SYNC_COMMANDS.some((sync) => sync.id === cmd.id)) },
    { id: "sync", label: tr("同步与版本"), commands: SYNC_COMMANDS },
    {
      id: "general" as const,
      label: tr("通用编辑"),
      commands: EDITOR_COMMANDS.filter((cmd) => cmd.group === "general"),
    },
    {
      id: "markdown" as const,
      label: "Markdown",
      commands: EDITOR_COMMANDS.filter((cmd) => cmd.group === "markdown"),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[11px] leading-snug" style={{ color: "var(--text-muted)" }}>
          {tr("点击按键框后直接按下想要的组合键即可重新绑定。")}<br />
          {tr("Esc 取消，Delete / Backspace 恢复该项默认。")}</p>
        <div className="shrink-0">
          <TextButton onClick={onResetAll} disabled={!hasOverrides}>
            {tr("全部恢复默认")}</TextButton>
        </div>
      </div>

      <div className="space-y-5">
        {groups.map((group) => (
          <section key={group.id}>
            <div
              className="mb-2 text-xs font-semibold"
              style={{ color: "var(--text-soft)" }}
            >
              {group.label}
            </div>
            {/* Two shortcuts per row. */}
            <div className="grid grid-cols-2 gap-2">
              {group.commands.map((cmd) => {
                const key = effectiveKey(cmd, overrides);
                const overridden = !!overrides[cmd.id];
                const conflict =
                  (keyUsers.get(canonicalKey(key))?.length ?? 0) > 1;
                return (
                  <div
                    key={cmd.id}
                    className="flex items-center justify-between gap-2 rounded-xl px-3 py-2.5"
                    style={{ background: "var(--bg-elev)", border: "1px solid var(--border)" }}
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium" style={{ color: "var(--text)" }}>
                        {cmd.label}
                      </div>
                      <div className="mt-0.5 truncate text-[11px]" style={{ color: "var(--text-muted)" }} title={cmd.desc}>
                        {cmd.desc}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {overridden && (
                        <IconButton title={tr("恢复默认")} onClick={() => onSet(cmd.id, null)}>
                          <RotateCcw size={14} />
                        </IconButton>
                      )}
                      <KeyRecorder
                        value={key}
                        conflict={conflict}
                        onChange={(k) => onSet(cmd.id, k)}
                        onReset={() => onSet(cmd.id, null)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

/**
 * A key chip that records a combo. Click to arm, then the next keydown becomes
 * the binding. Modifier-only presses are ignored until a real key arrives.
 */
function KeyRecorder({
  value,
  conflict,
  onChange,
  onReset,
}: {
  value: string;
  conflict?: boolean;
  onChange: (key: string) => void;
  onReset: () => void;
}) {
  useLanguage();
  const [recording, setRecording] = useState(false);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") return setRecording(false);
    if (e.key === "Backspace" || e.key === "Delete") {
      onReset();
      return setRecording(false);
    }
    const k = keyFromEvent(e.nativeEvent);
    if (k) {
      onChange(k);
      setRecording(false);
    }
  };

  const border = recording
    ? "var(--accent)"
    : conflict
      ? "var(--danger, #ef4444)"
      : "var(--border)";
  const color = recording
    ? "var(--accent)"
    : conflict
      ? "var(--danger, #ef4444)"
      : "var(--text)";

  return (
    <button
      onClick={() => setRecording((r) => !r)}
      onKeyDown={onKeyDown}
      onBlur={() => setRecording(false)}
      title={conflict ? tr("该组合键与其它命令冲突") : tr("点击后按下快捷键")}
      className="flex h-8 min-w-[96px] items-center justify-center rounded-lg px-3 text-[13px] font-medium tabular-nums transition-colors"
      style={{
        border: `1px solid ${border}`,
        background: recording ? "var(--active)" : "var(--bg)",
        color,
      }}
    >
      {recording ? tr("按下快捷键…") : formatKey(value)}
    </button>
  );
}

/**
 * The "远程同步" tab. Currently lists a single provider — Git — and drives
 * everything through git CLI commands. Configuration (attach / clone / remote
 * URL) runs right here in the settings window; the actual sync is delegated to
 * the opener main window via events, since that window owns the tree + editor.
 */
function SyncTab() {
  useLanguage();
  const [ctx, setCtx] = useState(readSyncContext);
  const { ws, src } = ctx;

  // Re-sync context when an already-open settings window is refocused from a
  // (possibly different) main window.
  useEffect(() => {
    const un = listen<{ ws: string | null; src: string }>(
      SETTINGS_CONTEXT_EVENT,
      ({ payload }) => setCtx({ ws: payload.ws, src: payload.src ?? "main" }),
    );
    return () => {
      un.then((fn) => fn());
    };
  }, []);

  const [info, setInfo] = useState<GitInfo | null>(null);
  // Gates the sub-sections (all of them, including the empty-project
  // CloneSection) until the caches below are warm.
  const [ready, setReady] = useState(false);
  const refreshInfo = useCallback(async () => {
    // Ensure the sync-config and proxy caches are warm before the sub-sections
    // (which read them synchronously in their state initializers) mount.
    await Promise.all([ensureSyncConfigsLoaded(), ensureGlobalProxyLoaded()]);
    setReady(true);
    setInfo(ws ? await getGitInfo(ws) : null);
  }, [ws]);
  useEffect(() => {
    void refreshInfo();
  }, [refreshInfo]);

  // Live sync status pushed by the main window.
  const [sync, setSync] = useState<{
    syncState: SyncState;
    lastSyncMessage: string | null;
    lastSyncAt: number | null;
  }>({ syncState: "idle", lastSyncMessage: null, lastSyncAt: null });
  useEffect(() => {
    const un = listen<typeof sync>(SYNC_STATE_EVENT, ({ payload }) => setSync(payload));
    return () => {
      un.then((fn) => fn());
    };
  }, []);

  const connected = !!(info?.isRepo && info.remoteUrl);
  // Repo without origin: local-only sync mode (commits as snapshots, no push).
  const localOnly = !!(info?.isRepo && !info.remoteUrl);

  return (
    <div className="space-y-4">
      <Card>
        <Row title="Git" desc={tr("基于 git 命令同步：可仅本地提交快照，或同步到任意远程仓库（GitHub、Gitee、自建…）")}>
          <span
            className="flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[10px]"
            style={{ background: "var(--active)", color: "var(--accent)" }}
          >
            <GitBranch size={11} />
            {tr("默认")}</span>
        </Row>
      </Card>

      {info && !info.installed && (
        <Notice tone="danger">
          {tr("未检测到 git，请先安装命令行 git（macOS 可执行 xcode-select --install）。")}</Notice>
      )}

      {!ready ? null : !ws ? (
        <CloneSection src={src} />
      ) : connected || localOnly ? (
        <>
          <ConnectedSection
            ws={ws}
            src={src}
            info={info!}
            sync={sync}
            local={localOnly}
            onChanged={refreshInfo}
          />
          {/* Local-only mode can be upgraded to remote sync at any time. */}
          {localOnly && <AttachSection ws={ws} isRepo onAttached={refreshInfo} />}
        </>
      ) : info && info.installed ? (
        <AttachSection ws={ws} isRepo={false} onAttached={refreshInfo} />
      ) : null}
    </div>
  );
}

/** Empty project: clone a remote repo into a chosen local folder and open it. */
function CloneSection({ src }: { src: string }) {
  useLanguage();
  const requestGitCredential = useAppStore((s) => s.requestGitCredential);
  const [url, setUrl] = useState("");
  const [proxy, setProxy] = useState(() => readGlobalProxy());
  const [parentDir, setParentDir] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const pickDir = async () => {
    const selected = await open({ directory: true, multiple: false, title: tr("选择存放位置") });
    if (typeof selected === "string") setParentDir(selected);
  };

  const clone = async () => {
    if (!url.trim() || !parentDir || busy) return;
    setBusy(true);
    setError(null);
    try {
      const path = await cloneRemote(url.trim(), parentDir, proxy, requestGitCredential);
      // Persist the proxy globally so all later syncs reuse it.
      saveGlobalProxy(proxy);
      emit(GIT_PROXY_EVENT, { proxy }).catch(() => {});
      setDone(true);
      // Hand the new workspace to the opener main window.
      emit(WORKSPACE_OPEN_EVENT, { target: src, path }).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return <Notice>{tr("克隆完成，已在主窗口打开。")}</Notice>;
  }

  return (
    <div
      className="space-y-3 rounded-xl p-4"
      style={{ background: "var(--bg-elev)", border: "1px solid var(--border)" }}
    >
      <div className="text-[12px]" style={{ color: "var(--text-muted)" }}>
        {tr("当前是空项目。克隆一个远程 git 仓库作为笔记库：")}</div>
      <Field label={tr("远程仓库地址")}>
        <Input
          value={url}
          placeholder={tr("git@github.com:user/notes.git 或 https://…")}
          onChange={setUrl}
        />
      </Field>
      <Field label={tr("同步代理（全局，所有笔记库共用，仅 HTTPS）")}>
        <Input
          value={proxy}
          placeholder={tr("http://127.0.0.1:7890（留空不使用）")}
          onChange={setProxy}
        />
      </Field>
      <Field label={tr("存放位置")}>
        <button
          onClick={() => void pickDir()}
          className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-[13px]"
          style={{
            background: "var(--bg)",
            border: "1px solid var(--border)",
            color: parentDir ? "var(--text)" : "var(--text-muted)",
          }}
        >
          <FolderOpen size={14} className="shrink-0" />
          <span className="truncate">{parentDir ?? tr("选择本地文件夹…")}</span>
        </button>
      </Field>
      {parentDir && url.trim() && (
        <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
          {tr("将克隆到")}{" "}{parentDir}/{repoNameFromUrl(url.trim())}
        </div>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="flex justify-end pt-1">
        <TextButton primary disabled={!url.trim() || !parentDir || busy} onClick={() => void clone()}>
          {busy ? tr("克隆中…") : tr("克隆并打开")}
        </TextButton>
      </div>
    </div>
  );
}

/** Workspace with no synced remote yet: init + attach, or go local-only. */
function AttachSection({
  ws,
  isRepo,
  onAttached,
}: {
  ws: string;
  /** Already a local repo (local-only mode) — offer attaching a remote only. */
  isRepo: boolean;
  onAttached: () => Promise<void>;
}) {
  useLanguage();
  const requestGitCredential = useAppStore((s) => s.requestGitCredential);
  const [url, setUrl] = useState("");
  const [proxy, setProxy] = useState(() => readGlobalProxy());
  const [busy, setBusy] = useState<"attach" | "local" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const attach = async () => {
    if (!url.trim() || busy) return;
    setBusy("attach");
    setError(null);
    try {
      await attachRemote(ws, url.trim(), proxy, requestGitCredential);
      // Persist the proxy globally so subsequent syncs reuse it without re-entry.
      saveGlobalProxy(proxy);
      emit(GIT_PROXY_EVENT, { proxy }).catch(() => {});
      emit(GIT_ATTACHED_EVENT, { workspace: ws }).catch(() => {});
      await onAttached();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const initLocal = async () => {
    if (busy) return;
    setBusy("local");
    setError(null);
    try {
      await initLocalRepo(ws);
      // Same event as attaching: the main window re-probes git info, which
      // makes the title-bar sync button appear.
      emit(GIT_ATTACHED_EVENT, { workspace: ws }).catch(() => {});
      await onAttached();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="space-y-3 rounded-xl p-4"
      style={{ background: "var(--bg-elev)", border: "1px solid var(--border)" }}
    >
      <div className="text-[12px]" style={{ color: "var(--text-muted)" }}>
        {isRepo
          ? tr("关联远程仓库后即可在多台设备间同步（远程已有内容会自动合并进来）：")
          : tr("「{{0}}」尚未开启同步。关联远程仓库可在多台设备间同步（远程已有内容会自动合并进来）；也可以仅本地使用，把修改提交为本地版本快照：", { 0: basename(ws) })}
      </div>
      <Field label={tr("远程仓库地址")}>
        <Input
          value={url}
          placeholder={tr("git@github.com:user/notes.git 或 https://…")}
          onChange={setUrl}
        />
      </Field>
      <Field label={tr("同步代理（全局，所有笔记库共用，仅 HTTPS）")}>
        <Input
          value={proxy}
          placeholder={tr("http://127.0.0.1:7890（留空不使用）")}
          onChange={setProxy}
        />
      </Field>
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="flex items-center justify-end gap-2 pt-1">
        {!isRepo && (
          <TextButton disabled={!!busy} onClick={() => void initLocal()}>
            {busy === "local" ? tr("初始化中…") : tr("仅本地使用")}
          </TextButton>
        )}
        <TextButton primary disabled={!url.trim() || !!busy} onClick={() => void attach()}>
          {busy === "attach" ? tr("关联中…") : tr("关联并初始化")}
        </TextButton>
      </div>
    </div>
  );
}

/** Synced workspace: remote info (unless local-only), manual sync, auto-sync schedule. */
function ConnectedSection({
  ws,
  src,
  info,
  sync,
  local,
  onChanged,
}: {
  ws: string;
  src: string;
  info: GitInfo;
  sync: { syncState: SyncState; lastSyncMessage: string | null; lastSyncAt: number | null };
  /** Local-only mode (no remote): hide the remote URL / proxy rows. */
  local: boolean;
  onChanged: () => Promise<void>;
}) {
  useLanguage();
  const [editingUrl, setEditingUrl] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [config, setConfig] = useState<SyncConfig>(() => readSyncConfig(ws));
  useEffect(() => setConfig(readSyncConfig(ws)), [ws]);
  // The proxy is global (shared by all workspaces), not part of SyncConfig.
  const [proxy, setProxy] = useState(() => readGlobalProxy());
  // Reflect proxy edits made from another window/section.
  useEffect(() => {
    const un = listen<{ proxy: string }>(GIT_PROXY_EVENT, ({ payload }) =>
      setProxy(payload.proxy),
    );
    return () => void un.then((f) => f());
  }, []);

  const updateConfig = (patch: Partial<SyncConfig>) => {
    const next = { ...config, ...patch };
    setConfig(next);
    saveSyncConfig(ws, next);
    emit(SYNC_CONFIG_EVENT, { workspace: ws }).catch(() => {});
  };

  const updateProxy = (next: string) => {
    setProxy(next);
    saveGlobalProxy(next);
    emit(GIT_PROXY_EVENT, { proxy: next }).catch(() => {});
  };

  const saveUrl = async () => {
    const url = editingUrl?.trim();
    if (!url) return;
    const out = await gitRun(ws, ["remote", "set-url", "origin", url]);
    if (out.code !== 0) {
      setUrlError(out.stderr.trim().split("\n")[0] || tr("修改失败"));
      return;
    }
    setUrlError(null);
    setEditingUrl(null);
    emit(GIT_ATTACHED_EVENT, { workspace: ws }).catch(() => {});
    await onChanged();
  };

  const syncing = sync.syncState === "syncing";
  const statusColor =
    sync.syncState === "error"
      ? "var(--danger, #ef4444)"
      : sync.syncState === "conflict"
        ? "#d97706"
        : "var(--text-muted)";

  return (
    <>
      <Card>
        {local ? (
          <Row title={tr("同步方式")} desc={tr("修改提交到本地 git 仓库作为版本快照，不会推送到任何远程")}>
            <span className="flex items-center gap-1.5 text-[12px]" style={{ color: "var(--text-soft)" }}>
              <FolderOpen size={13} />
              {tr("仅本地")}</span>
          </Row>
        ) : (
          <Row title={tr("远程地址")} desc={editingUrl === null ? (info.remoteUrl ?? "") : undefined}>
            {editingUrl === null ? (
              <IconButton title={tr("修改远程地址")} onClick={() => setEditingUrl(info.remoteUrl ?? "")}>
                <Pencil size={15} />
              </IconButton>
            ) : (
              <div className="flex w-[300px] items-center gap-1">
                <Input value={editingUrl} onChange={setEditingUrl} />
                <IconButton title={tr("保存")} onClick={() => void saveUrl()}>
                  <Check size={15} />
                </IconButton>
                <IconButton title={tr("取消")} onClick={() => { setEditingUrl(null); setUrlError(null); }}>
                  <X size={15} />
                </IconButton>
              </div>
            )}
          </Row>
        )}
        {urlError && (
          <div className="px-4 py-2 text-[11px]" style={{ color: "var(--danger, #ef4444)" }}>
            {urlError}
          </div>
        )}
        <Row title={tr("当前分支")}>
          <span className="flex items-center gap-1.5 text-[12px]" style={{ color: "var(--text-soft)" }}>
            <GitBranch size={13} />
            {info.branch ?? "—"}
          </span>
        </Row>
        <Row
          title={tr("立即同步")}
          desc={
            (sync.lastSyncMessage ?? SYNC_STATE_LABEL[sync.syncState]) +
            (sync.lastSyncAt
              ? ` · ${new Date(sync.lastSyncAt).toLocaleTimeString(currentLanguage(), { hour12: false })}`
              : "")
          }
        >
          <div className="flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: statusColor }} />
            <TextButton
              primary
              disabled={syncing}
              onClick={() => emit(SYNC_REQUEST_EVENT, { target: src }).catch(() => {})}
            >
              {syncing ? tr("同步中…") : tr("同步")}
            </TextButton>
          </div>
        </Row>
      </Card>

      <Card>
        <Row title={tr("自动同步")} desc={tr("按固定间隔在后台自动执行同步")}>
          <Toggle checked={config.autoSync} onChange={(autoSync) => updateConfig({ autoSync })} />
        </Row>
        <Row
          title={tr("同步间隔")}
          desc={config.autoSync ? tr("两次自动同步之间的时间") : tr("开启自动同步后按此频率执行")}
        >
          <Stepper
            value={config.intervalMin}
            min={1}
            max={60}
            step={1}
            format={(v) => tr("{{0}}分钟", { 0: v })}
            onChange={(intervalMin) => updateConfig({ intervalMin })}
          />
        </Row>
        <Row
          title={tr("自动同步时提交更改")}
          desc={tr("关闭后自动同步只拉取和推送，提交在标题栏同步菜单的“手动同步”中完成")}
        >
          <Toggle checked={config.autoCommit} onChange={(autoCommit) => updateConfig({ autoCommit })} />
        </Row>
        <Row
          title={tr("新建的文件自动添加到 Git")}
          desc={tr("在 Idea Note 中新建、粘贴、拖入的文件立即纳入同步；其他新文件需在“手动同步”中添加后才会提交")}
        >
          <Toggle checked={config.autoAddNew} onChange={(autoAddNew) => updateConfig({ autoAddNew })} />
        </Row>
        {!local && (
          <Row title={tr("同步代理")} desc={tr("全局设置，所有笔记库共用；仅同步时经此 HTTP 代理，不写入 git 全局配置")}>
            <div className="w-[260px]">
              <Input
                value={proxy}
                placeholder={tr("http://127.0.0.1:7890（留空不使用）")}
                onChange={updateProxy}
              />
            </div>
          </Row>
        )}
      </Card>

      <CommitMessageCard ws={ws} />

      <div className="px-1 text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
        {local
          ? tr("同步流程：将本地修改提交到本地 git 仓库，作为版本快照；关联远程后即可在多台设备间同步。")
          : tr("同步流程：先提交本地修改，再拉取远程并合并，最后推送。两端改动同一处时，双方内容都会保留在文件中（以 <<<<<<< 标记区分），整理后再次同步即可。")}
      </div>
    </>
  );
}

/** Sync commit message: default timestamp, or AI-generated from the diff with
 *  an optional natural-language commit spec fed into the prompt. The whole
 *  config is global (all workspaces share it), like the sync proxy; `ws` is
 *  only the SYNC_CONFIG_EVENT payload so main windows re-read the cache. */
function CommitMessageCard({ ws }: { ws: string }) {
  useLanguage();
  const aiModels = useAppStore((s) => s.aiModels);
  const [config, setConfig] = useState<CommitMessageConfig>(readCommitMessageConfig);

  const persist = useCallback((next: CommitMessageConfig) => {
    setConfig(next);
    saveCommitMessageConfig(next);
    emit(SYNC_CONFIG_EVENT, { workspace: ws }).catch(() => {});
  }, [ws]);

  const update = (patch: Partial<CommitMessageConfig>) => {
    persist({ ...config, ...patch });
  };

  // Populate older AI settings as well as newly selected AI mode below.
  useEffect(() => {
    const saved = readCommitMessageConfig();
    if (saved.mode === "ai" && !saved.convention.trim()) {
      persist({ ...saved, convention: defaultCommitConvention() });
    }
  }, [persist]);

  const modelOptions = aiModels.flatMap((m) =>
    modelIdsOf(m).map((id) => ({
      value: modelSelectionKey(m.id, id),
      label: modelSelectionLabel(m, id),
    })),
  );
  // A stale selection (model deleted) falls back to the first configured one —
  // same as the sync itself does.
  const modelValue =
    config.model && modelOptions.some((o) => o.value === config.model)
      ? config.model
      : (firstModelSelection(aiModels) ?? "");

  return (
    <Card>
      <Row
        title={tr("提交文案")}
        desc={
          (config.mode === "ai"
            ? tr("由 AI 阅读本次改动生成提交说明，生成失败时中止同步并提示错误")
            : tr("使用默认时间戳文案，如 sync: 2026/7/5 14:30:00")) + tr("；全局设置，所有笔记库共用")
        }
      >
        <div className="w-[150px]">
          <Select
            value={config.mode}
            options={[
              { value: "default", label: tr("默认（时间）") },
              { value: "ai", label: tr("AI 生成") },
            ]}
            onChange={(v) => update({
              mode: v as CommitMessageConfig["mode"],
              convention: v === "ai" && !config.convention.trim()
                ? defaultCommitConvention()
                : config.convention,
            })}
          />
        </div>
      </Row>
      {config.mode === "ai" && (
        <>
          <Row
            title={tr("生成模型")}
            desc={
              modelOptions.length > 0
                ? tr("用于生成提交文案的模型")
                : tr("尚未配置 AI 模型，请先在「AI笔记助手」中添加，否则使用默认文案")
            }
          >
            {modelOptions.length > 0 && (
              <ModelPicker
                variant="field"
                configs={aiModels}
                value={modelValue}
                onChange={(model) => update({ model })}
                className="w-[220px]"
                label={
                  modelOptions.find((o) => o.value === modelValue)?.label ??
                  tr("选择模型")
                }
              />
            )}
          </Row>
          <div className="px-4 py-3" style={{ borderColor: "var(--border)" }}>
            <div className="text-[13px] font-medium" style={{ color: "var(--text)" }}>
              {tr("提交规范")}</div>
            <div className="mb-2 mt-0.5 text-[11px] leading-snug" style={{ color: "var(--text-muted)" }}>
              {tr("为空时自动填充当前界面语言的默认规范，可直接编辑；切换生成方式会保留内容")}</div>
            <textarea
              value={config.convention}
              placeholder={tr("例如：以「笔记:」开头，用一句话概括本次改动，不超过 30 字")}
              onChange={(e) => update({ convention: e.target.value })}
              className="h-48 min-h-[64px] w-full resize-y rounded-lg px-2.5 py-2 text-[13px] leading-5 outline-none"
              style={{ background: "var(--bg)", border: "1px solid var(--border)", color: "var(--text)" }}
              onFocus={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
              onBlur={(e) => {
                e.currentTarget.style.borderColor = "var(--border)";
                if (!e.currentTarget.value.trim()) update({ convention: defaultCommitConvention() });
              }}
            />
          </div>
        </>
      )}
    </Card>
  );
}

/** Inline notice banner (info by default, red for danger). */
function Notice({ tone, children }: { tone?: "danger"; children: React.ReactNode }) {
  useLanguage();
  return (
    <div
      className="rounded-xl px-4 py-3 text-[12px] leading-relaxed"
      style={{
        background: "var(--bg-elev)",
        border: "1px solid var(--border)",
        color: tone === "danger" ? "var(--danger, #ef4444)" : "var(--text-soft)",
      }}
    >
      {children}
    </div>
  );
}

/* ---------------------------- code-run tab ----------------------------- */

/** Languages whose runner is a shell: enabling one means a note can run any
 *  command the user can, so they get an extra warning. */
const SHELL_LANGS = new Set(["bash", "powershell", "bat"]);

const RUNNER_LABEL: Record<string, string> = {
  python: "Python",
  node: "JavaScript / Node",
  ruby: "Ruby",
  perl: "Perl",
  bash: "Bash / Shell",
  powershell: "PowerShell",
  bat: "Windows Batch / CMD",
};

/** An empty form for a language the app doesn't ship. */
const emptyRunnerDraft = (): RunnerDraft => ({
  lang: "",
  aliases: "",
  command: "",
  args: "",
  ext: "",
  enabled: true,
  timeoutMs: DEFAULT_TIMEOUT_MS,
});

const draftOf = (runner: CodeRunner): RunnerDraft => ({
  lang: runner.lang,
  aliases: runner.aliases.join(" "),
  command: runner.command,
  args: runner.args.join(" "),
  ext: runner.ext,
  enabled: runner.enabled,
  timeoutMs: runner.timeoutMs,
});

/** The command line a runner produces, mirroring the run record's footer. */
const runnerCommandLine = (command: string, args: string[], ext: string) =>
  [command, ...args, `snippet${ext}`].join(" ");

/**
 * The "代码块执行" tab: the master switch, one card per built-in language
 * runner, and a list of the user's own.
 *
 * Built-in runners are on by default where the platform provides them and can
 * only be re-pointed at a different interpreter — their language ids are owned
 * by the app. Anything else the user adds here can be any language whose
 * interpreter runs a single source file in one command; the rest belong in the
 * integrated terminal. The first run in each workspace still requires
 * confirmation before a note can execute local commands.
 */
function CodeRunTab() {
  useLanguage();
  const config = useAppStore((s) => s.codeRunConfig);
  const setConfig = useAppStore((s) => s.setCodeRunConfig);
  // Saving goes through a Rust command; the settings window renders no toast,
  // so a failure has to show up here or it looks like the toggle did nothing.
  const [saveError, setSaveError] = useState<string | null>(null);

  // null = form closed; "new" = adding; otherwise the lang being edited.
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<RunnerDraft>(emptyRunnerDraft);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const apply = (next: CodeRunConfig) => {
    setSaveError(null);
    void setConfig(next).catch((e) => setSaveError(String(e)));
  };
  const update = (patch: Partial<CodeRunConfig>) => apply({ ...config, ...patch });
  const updateRunner = (lang: string, patch: Partial<CodeRunner>) => {
    apply({
      ...config,
      // Switching a language on means "I want to run this", so it implies the
      // master switch — otherwise the toggle appears to do nothing.
      enabled: config.enabled || patch.enabled === true,
      runners: config.runners.map((r) => (r.lang === lang ? { ...r, ...patch } : r)),
    });
  };

  const builtins = config.runners.filter((r) => isBuiltinLang(r.lang));
  const customs = config.runners.filter((r) => !isBuiltinLang(r.lang));

  const openNew = () => {
    setDraft(emptyRunnerDraft());
    setDraftError(null);
    setEditing("new");
  };
  const openEdit = (runner: CodeRunner) => {
    setDraft(draftOf(runner));
    setDraftError(null);
    setEditing(runner.lang);
  };
  const closeDraft = () => {
    setDraftError(null);
    setEditing(null);
  };

  // Any edit clears the last rejection: leaving it under a field the user just
  // fixed makes a valid form look like it's still broken.
  const editDraft = (patch: Partial<RunnerDraft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setDraftError(null);
  };

  const saveDraft = () => {
    const current =
      editing === "new" ? null : (customs.find((r) => r.lang === editing) ?? null);
    const parsed = parseRunnerDraft(draft, config, current);
    if ("error" in parsed) {
      setDraftError(parsed.error);
      return;
    }
    const { runner } = parsed;
    apply({
      ...config,
      enabled: config.enabled || runner.enabled,
      runners: current
        ? config.runners.map((r) => (r.lang === current.lang ? runner : r))
        : [...config.runners, runner],
    });
    closeDraft();
  };

  const removeRunner = (lang: string) => {
    setConfirmDelete(null);
    if (editing === lang) closeDraft();
    apply({ ...config, runners: config.runners.filter((r) => r.lang !== lang) });
  };

  // Shown live under the form so the effect of "参数" and "扩展名" is visible
  // before saving — the snippet path always lands last, which is easy to miss.
  const draftExt = draft.ext.trim().replace(/^\.?/, ".");
  const draftPreview = draft.command.trim()
    ? runnerCommandLine(
        draft.command.trim(),
        splitArgs(draft.args),
        draftExt === "." ? ".txt" : draftExt,
      )
    : null;

  return (
    <div className="space-y-4">
      <Notice>
        {tr("运行代码块会在你的电脑上真实执行程序，结果显示在独立的运行输出面板。")}</Notice>

      {saveError && <Notice tone="danger">{tr("保存失败：")}{saveError}</Notice>}

      <Card>
        <Row title={tr("启用代码块运行")} desc={tr("关闭后所有代码块都不显示「运行」按钮")}>
          <Toggle checked={config.enabled} onChange={(enabled) => update({ enabled })} />
        </Row>
        <Row title={tr("运行前二次确认")} desc={tr("每次运行代码块前显示确认弹窗")}>
          <Toggle
            checked={config.confirmEveryRun}
            onChange={(confirmEveryRun) => update({ confirmEveryRun })}
          />
        </Row>
        <Row title={tr("运行输出字号")} desc={tr("调整运行输出面板中的文字大小")}>
          <Stepper
            value={config.fontSize}
            min={CODE_RUN_FONT_SIZE_MIN}
            max={CODE_RUN_FONT_SIZE_MAX}
            step={1}
            format={(v) => `${v}px`}
            onChange={(fontSize) => update({ fontSize })}
          />
        </Row>
        <Row title={tr("输出上限")} desc={tr("单次运行最多保留的输出，超出后截断（程序继续运行）")}>
          <Stepper
            value={config.maxOutputKb}
            min={50}
            max={2000}
            step={50}
            format={(v) => `${v} KB`}
            onChange={(maxOutputKb) => update({ maxOutputKb })}
          />
        </Row>
      </Card>

      <div className="space-y-3">
        {builtins.map((runner) => (
          <RunnerCard
            key={runner.lang}
            runner={runner}
            disabled={!config.enabled}
            onChange={(patch) => updateRunner(runner.lang, patch)}
          />
        ))}
      </div>

      <div>
        <div className="mb-2 px-0.5">
          <div className="text-[12px] font-medium" style={{ color: "var(--text-soft)" }}>
            {tr("自定义运行器")}</div>
          <div className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
            {tr("凡是「一条命令跑一个源文件」的语言都可以加，例如 ruby、deno run、go run。 需要交互输入、或要先编译再运行的语言请改用「在终端运行」。")}</div>
        </div>

        {customs.length > 0 && (
          <Card>
            {customs.map((runner) => (
              <div
                key={runner.lang}
                className="flex items-center gap-3 px-4 py-3"
                style={{ opacity: config.enabled ? 1 : 0.55 }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className="truncate text-[13px] font-medium"
                      style={{ color: "var(--text)" }}
                    >
                      {runner.lang}
                    </span>
                    {runner.aliases.length > 0 && (
                      <span
                        className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                        style={{ background: "var(--active)", color: "var(--accent)" }}
                      >
                        {runner.aliases.join(" / ")}
                      </span>
                    )}
                  </div>
                  <div
                    className="mt-0.5 truncate text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {runnerCommandLine(runner.command, runner.args, runner.ext)}
                  </div>
                </div>
                {confirmDelete === runner.lang ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                      {tr("删除？")}</span>
                    <IconButton title={tr("确认删除")} onClick={() => removeRunner(runner.lang)}>
                      <Check size={15} />
                    </IconButton>
                    <IconButton title={tr("取消")} onClick={() => setConfirmDelete(null)}>
                      <X size={15} />
                    </IconButton>
                  </div>
                ) : (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Toggle
                      checked={runner.enabled}
                      onChange={(enabled) => updateRunner(runner.lang, { enabled })}
                    />
                    <IconButton title={tr("编辑")} onClick={() => openEdit(runner)}>
                      <Pencil size={15} />
                    </IconButton>
                    <IconButton title={tr("删除")} onClick={() => setConfirmDelete(runner.lang)}>
                      <Trash2 size={15} />
                    </IconButton>
                  </div>
                )}
              </div>
            ))}
          </Card>
        )}

        {editing !== null ? (
          <div
            className={`space-y-3 rounded-xl p-4 ${customs.length > 0 ? "mt-3" : ""}`}
            style={{ background: "var(--bg-elev)", border: "1px solid var(--border)" }}
          >
            <Field label={tr("语言标识")}>
              <Input
                value={draft.lang}
                placeholder={tr("ruby —— 对应 ```ruby 代码块")}
                onChange={(v) => editDraft({ lang: v })}
              />
            </Field>
            <Field label={tr("别名")}>
              <Input
                value={draft.aliases}
                placeholder={tr("rb —— 可留空，多个用空格分隔")}
                onChange={(v) => editDraft({ aliases: v })}
              />
            </Field>
            <Field label={tr("命令")}>
              <Input
                value={draft.command}
                placeholder={tr("ruby 或解释器的绝对路径")}
                onChange={(v) => editDraft({ command: v })}
              />
            </Field>
            <Field label={tr("参数")}>
              <Input
                value={draft.args}
                placeholder={tr("可留空；代码文件路径会追加在最后")}
                onChange={(v) => editDraft({ args: v })}
              />
            </Field>
            <Field label={tr("扩展名")}>
              <Input
                value={draft.ext}
                placeholder=".rb"
                onChange={(v) => editDraft({ ext: v })}
              />
            </Field>
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-[12px] font-medium" style={{ color: "var(--text-soft)" }}>
                  {tr("超时")}</div>
                <div className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                  {tr("超时后进程会被结束；设为 0 表示不限制")}</div>
              </div>
              <Stepper
                value={Math.round(draft.timeoutMs / 1000)}
                min={0}
                max={600}
                step={5}
                format={(v) => (v === 0 ? tr("不限制") : tr("{{0}} 秒", { 0: v }))}
                onChange={(v) => editDraft({ timeoutMs: v * 1000 })}
              />
            </div>
            {draftPreview && (
              <div className="truncate text-[11px]" style={{ color: "var(--text-muted)" }}>
                {tr("将执行：")}{draftPreview}
              </div>
            )}
            {draftError && (
              <div className="text-[11px]" style={{ color: "var(--danger, #ef4444)" }}>
                {draftError}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <TextButton onClick={closeDraft}>{tr("取消")}</TextButton>
              <TextButton primary onClick={saveDraft}>
                {tr("保存")}</TextButton>
            </div>
          </div>
        ) : (
          <button
            onClick={openNew}
            className={`flex w-full items-center justify-center gap-1.5 rounded-xl py-2.5 text-[13px] font-medium transition-colors ${
              customs.length > 0 ? "mt-3" : ""
            }`}
            style={{ border: "1px dashed var(--border)", color: "var(--text-soft)" }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "var(--hover)")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
          >
            <Plus size={15} />
            {tr("添加运行器")}</button>
        )}
      </div>

      <Notice>
        {tr("应用启动时会读取登录 Shell 的 PATH。若解释器仍无法找到，请在「命令」里填写绝对路径。")}</Notice>
    </div>
  );
}

function RunnerCard({
  runner,
  disabled,
  onChange,
}: {
  runner: CodeRunner;
  disabled: boolean;
  onChange: (patch: Partial<CodeRunner>) => void;
}) {
  useLanguage();
  const label = RUNNER_LABEL[runner.lang] ?? runner.lang;
  const langs = [runner.lang, ...runner.aliases].join(" / ");

  return (
    <div
      className="overflow-hidden rounded-xl"
      style={{
        background: "var(--bg-elev)",
        border: "1px solid var(--border)",
        opacity: disabled ? 0.55 : 1,
      }}
    >
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium" style={{ color: "var(--text)" }}>
            {label}
          </div>
          <div
            className="mt-0.5 truncate text-[11px]"
            style={{ color: "var(--text-muted)" }}
          >
            {tr("匹配 ```")}{langs}
          </div>
        </div>
        <Toggle checked={runner.enabled} onChange={(enabled) => onChange({ enabled })} />
      </div>

      {runner.enabled && (
        <div className="space-y-3 px-4 pb-4" style={{ borderTop: "1px solid var(--border)" }}>
          {SHELL_LANGS.has(runner.lang) && (
            <div className="pt-3">
              <Notice tone="danger">
                {tr("Shell 代码块可以执行任何命令（包括删除文件）。只在你完全信任笔记来源时开启。")}</Notice>
            </div>
          )}
          <div className={SHELL_LANGS.has(runner.lang) ? "" : "pt-3"}>
            <Field label={tr("命令")}>
              <Input
                value={runner.command}
                onChange={(command) => onChange({ command })}
                placeholder={tr("python3 或解释器的绝对路径")}
              />
            </Field>
          </div>
          <Field label={tr("参数")}>
            <Input
              value={runner.args.join(" ")}
              onChange={(v) => onChange({ args: splitArgs(v) })}
              placeholder={tr("传给解释器的参数，代码文件路径会追加在最后")}
            />
          </Field>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-[12px] font-medium" style={{ color: "var(--text-soft)" }}>
                {tr("超时")}</div>
              <div className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                {tr("超时后进程会被结束；设为 0 表示不限制")}</div>
            </div>
            <Stepper
              value={Math.round(runner.timeoutMs / 1000)}
              min={0}
              max={600}
              step={5}
              format={(v) => (v === 0 ? tr("不限制") : tr("{{0}} 秒", { 0: v }))}
              onChange={(v) => onChange({ timeoutMs: v * 1000 })}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/* --------------------------- attachments tab --------------------------- */

/**
 * The "图片/附件" tab: where files pasted into a markdown note are written.
 * The config is per workspace (persisted in sync-config.json, keyed by the
 * opener window's workspace), so it needs an open workspace to edit. Images and
 * attachments are configured independently; each can save beside the note,
 * under the workspace root, or in a fixed absolute folder.
 */
function AttachmentsTab() {
  useLanguage();
  const [ws, setWs] = useState<string | null>(() => readSyncContext().ws);
  // Track the opener workspace when an open settings window is refocused.
  useEffect(() => {
    const un = listen<{ ws: string | null }>(SETTINGS_CONTEXT_EVENT, ({ payload }) =>
      setWs(payload.ws),
    );
    return () => {
      un.then((fn) => fn());
    };
  }, []);

  const [config, setConfig] = useState<AttachmentConfig>(() => readAttachmentConfig(ws));
  // readAttachmentConfig / saveAttachmentConfig read the in-memory cache; warm it
  // before rendering the editable cards so a save can't clobber the sibling sync
  // config off a cold cache (same guard as SyncTab).
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let alive = true;
    void ensureSyncConfigsLoaded().then(() => {
      if (!alive) return;
      setConfig(readAttachmentConfig(ws));
      setLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, [ws]);

  if (!ws) {
    return (
      <Notice>{tr("图片 / 附件目录按工程分别保存。请先在主窗口打开一个工程，再回到这里配置。")}</Notice>
    );
  }
  if (!loaded) return null;

  const update = (patch: Partial<AttachmentConfig>) => {
    const next = { ...config, ...patch };
    setConfig(next);
    saveAttachmentConfig(ws, next);
    emit(SYNC_CONFIG_EVENT, { workspace: ws }).catch(() => {});
  };

  return (
    <div className="space-y-4">
      <LocationCard
        title={tr("图片")}
        desc={tr("在笔记中粘贴截图或图片文件时的保存位置")}
        location={config.imageLocation}
        dir={config.imageDir}
        onLocation={(imageLocation) => update({ imageLocation })}
        onDir={(imageDir) => update({ imageDir })}
      />
      <LocationCard
        title={tr("附件")}
        desc={tr("粘贴非图片文件（PDF、压缩包等）时的保存位置")}
        location={config.attachmentLocation}
        dir={config.attachmentDir}
        onLocation={(attachmentLocation) => update({ attachmentLocation })}
        onDir={(attachmentDir) => update({ attachmentDir })}
      />

      <div className="px-1 text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
        {tr("以上配置仅作用于当前工程，随工程单独保存。在 Markdown 中粘贴剪贴板里的图片或文件时，真实文件会保存到上面的目录，笔记中插入对应的引用（图片为")}{" "}<code>![](…)</code>{tr("，附件为")}{" "}<code>{tr("[文件名](…)")}</code>）。
        <br />
        {tr("笔记目录 / 工程目录模式插入相对链接，便于随仓库同步；绝对目录模式插入绝对路径。粘贴到工程目录或笔记目录时需先保存笔记。")}</div>
    </div>
  );
}

/** One file-kind's save-location config: a location selector + path field. */
function LocationCard({
  title,
  desc,
  location,
  dir,
  onLocation,
  onDir,
}: {
  title: string;
  desc: string;
  location: AttachmentLocation;
  dir: string;
  onLocation: (location: AttachmentLocation) => void;
  onDir: (dir: string) => void;
}) {
  useLanguage();
  const isAbs = location === "absolute";

  const pickAbsolute = async () => {
    const selected = await open({ directory: true, multiple: false, title: tr("选择目录") });
    if (typeof selected === "string") onDir(selected);
  };

  return (
    <Card>
      <Row title={title} desc={desc}>
        <div className="w-[148px]">
          <Select
            value={location}
            options={[
              { value: "relative", label: tr("笔记目录") },
              { value: "project", label: tr("工程目录") },
              { value: "absolute", label: tr("绝对目录") },
            ]}
            onChange={(v) => onLocation(v as AttachmentLocation)}
          />
        </div>
      </Row>
      <Row
        title={isAbs ? tr("绝对路径") : tr("子目录")}
        desc={
          isAbs
            ? tr("文件保存到该绝对目录")
            : location === "project"
              ? tr("相对工程根目录，如 assets/images")
              : tr("相对笔记所在目录，如 assets/images")
        }
      >
        <div className="flex w-[260px] items-center gap-1">
          <Input
            value={dir}
            placeholder={isAbs ? "/Users/you/notes-assets" : "assets/images"}
            onChange={onDir}
          />
          {isAbs && (
            <IconButton title={tr("选择目录")} onClick={() => void pickAbsolute()}>
              <FolderOpen size={15} />
            </IconButton>
          )}
        </div>
      </Row>
    </Card>
  );
}

/* ------------------------------ models tab ------------------------------ */

const uid = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const PROVIDER_LABEL: Record<AiProvider, string> = {
  get openai() { return tr("OpenAI 兼容"); },
  anthropic: "Anthropic",
};
const DEFAULT_BASE_URL: Record<AiProvider, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
};

type Draft = { label: string; provider: AiProvider; baseUrl: string; model: string; apiKey: string };

const emptyDraft: Draft = {
  label: "",
  provider: "openai",
  baseUrl: "",
  model: "",
  apiKey: "",
};

function ModelsTab({
  aiAssistantFontSize,
  setAiAssistantFontSize,
  aiSessionHistoryLimit,
  setAiSessionHistoryLimit,
}: {
  aiAssistantFontSize: number;
  setAiAssistantFontSize: (size: number) => void;
  aiSessionHistoryLimit: number;
  setAiSessionHistoryLimit: (limit: number) => void;
}) {
  useLanguage();
  const aiModels = useAppStore((s) => s.aiModels);
  const addAiModel = useAppStore((s) => s.addAiModel);
  const updateAiModel = useAppStore((s) => s.updateAiModel);
  const removeAiModel = useAppStore((s) => s.removeAiModel);

  // null = form closed; "new" = adding; otherwise the id being edited.
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const openNew = () => {
    setDraft(emptyDraft);
    setFetchError(null);
    setEditing("new");
  };
  const openEdit = (m: AiModel) => {
    setDraft({
      label: m.label,
      provider: m.provider,
      baseUrl: m.baseUrl,
      model: modelIdsOf(m).join("\n"),
      apiKey: m.apiKey,
    });
    setFetchError(null);
    setEditing(m.id);
  };
  const close = () => {
    setFetchError(null);
    setEditing(null);
  };

  const modelIds = parseModelIds(draft.model);
  const canSave = draft.label.trim() && draft.baseUrl.trim() && modelIds.length > 0;

  const save = async () => {
    if (!canSave) return;
    const baseFields = {
      label: draft.label.trim(),
      provider: draft.provider,
      baseUrl: draft.baseUrl.trim(),
      apiKey: draft.apiKey.trim(),
      model: modelIds[0],
      models: modelIds,
    };
    if (editing === "new") await addAiModel({ id: uid(), ...baseFields });
    else if (editing) await updateAiModel(editing, baseFields);
    close();
  };

  const fetchModels = async () => {
    if (!draft.baseUrl.trim()) {
      setFetchError(tr("请先填写 Base URL"));
      return;
    }
    setFetchingModels(true);
    setFetchError(null);
    try {
      const models = await fetchUpstreamModels({
        provider: draft.provider,
        baseUrl: draft.baseUrl.trim(),
        apiKey: draft.apiKey.trim(),
      });
      if (models.length === 0) {
        setFetchError(tr("上游没有返回模型 ID"));
        return;
      }
      setDraft((d) => ({ ...d, model: models.join("\n") }));
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingModels(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <Row title={tr("AI 笔记助手字号")} desc={tr("调整右侧 AI 面板中的文字大小")}>
          <Stepper
            value={aiAssistantFontSize}
            min={11}
            max={18}
            step={1}
            format={(v) => `${v}px`}
            onChange={setAiAssistantFontSize}
          />
        </Row>
        <Row
          title={tr("会话历史保留数量")}
          desc={tr("超过上限后自动删除最早的会话；当前会话和生成中的会话会保留")}
        >
          <NumberSettingInput
            value={aiSessionHistoryLimit}
            min={AI_SESSION_HISTORY_LIMIT_MIN}
            max={AI_SESSION_HISTORY_LIMIT_MAX}
            suffix={tr("条")}
            onChange={setAiSessionHistoryLimit}
          />
        </Row>
      </Card>

      {aiModels.length === 0 && editing === null && (
        <div
          className="rounded-xl px-4 py-8 text-center text-[12px]"
          style={{ background: "var(--bg-elev)", border: "1px solid var(--border)", color: "var(--text-muted)" }}
        >
          {tr("还没有配置模型。添加一个后即可在右侧栏的 AI 聊天里使用。")}</div>
      )}

      {aiModels.length > 0 && (
        <Card>
          {aiModels.map((m) => (
            <div key={m.id} className="flex items-center gap-3 px-4 py-3" style={{ borderColor: "var(--border)" }}>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[13px] font-medium" style={{ color: "var(--text)" }}>
                    {m.label}
                  </span>
                  <span
                    className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                    style={{ background: "var(--active)", color: "var(--accent)" }}
                  >
                    {PROVIDER_LABEL[m.provider]}
                  </span>
                </div>
                <div className="mt-0.5 truncate text-[11px]" style={{ color: "var(--text-muted)" }}>
                  {modelIdsOf(m).join(", ")} · {maskKey(m.apiKey)}
                </div>
              </div>
              {confirmDelete === m.id ? (
                <div className="flex shrink-0 items-center gap-1">
                  <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>{tr("删除？")}</span>
                  <IconButton title={tr("确认删除")} onClick={() => { void removeAiModel(m.id); setConfirmDelete(null); }}>
                    <Check size={15} />
                  </IconButton>
                  <IconButton title={tr("取消")} onClick={() => setConfirmDelete(null)}>
                    <X size={15} />
                  </IconButton>
                </div>
              ) : (
                <div className="flex shrink-0 items-center gap-0.5">
                  <IconButton title={tr("编辑")} onClick={() => openEdit(m)}>
                    <Pencil size={15} />
                  </IconButton>
                  <IconButton title={tr("删除")} onClick={() => setConfirmDelete(m.id)}>
                    <Trash2 size={15} />
                  </IconButton>
                </div>
              )}
            </div>
          ))}
        </Card>
      )}

      {editing !== null ? (
        <div
          className="space-y-3 rounded-xl p-4"
          style={{ background: "var(--bg-elev)", border: "1px solid var(--border)" }}
        >
          <Field label={tr("名称")}>
            <Input value={draft.label} placeholder={tr("例如 DeepSeek")} onChange={(v) => setDraft({ ...draft, label: v })} />
          </Field>
          <Field label={tr("类型")}>
            <Select
              value={draft.provider}
              options={[
                { value: "openai", label: PROVIDER_LABEL.openai },
                { value: "anthropic", label: PROVIDER_LABEL.anthropic },
              ]}
              onChange={(v) => {
                const provider = v as AiProvider;
                setDraft({ ...draft, provider });
              }}
            />
          </Field>
          <Field label="Base URL">
            <Input value={draft.baseUrl} placeholder={DEFAULT_BASE_URL[draft.provider]} onChange={(v) => setDraft({ ...draft, baseUrl: v })} />
          </Field>
          <Field label="API Key">
            <Input value={draft.apiKey} password placeholder="sk-..." onChange={(v) => setDraft({ ...draft, apiKey: v })} />
          </Field>
          <Field
            label={tr("模型 ID")}
            action={
              <IconButton title={tr("从上游获取")} onClick={() => void fetchModels()} disabled={fetchingModels}>
                <DownloadCloud size={14} className={fetchingModels ? "animate-pulse" : ""} />
              </IconButton>
            }
          >
            <ModelIdsInput
              value={draft.model}
              placeholder={draft.provider === "anthropic" ? "claude-sonnet-4-5" : "gpt-4o"}
              onChange={(v) => setDraft({ ...draft, model: v })}
            />
            {fetchError && (
              <div className="mt-1 text-[11px]" style={{ color: "var(--danger, #ef4444)" }}>
                {fetchError}
              </div>
            )}
          </Field>
          <div className="flex justify-end gap-2 pt-1">
            <TextButton onClick={close}>{tr("取消")}</TextButton>
            <TextButton primary disabled={!canSave} onClick={() => void save()}>
              {tr("保存")}</TextButton>
          </div>
        </div>
      ) : (
        <button
          onClick={openNew}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl py-2.5 text-[13px] font-medium transition-colors"
          style={{ border: "1px dashed var(--border)", color: "var(--text-soft)" }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "var(--hover)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
        >
          <Plus size={15} />
          {tr("添加模型")}</button>
      )}
    </div>
  );
}

function maskKey(key: string): string {
  if (!key) return tr("未设置 Key");
  if (key.length <= 8) return "••••";
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

function parseModelIds(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[\n,，]+/)
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  );
}

function Field({
  label,
  action,
  children,
}: {
  label: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  useLanguage();
  return (
    <label className="block">
      <div className="mb-1 flex items-center gap-1.5">
        <span className="text-[12px] font-medium" style={{ color: "var(--text-soft)" }}>
          {label}
        </span>
        {action}
      </div>
      {children}
    </label>
  );
}

function ModelIdsInput({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  useLanguage();
  return (
    <textarea
      value={value}
      placeholder={tr("{{0}}\n每行一个，或用逗号分隔", { 0: placeholder })}
      onChange={(e) => onChange(e.target.value)}
      className="min-h-[76px] w-full resize-y rounded-lg px-2.5 py-2 text-[13px] leading-5 outline-none"
      style={{ background: "var(--bg)", border: "1px solid var(--border)", color: "var(--text)" }}
      onFocus={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
      onBlur={(e) => (e.currentTarget.style.borderColor = "var(--border)")}
    />
  );
}

function Input({
  value,
  onChange,
  placeholder,
  password,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  password?: boolean;
}) {
  useLanguage();
  return (
    <input
      type={password ? "password" : "text"}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className="h-8 w-full rounded-lg px-2.5 text-[13px] outline-none"
      style={{ background: "var(--bg)", border: "1px solid var(--border)", color: "var(--text)" }}
      onFocus={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
      onBlur={(e) => (e.currentTarget.style.borderColor = "var(--border)")}
    />
  );
}

function Select({
  value,
  options,
  onChange,
}: {
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
}) {
  useLanguage();
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-8 w-full rounded-lg px-2 text-[13px] outline-none"
      style={{ background: "var(--bg)", border: "1px solid var(--border)", color: "var(--text)" }}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function TextButton({
  children,
  onClick,
  primary,
  danger,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
}) {
  useLanguage();
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors disabled:opacity-40"
      style={{
        background: primary
          ? "var(--accent)"
          : danger
            ? "var(--danger, #ef4444)"
            : "transparent",
        color: primary || danger ? "#fff" : "var(--text-soft)",
        border: primary || danger ? "none" : "1px solid var(--border)",
      }}
    >
      {children}
    </button>
  );
}

/* ------------------------------ security tab ---------------------------- */

/**
 * The "加密" tab: the vault behind ```secret blocks.
 *
 * Everything here is per workspace, because the vault is a file inside it
 * (.ideanote/vault.json) that travels with the repository — that file is what
 * lets another device open the same notes with the same password.
 *
 * The setup flow refuses to finish until the recovery code is acknowledged.
 * Password plus recovery code are the only two ways in; losing both means the
 * encrypted notes are unreadable forever, by anyone, including us.
 */
function SecurityTab() {
  useLanguage();
  const [ws, setWs] = useState<string | null>(() => readSyncContext().ws);
  useEffect(() => {
    const un = listen<{ ws: string | null }>(SETTINGS_CONTEXT_EVENT, ({ payload }) =>
      setWs(payload.ws),
    );
    return () => {
      un.then((fn) => fn());
    };
  }, []);

  const vaultTtlMinutes = useAppStore((s) => s.vaultTtlMinutes);
  const setVaultTtlMinutes = useAppStore((s) => s.setVaultTtlMinutes);

  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [expiresInSecs, setExpiresInSecs] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // Setup form
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [oldPassword, setOldPassword] = useState("");
  const [recoverySecret, setRecoverySecret] = useState("");
  const [rotationPassword, setRotationPassword] = useState("");
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [replacingRecovery, setReplacingRecovery] = useState(false);
  const [rotationSummary, setRotationSummary] = useState<VaultRotationResult | null>(null);
  const [confirmRotation, setConfirmRotation] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);

  // A one-time recovery code belongs to exactly one workspace. Never leave it
  // visible if the settings window is repointed at another workspace.
  useEffect(() => {
    setRecoveryCode(null);
    setAcknowledged(false);
    setNewPassword("");
    setConfirmPassword("");
    setRecoverySecret("");
    setRotationPassword("");
    setReplacingRecovery(false);
    setRotationSummary(null);
    setConfirmRotation(false);
  }, [ws]);

  const reload = useCallback(async () => {
    if (!ws) return;
    try {
      setStatus(await vaultStatus(ws));
    } catch (e) {
      setError(vaultErrorMessage(e));
    }
  }, [ws]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Keep this window in sync when the main editor unlocks or locks the vault.
  useEffect(() => {
    const un = listen<{ workspace?: string }>(VAULT_EVENT, ({ payload }) => {
      if (!payload.workspace || payload.workspace === ws) void reload();
    });
    return () => {
      un.then((fn) => fn());
    };
  }, [reload, ws]);

  // Rust supplies a snapshot of the fixed session deadline. Count it down locally and
  // re-read just after it reaches zero so Rust remains the source of truth.
  useEffect(() => {
    const initial = status && !status.locked ? status.expiresInSecs : null;
    setExpiresInSecs(initial);
    if (initial === null) return;

    const deadline = Date.now() + initial * 1000;
    const tick = () =>
      setExpiresInSecs(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    const interval = window.setInterval(tick, 1000);
    const expiry = window.setTimeout(() => void reload(), (initial + 1) * 1000);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(expiry);
    };
  }, [status, reload]);

  if (!ws) {
    return <Notice>{tr("加密口令按工程分别保存。请先在主窗口打开一个工程，再回到这里配置。")}</Notice>;
  }

  const setupStage = vaultSetupStage(status?.initialized ?? null, recoveryCode);
  if (setupStage === "loading") return null;

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await action();
      await reload();
      // Other windows hold their own copy of the lock state.
      emit(VAULT_EVENT, { workspace: ws }).catch(() => {});
    } catch (e) {
      setError(vaultErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const rotateMasterKey = async () => {
    if (busy || !rotationPassword) return;
    const operation = uid();
    let prepared = false;
    let invoked = false;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await prepareVaultRotation(ws, operation);
      prepared = true;
      invoked = true;
      const result = await vaultRotateMasterKey(ws, rotationPassword, operation);
      setRotationPassword("");
      setConfirmRotation(false);
      setRotationSummary(result);
      setReplacingRecovery(true);
      setRecoveryCode(result.recoveryCode);
      setAcknowledged(false);
      await reload();
      emit(VAULT_EVENT, { workspace: ws }).catch(() => {});
    } catch (e) {
      setError(vaultErrorMessage(e));
      await reload();
    } finally {
      if (prepared)
        await finishVaultRotation(ws, operation, invoked).catch(() => {});
      setBusy(false);
    }
  };

  /* The one-time code takes precedence over initialized status. */
  if (setupStage === "recovery") {
    return (
      <div className="space-y-4">
        <Notice>
          {replacingRecovery
            ? rotationSummary
              ? tr("MK 已重置，{{0}} 个文件中的 {{1}} 处加密内容已迁移。工作区已锁定，旧恢复码已失效，这串新码只显示一次。", { 0: rotationSummary.filesChanged, 1: rotationSummary.secretsChanged })
              : tr("新恢复码已生效，旧恢复码已失效。这串新码只显示一次，请立即保存。")
            : tr("这串恢复码只显示这一次。抄到密码管理器或纸上——忘记口令时，它是唯一的入口。")}
        </Notice>
        <div
          className="select-all rounded-xl px-4 py-4 text-center text-[13px] tracking-[0.14em]"
          style={{
            background: "var(--bg-elev)",
            border: "1px solid var(--border)",
            color: "var(--text)",
            fontFamily: "var(--font-mono, monospace)",
          }}
        >
          {recoveryCode}
        </div>
        <label
          className="flex cursor-pointer items-start gap-2 px-1 text-[12px] leading-relaxed"
          style={{ color: "var(--text-soft)" }}
        >
          <input
            type="checkbox"
            className="mt-0.5"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
          />
          <span>
            {tr("我已经保存好恢复码。我明白同时丢失口令和恢复码，这些加密内容将永远无法恢复。")}</span>
        </label>
        <div className="flex justify-end">
          <TextButton
            primary
            disabled={!acknowledged}
            onClick={() => {
              setRecoveryCode(null);
              setAcknowledged(false);
              setDone(
                replacingRecovery
                  ? rotationSummary
                    ? tr("MK 重置已完成，新恢复码已保存。工作区已锁定，再次查看密文时需要输入口令。")
                    : tr("新恢复码已保存，旧恢复码已失效。")
                  : tr("加密口令已设置。现在可以在笔记里加密选中的内容了。"),
              );
              setReplacingRecovery(false);
              setRotationSummary(null);
            }}
          >
            {tr("我已保存")}</TextButton>
        </div>
      </div>
    );
  }

  /* --- not set up yet --- */
  if (setupStage === "setup") {
    return (
      <div className="space-y-4">
        <Notice>
          {tr("设置口令后，就能把笔记里的任意一段内容加密。密文随笔记一起提交到仓库，在其他设备上输入同一口令即可打开。")}</Notice>
        <Card>
          <div className="space-y-3 px-4 py-4">
            <Field label={tr("设置口令")}>
              <Input password value={newPassword} onChange={setNewPassword} placeholder={tr("选一个你不会忘的口令")} />
            </Field>
            <Field label={tr("再次输入")}>
              <Input password value={confirmPassword} onChange={setConfirmPassword} placeholder={tr("确认口令")} />
            </Field>
          </div>
        </Card>
        {error && <Notice tone="danger">{error}</Notice>}
        {done && <Notice>{done}</Notice>}
        <div className="flex justify-end">
          <TextButton
            primary
            disabled={busy || !newPassword}
            onClick={() =>
              void run(async () => {
                if (newPassword !== confirmPassword) throw tr("两次输入的口令不一致。");
                const { recoveryCode: code } = await vaultInit(ws, newPassword);
                setNewPassword("");
                setConfirmPassword("");
                setReplacingRecovery(false);
                setRecoveryCode(code);
              })
            }
          >
            {busy ? tr("正在生成密钥…") : tr("设置口令")}
          </TextButton>
        </div>
        <div className="px-1 text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
          {tr("口令本身不会被保存到任何地方。工程目录下会生成")}{" "}<code>.ideanote/vault.json</code>{tr("， 里面只有被口令包裹后的密钥，请把它一起提交到仓库——否则其他设备打不开加密内容。")}</div>
      </div>
    );
  }

  // The stage can only be "ready" here, which requires a loaded status.
  if (!status) return null;

  const expiresInMinutes =
    expiresInSecs === null ? null : Math.max(1, Math.ceil(expiresInSecs / 60));

  /* --- already set up --- */
  return (
    <div className="space-y-4">
      {status.rotationPending && (
        <Notice tone="danger">
          {tr("上次 MK 重置在写入过程中中断。当前新旧 MK 会共同保留，已有内容仍可解密；请输入当前主口令继续完成迁移。")}</Notice>
      )}
      <Card>
        <Row
          title={status.locked ? tr("已上锁") : tr("已解锁")}
          desc={
            status.locked
              ? tr("加密内容当前不可读。在笔记里点击加密块即可解锁。")
              : tr("本次会话已解锁。关闭工程或点击上锁后需要重新输入口令。")
          }
        >
          <TextButton
            disabled={busy || status.locked}
            onClick={() =>
              void run(async () => {
                // The main window owns the editor holding any un-encrypted
                // edits, so it does the locking; we only ask.
                await emit(VAULT_LOCK_REQUEST, { workspace: ws });
              })
            }
          >
            {tr("立即上锁")}</TextButton>
        </Row>
        <Row
          title={tr("口令有效期")}
          desc={tr("从输入口令开始，多长时间内无需再次输入；期间加密、解密或保存不会续期。")}
        >
          <div className="flex flex-col items-end gap-1">
            <div className="w-32">
              <Select
                value={String(vaultTtlMinutes)}
                options={VAULT_TTL_OPTIONS.map((m) => ({
                  value: String(m),
                  label: m < 0 ? tr("立即过期") : m === 0 ? tr("从不过期") : tr("{{0}} 分钟", { 0: m }),
                }))}
                onChange={(v) => {
                  setError(null);
                  void setVaultTtlMinutes(Number(v))
                    .then(reload)
                    .catch((e) => setError(vaultErrorMessage(e)));
                }}
              />
            </div>
            {expiresInMinutes !== null && (
              <span
                className="whitespace-nowrap text-[11px] leading-none"
                style={{ color: "var(--text-muted)" }}
              >
                {tr("距离口令失效还有")}{" "}{expiresInMinutes} {" "}{tr("分钟")}</span>
            )}
          </div>
        </Row>
        {status.slots.map((slot) => (
          <Row
            key={slot.id}
            title={slot.label}
            desc={tr("{{0}} · 创建于 {{1}}", { 0: slot.kind === "recovery" ? tr("恢复码") : tr("口令"), 1: new Date(slot.createdAt).toLocaleDateString() })}
          >
            <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              {slot.keyId}
            </span>
          </Row>
        ))}
      </Card>

      <Card>
        <div className="space-y-3 px-4 py-4">
          <div>
            <div className="text-[13px] font-medium" style={{ color: "var(--text)" }}>
              {tr("重新生成恢复码")}</div>
            <div className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
              {tr("适用于恢复码遗失或未显示的情况。生成后旧恢复码会立即失效，笔记密文不会改变。")}</div>
          </div>
          <Field label={tr("当前口令或恢复码")}>
            <Input
              password
              value={recoverySecret}
              onChange={setRecoverySecret}
              placeholder={tr("用于验证身份")}
            />
          </Field>
          <div className="flex justify-end">
            <TextButton
              primary
              disabled={busy || !recoverySecret || status.rotationPending}
              onClick={() =>
                void run(async () => {
                  const { recoveryCode: code } = await vaultRegenerateRecovery(ws, recoverySecret);
                  setRecoverySecret("");
                  setReplacingRecovery(true);
                  setRotationSummary(null);
                  setRecoveryCode(code);
                })
              }
            >
              {busy ? tr("正在生成…") : tr("生成新恢复码")}
            </TextButton>
          </div>
        </div>
      </Card>

      <Card>
        <div className="space-y-3 px-4 py-4">
          <div className="text-[13px] font-medium" style={{ color: "var(--text)" }}>
            {tr("修改口令")}</div>
          <Field label={tr("当前口令或恢复码")}>
            <Input password value={oldPassword} onChange={setOldPassword} placeholder={tr("用于验证身份")} />
          </Field>
          <Field label={tr("新口令")}>
            <Input password value={newPassword} onChange={setNewPassword} placeholder={tr("新口令")} />
          </Field>
          <Field label={tr("再次输入新口令")}>
            <Input password value={confirmPassword} onChange={setConfirmPassword} placeholder={tr("确认新口令")} />
          </Field>
          <div className="flex justify-end">
            <TextButton
              primary
              disabled={busy || !oldPassword || !newPassword || status.rotationPending}
              onClick={() =>
                void run(async () => {
                  if (newPassword !== confirmPassword) throw tr("两次输入的新口令不一致。");
                  await vaultChangePassword(ws, oldPassword, newPassword);
                  setOldPassword("");
                  setNewPassword("");
                  setConfirmPassword("");
                  setDone(tr("口令已修改。笔记内容没有被改动，其他设备下次输入新口令即可。"));
                })
              }
            >
              {busy ? tr("正在重设密钥…") : tr("修改口令")}
            </TextButton>
          </div>
        </div>
      </Card>

      <Card>
        <div className="space-y-3 px-4 py-4">
          <div>
            <div className="text-[13px] font-medium" style={{ color: "var(--danger, #ef4444)" }}>
              {status.rotationPending ? tr("继续完成 MK 重置") : tr("重置 MK")}
            </div>
            <div className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
              {tr("生成全新的主密钥，并重新加密工作区内所有 Markdown 加密内容。主口令保持不变，但所有相关笔记和 vault.json 都会产生 Git 改动，旧恢复码将在完成后失效。重置完成后会立即清理内存中的 MK 并锁定工作区，再次查看密文时需要输入口令。")}</div>
          </div>
          <Field label={tr("当前主口令（不能使用恢复码）")}>
            <Input
              password
              value={rotationPassword}
              onChange={setRotationPassword}
              placeholder={tr("用于验证并包裹新 MK")}
            />
          </Field>
          {confirmRotation ? (
            <Notice tone="danger">
              {tr("请确认所有编辑窗口都已保存。迁移开始后，打开该工作区的编辑器会暂时变为只读；遇到任何损坏或未知密钥内容将严格中止。")}<div className="mt-3 flex justify-end gap-2">
                <TextButton disabled={busy} onClick={() => setConfirmRotation(false)}>
                  {tr("取消")}</TextButton>
                <TextButton danger disabled={busy || !rotationPassword} onClick={() => void rotateMasterKey()}>
                  {busy ? tr("正在重置 MK…") : status.rotationPending ? tr("继续迁移") : tr("确认重置")}
                </TextButton>
              </div>
            </Notice>
          ) : (
            <div className="flex justify-end">
              <TextButton
                danger
                disabled={busy || !rotationPassword}
                onClick={() => setConfirmRotation(true)}
              >
                {status.rotationPending ? tr("继续完成") : tr("重置 MK")}
              </TextButton>
            </div>
          )}
        </div>
      </Card>

      {error && <Notice tone="danger">{error}</Notice>}
      {done && <Notice>{done}</Notice>}

      <div className="px-1 text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
        {tr("修改口令只会重新包裹密钥，不会重写任何笔记——所以它不产生大量改动，也不会和其他设备冲突。")}<br />
        {tr("请确保")}{" "}<code>.ideanote/vault.json</code> {" "}{tr("已提交到仓库；忽略它会导致其他设备无法解密。")}</div>
    </div>
  );
}

/* ----------------------------- primitives ----------------------------- */

function NavItem({
  tab,
  active,
  onClick,
}: {
  tab: Tab;
  active: boolean;
  onClick: () => void;
}) {
  useLanguage();
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors"
      style={{
        background: active ? "var(--active)" : "transparent",
        color: active ? "var(--accent)" : "var(--text-soft)",
      }}
      onMouseEnter={(e) => {
        if (!active) e.currentTarget.style.background = "var(--hover)";
      }}
      onMouseLeave={(e) => {
        if (!active) e.currentTarget.style.background = "transparent";
      }}
    >
      <span className="shrink-0">{tab.icon}</span>
      <span className="text-[13px] font-medium">{tab.label}</span>
    </button>
  );
}

function IconButton({
  title,
  onClick,
  disabled,
  children,
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  useLanguage();
  return (
    <button
      title={title}
      onClick={onClick}
      disabled={disabled}
      className="flex h-8 w-8 items-center justify-center rounded-lg transition-colors disabled:opacity-40"
      style={{ color: "var(--text-muted)" }}
      onMouseEnter={(e) => {
        if (disabled) return;
        e.currentTarget.style.background = "var(--hover)";
        e.currentTarget.style.color = "var(--text)";
      }}
      onMouseLeave={(e) => {
        if (disabled) return;
        e.currentTarget.style.background = "transparent";
        e.currentTarget.style.color = "var(--text-muted)";
      }}
    >
      {children}
    </button>
  );
}

/** A grouped list container. Direct children (rows) get hairline dividers. */
function Card({ children }: { children: React.ReactNode }) {
  useLanguage();
  return (
    <div
      className="overflow-hidden rounded-xl [&>*+*]:border-t"
      style={{
        background: "var(--bg-elev)",
        border: "1px solid var(--border)",
      }}
    >
      {children}
    </div>
  );
}

function Row({
  title,
  desc,
  children,
}: {
  title: string;
  desc?: string;
  children: React.ReactNode;
}) {
  useLanguage();
  return (
    <div
      className="flex items-center justify-between gap-4 px-4 py-3"
      style={{ borderColor: "var(--border)" }}
    >
      <div className="min-w-0">
        <div className="text-[13px] font-medium" style={{ color: "var(--text)" }}>
          {title}
        </div>
        {desc && (
          <div className="mt-0.5 text-[11px] leading-snug" style={{ color: "var(--text-muted)" }}>
            {desc}
          </div>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Preview({ label, children }: { label: string; children: React.ReactNode }) {
  useLanguage();
  return (
    <div>
      <div className="mb-2 px-1 text-[11px] font-medium uppercase tracking-wide" style={{ color: "var(--text-muted)" }}>
        {label}
      </div>
      <div
        className="rounded-xl p-4"
        style={{ background: "var(--bg-elev)", border: "1px solid var(--border)" }}
      >
        {children}
      </div>
    </div>
  );
}

function NumberSettingInput({
  value,
  min,
  max,
  suffix,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  suffix: string;
  onChange: (value: number) => void;
}) {
  useLanguage();
  const [draft, setDraft] = useState(String(value));

  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const parsed = Number(draft);
    const next = Number.isFinite(parsed)
      ? Math.min(max, Math.max(min, Math.round(parsed)))
      : value;
    setDraft(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <label
      className="flex h-8 items-center overflow-hidden rounded-lg"
      style={{ border: "1px solid var(--border)", background: "var(--bg)" }}
    >
      <input
        type="number"
        value={draft}
        min={min}
        max={max}
        step={1}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setDraft(String(value));
        }}
        className="h-full w-[72px] bg-transparent px-2 text-right text-[13px] font-medium tabular-nums outline-none"
        style={{ color: "var(--text)" }}
      />
      <span className="pr-2 text-[12px]" style={{ color: "var(--text-muted)" }}>
        {suffix}
      </span>
    </label>
  );
}

function Stepper({
  value,
  min,
  max,
  step,
  format,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  useLanguage();
  // Snap to the step grid to avoid float drift (e.g. 1.7500000000001).
  const snap = (n: number) => Math.round(n / step) * step;

  return (
    <div
      className="flex h-8 items-center overflow-hidden rounded-lg"
      style={{ border: "1px solid var(--border)", background: "var(--bg)" }}
    >
      <StepButton disabled={value <= min} onClick={() => onChange(snap(value - step))}>
        <Minus size={14} />
      </StepButton>
      <span
        className="w-[52px] select-none text-center text-[13px] font-medium tabular-nums"
        style={{ color: "var(--text)", borderLeft: "1px solid var(--border)", borderRight: "1px solid var(--border)" }}
      >
        {format(value)}
      </span>
      <StepButton disabled={value >= max} onClick={() => onChange(snap(value + step))}>
        <Plus size={14} />
      </StepButton>
    </div>
  );
}

function StepButton({
  disabled,
  onClick,
  children,
}: {
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  useLanguage();
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="flex h-full w-8 items-center justify-center transition-colors disabled:opacity-30"
      style={{ color: "var(--text-soft)" }}
      onMouseEnter={(e) => {
        if (!disabled) e.currentTarget.style.background = "var(--hover)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = "transparent";
      }}
    >
      {children}
    </button>
  );
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  useLanguage();
  return (
    <button
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-[24px] w-[42px] shrink-0 items-center rounded-full transition-colors"
      style={{ background: checked ? "var(--accent)" : "var(--border)" }}
    >
      <span
        className="absolute h-5 w-5 rounded-full bg-white shadow-sm transition-transform"
        style={{ transform: checked ? "translateX(20px)" : "translateX(2px)" }}
      />
    </button>
  );
}

const HEX6 = /^#[0-9a-fA-F]{6}$/;

/** The 外观 › 主题 block: a grid of theme tiles (built-in + custom), a tile for
 *  creating a new custom theme, import-from-file, and — when a custom theme is
 *  active — an inline colour editor. */
function ThemeSection({
  themeId,
  customThemes,
  setTheme,
  addCustomTheme,
  updateCustomTheme,
  deleteCustomTheme,
  showToast,
}: {
  themeId: string;
  customThemes: ThemeDef[];
  setTheme: (id: string) => void;
  addCustomTheme: (sourceId: string) => string;
  updateCustomTheme: (
    id: string,
    patch: Partial<Pick<ThemeDef, "name" | "dark">> & { colors?: Record<string, string> },
  ) => void;
  deleteCustomTheme: (id: string) => void;
  showToast: (message: string, tone?: "success" | "error") => void;
}) {
  useLanguage();
  const all = [...BUILTIN_THEMES, ...customThemes];
  const active = all.find((t) => t.id === themeId) ?? all[0];
  const editing = active.custom ? active : null;

  // Import one or more theme JSON files. Reuses the clone+patch actions so the store
  // surface stays small: clone the active theme, then overwrite it wholesale.
  const importTheme = async () => {
    let selected: string[] = [];
    try {
      const picked = await open({
        multiple: true,
        title: tr("选择主题 JSON"),
        filters: [
          { name: tr("主题 JSON"), extensions: ["json"] },
          { name: tr("所有文件"), extensions: ["*"] },
        ],
      });
      if (typeof picked === "string") selected = [picked];
      else if (Array.isArray(picked)) selected = picked.filter((p): p is string => typeof p === "string");
      if (selected.length === 0) return;
    } catch {
      showToast(tr("无法选择主题文件"), "error");
      return;
    }

    const imported: string[] = [];
    let failed = 0;
    for (const path of selected) {
      try {
        const data = JSON.parse(await readFile(path));
        const def = normalizeCustomTheme(data, newThemeId());
        if (!def) {
          failed += 1;
          continue;
        }
        const id = addCustomTheme(active.id);
        updateCustomTheme(id, { name: def.name, dark: def.dark, colors: def.colors });
        imported.push(def.name);
      } catch {
        failed += 1;
      }
    }

    if (imported.length === 0) {
      showToast(tr("没有找到可导入的主题"), "error");
    } else if (failed > 0) {
      showToast(tr("已导入 {{0}} 个主题，{{1}} 个失败", { 0: imported.length, 1: failed }), "error");
    } else if (imported.length === 1) {
      showToast(tr("已导入主题「{{0}}」", { 0: imported[0] }));
    } else {
      showToast(tr("已导入 {{0}} 个主题", { 0: imported.length }));
    }
  };

  const exportTheme = (t: ThemeDef) => {
    const json = JSON.stringify(
      { id: t.id, name: t.name, dark: t.dark, colors: t.colors },
      null,
      2,
    );
    void copyText(json);
    showToast(tr("主题 JSON 已复制到剪贴板"));
  };

  const downloadTemplate = async () => {
    let target: string | null = null;
    try {
      target = await save({
        title: tr("下载主题模板"),
        defaultPath: "idea-note-theme-template.json",
        filters: [
          { name: tr("主题 JSON"), extensions: ["json"] },
          { name: tr("所有文件"), extensions: ["*"] },
        ],
      });
      if (!target) return;
    } catch {
      showToast(tr("无法选择保存位置"), "error");
      return;
    }

    const json = JSON.stringify(
      {
        id: "my-theme",
        name: tr("我的主题"),
        dark: active.dark,
        colors: active.colors,
      },
      null,
      2,
    );

    try {
      await writeFile(target, `${json}\n`);
      showToast(tr("主题模板已下载"));
    } catch {
      showToast(tr("无法保存主题模板"), "error");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between px-0.5">
        <span
          className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide"
          style={{ color: "var(--text-muted)" }}
        >
          <Palette size={13} /> {" "}{tr("主题")}</span>
        <div className="flex items-center gap-2">
          <button
            onClick={downloadTemplate}
            className="flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium transition-colors"
            style={{ color: "var(--text-soft)", border: "1px solid var(--border)" }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "var(--hover)")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            title={tr("下载可编辑的主题 JSON 模板")}
          >
            <DownloadCloud size={13} /> {" "}{tr("模板")}</button>
          <button
            onClick={importTheme}
            className="flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium transition-colors"
            style={{ color: "var(--text-soft)", border: "1px solid var(--border)" }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "var(--hover)")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            title={tr("选择 JSON 文件导入主题")}
          >
            <Upload size={13} /> {" "}{tr("导入")}</button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {all.map((t) => (
          <ThemeTile
            key={t.id}
            theme={t}
            selected={t.id === themeId}
            onClick={() => setTheme(t.id)}
          />
        ))}
        <NewThemeTile onClick={() => addCustomTheme(active.id)} />
      </div>

      {editing && (
        <ThemeEditor
          theme={editing}
          onChange={(patch) => updateCustomTheme(editing.id, patch)}
          onDelete={() => deleteCustomTheme(editing.id)}
          onExport={() => exportTheme(editing)}
        />
      )}
    </div>
  );
}

/** A clickable theme preview tile rendering a miniature app window from the
 *  theme's own palette. */
function ThemeTile({
  theme,
  selected,
  onClick,
}: {
  theme: ThemeDef;
  selected: boolean;
  onClick: () => void;
}) {
  useLanguage();
  const k = theme.colors;
  const c = {
    bg: k["--bg"],
    side: k["--sidebar-bg"],
    bar: k["--bg-elev"],
    // --card-border reads better than the very faint --border at this size.
    line: k["--card-border"] || k["--border"],
    text: k["--text-muted"],
    accent: k["--accent"],
    activeRow: k["--active"],
  };

  return (
    <button
      onClick={onClick}
      className="flex flex-col gap-2.5 rounded-2xl p-2.5 text-left transition-all duration-150 hover:-translate-y-0.5"
      style={{
        background: "var(--bg-elev)",
        border: `1px solid ${selected ? "var(--accent)" : "var(--border)"}`,
        boxShadow: selected
          ? "0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent), 0 4px 14px var(--shadow)"
          : "none",
      }}
      onMouseEnter={(e) => {
        if (!selected)
          e.currentTarget.style.borderColor = "color-mix(in srgb, var(--accent) 45%, var(--border))";
      }}
      onMouseLeave={(e) => {
        if (!selected) e.currentTarget.style.borderColor = "var(--border)";
      }}
    >
      {/* miniature app window: top bar, then sidebar + content */}
      <div
        className="flex aspect-[16/10] flex-col overflow-hidden rounded-lg"
        style={{ border: `1px solid ${c.line}`, background: c.bg }}
      >
        {/* title bar with mac traffic lights */}
        <div className="flex items-center gap-1 px-2" style={{ height: "18%", background: c.bar }}>
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: "#ff5f57" }} />
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: "#febc2e" }} />
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: "#28c840" }} />
        </div>
        {/* body */}
        <div className="flex flex-1 overflow-hidden">
          {/* sidebar with an "active file" row */}
          <div className="flex w-[30%] flex-col gap-1 p-1.5" style={{ background: c.side }}>
            <span className="flex h-3.5 items-center rounded px-1" style={{ background: c.activeRow }}>
              <span className="h-1 w-3/4 rounded-full" style={{ background: c.accent }} />
            </span>
            <span className="flex h-3.5 items-center px-1">
              <span className="h-1 w-2/3 rounded-full" style={{ background: c.line }} />
            </span>
            <span className="flex h-3.5 items-center px-1">
              <span className="h-1 w-4/5 rounded-full" style={{ background: c.line }} />
            </span>
          </div>
          {/* editor: heading, body lines, accent "button" */}
          <div className="flex flex-1 flex-col gap-1.5 p-2.5">
            <span className="h-2 w-1/2 rounded" style={{ background: c.text }} />
            <span className="mt-0.5 h-1 w-full rounded-full" style={{ background: c.line }} />
            <span className="h-1 w-5/6 rounded-full" style={{ background: c.line }} />
            <span className="h-1 w-2/3 rounded-full" style={{ background: c.line }} />
            <span className="mt-auto h-2.5 w-9 self-end rounded-full" style={{ background: c.accent }} />
          </div>
        </div>
      </div>

      {/* label + radio */}
      <div className="flex items-center justify-between px-1 pb-0.5">
        <span
          className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium"
          style={{ color: selected ? "var(--text)" : "var(--text-soft)" }}
        >
          {theme.dark ? (
            <Moon size={14} className="shrink-0" style={{ color: "#8b9cf9" }} />
          ) : (
            <Sun size={14} className="shrink-0" style={{ color: "#f59e0b" }} />
          )}
          <span className="truncate">{theme.custom ? theme.name : tr(theme.name)}</span>
        </span>
        <span
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full transition-colors"
          style={{
            background: selected ? "var(--accent)" : "transparent",
            border: selected ? "none" : "1.5px solid var(--border)",
            color: "#fff",
          }}
        >
          {selected && <Check size={11} strokeWidth={3} />}
        </span>
      </div>
    </button>
  );
}

/** Dashed tile that clones the active theme into a new editable custom theme. */
function NewThemeTile({ onClick }: { onClick: () => void }) {
  useLanguage();
  return (
    <button
      onClick={onClick}
      className="flex flex-col items-center justify-center gap-1.5 rounded-2xl p-2.5 transition-all duration-150 hover:-translate-y-0.5"
      style={{ border: "1.5px dashed var(--border)", color: "var(--text-muted)", minHeight: 120 }}
      onMouseEnter={(e) => {
        e.currentTarget.style.borderColor = "color-mix(in srgb, var(--accent) 50%, var(--border))";
        e.currentTarget.style.color = "var(--text-soft)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = "var(--border)";
        e.currentTarget.style.color = "var(--text-muted)";
      }}
    >
      <Plus size={20} />
      <span className="text-[12px] font-medium">{tr("新建主题")}</span>
    </button>
  );
}

/** Inline editor for a custom theme: name, base mode, every colour token, plus
 *  export / delete. Edits are applied live to the running app. */
function ThemeEditor({
  theme,
  onChange,
  onDelete,
  onExport,
}: {
  theme: ThemeDef;
  onChange: (
    patch: Partial<Pick<ThemeDef, "name" | "dark">> & { colors?: Record<string, string> },
  ) => void;
  onDelete: () => void;
  onExport: () => void;
}) {
  useLanguage();
  return (
    <div
      className="space-y-4 rounded-xl p-4"
      style={{ background: "var(--bg-elev)", border: "1px solid var(--border)" }}
    >
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <Input value={theme.name} onChange={(v) => onChange({ name: v })} placeholder={tr("主题名称")} />
        </div>
        <button
          onClick={() => onChange({ dark: !theme.dark })}
          className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium transition-colors"
          style={{ border: "1px solid var(--border)", color: "var(--text-soft)" }}
          title={tr("切换深/浅基底（影响差异高亮等跟随模式的细节）")}
        >
          {theme.dark ? <Moon size={14} /> : <Sun size={14} />}
          {theme.dark ? tr("深色基底") : tr("浅色基底")}
        </button>
        <IconButton title={tr("复制主题 JSON")} onClick={onExport}>
          <Copy size={15} />
        </IconButton>
        <IconButton title={tr("删除此主题")} onClick={onDelete}>
          <Trash2 size={15} />
        </IconButton>
      </div>

      {THEME_TOKEN_GROUPS.map((g) => (
        <div key={g.group}>
          <div
            className="mb-2 text-[11px] font-medium uppercase tracking-wide"
            style={{ color: "var(--text-muted)" }}
          >
            {g.group}
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-2">
            {g.tokens.map((tk) => (
              <ColorField
                key={tk.key}
                label={tk.label}
                value={theme.colors[tk.key] ?? ""}
                onChange={(v) => onChange({ colors: { [tk.key]: v } })}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** A single token row: swatch + native colour picker + free-text value (so
 *  rgba() tokens like --shadow stay editable). */
function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  useLanguage();
  const hex = HEX6.test(value) ? value : "#000000";
  return (
    <div className="flex items-center gap-2">
      <label
        className="relative h-6 w-6 shrink-0 cursor-pointer overflow-hidden rounded-md"
        style={{ background: value || "transparent", border: "1px solid var(--border)" }}
        title={tr("选择颜色")}
      >
        <input
          type="color"
          value={hex}
          onChange={(e) => onChange(e.target.value)}
          className="absolute -inset-1 cursor-pointer opacity-0"
        />
      </label>
      <span className="min-w-0 flex-1 truncate text-[12px]" style={{ color: "var(--text-soft)" }}>
        {label}
      </span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        className="h-6 w-[96px] rounded-md px-1.5 text-[11px] tabular-nums outline-none"
        style={{ background: "var(--bg)", border: "1px solid var(--border)", color: "var(--text)" }}
        onFocus={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
        onBlur={(e) => (e.currentTarget.style.borderColor = "var(--border)")}
      />
    </div>
  );
}
