import { remapShareAssociations } from "../lib/share/client";
import { tr } from "../i18n/core.ts";
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  WebviewWindow,
  getAllWebviewWindows,
} from "@tauri-apps/api/webviewWindow";
import {
  type ActiveFormats,
  emptyFormats,
} from "../lib/codemirror/activeFormats";
import { isWindows } from "../lib/platform";
import {
  currentProjectGroup,
  projectTabCount,
  revealOpenProject,
  waitForProjectTab,
} from "../lib/projectTabs";
import {
  FileNode,
  listDirectory,
  listNotesIndex,
  readFile,
  fileStat,
  pathIsDir,
  writeFile,
  pickWorkspace,
  pickSavePath,
  createFile,
  createRawFile,
  createFolder,
  deletePath,
  renamePath,
  movePath,
  dirname,
  basename,
  isBinaryImageFile,
  notifyPathsCreated,
  onPathsCreated,
} from "../lib/fs";
import { DirectoryTree } from "../lib/directoryTree";
import { relativePathWithinWorkspace } from "../lib/workspacePath";
import { clearNoteExcerpts } from "../lib/noteExcerpts";
import { abortable } from "../lib/ai/cancellation";
import {
  globalSearchStream,
  stopGlobalSearch as stopGlobalSearchBackend,
  type GlobalSearchHit,
  type SearchOptions,
} from "../lib/search";
import { loadModels, saveModels } from "../lib/ai/config";
import { flushSecretEdits } from "../lib/crypto/secretEdits";
import { vaultRotationBlockReason } from "../lib/crypto/rotation";
import { getActiveView } from "../lib/codemirror/activeView";
import { useRunStore } from "./useRunStore";
import { useInputStore } from "./useInputStore";
import { vaultSetTtl } from "../lib/crypto/vault";
import {
  hasPendingSecretEdits,
  useVaultStore,
  VAULT_ROTATION_ACK,
  VAULT_ROTATION_END,
  VAULT_ROTATION_PREPARE,
  type VaultRotationEnd,
  type VaultRotationPrepare,
} from "./useVaultStore";
import {
  defaultCodeRunConfig,
  loadCodeRunConfig,
  saveCodeRunConfig,
  type CodeRunConfig,
} from "../lib/codeRun/runners";
import type { AiModel } from "../lib/ai/types";
import { generateCommitMessage } from "../lib/ai/commitMessage";
import { firstModelSelection, resolveModelSelection } from "../lib/ai/modelSelection";
import {
  discardWorkingChanges,
  getRepoRoot,
  getGitInfo,
  listWorkingChanges,
  restoreWorkspaceToCommit,
  addToGit,
  commitSelected,
  countUntracked,
  stageOnly,
  syncWorkspace,
  type CommitFile,
  type CommitMessageProvider,
  type FileCommit,
  type GitCredential,
  type GitCredentialProvider,
  type GitInfo,
  type SyncResult,
} from "../lib/git";

import {
  BUILTIN_THEMES,
  applyThemeColors,
  canonicalThemeId,
  makeCustomTheme,
  newThemeId,
  normalizeCustomTheme,
  resolveTheme,
  type ThemeDef,
} from "../themes";

export type { AiModel, AiProvider } from "../lib/ai/types";
export type { ThemeDef } from "../themes";

/** A theme's base mode — drives the `.dark` class and the editor syntax
 *  baseline. The *selected* theme is identified by `themeId`; this is just the
 *  light/dark flavour derived from it. */
type Theme = "light" | "dark";

/** Which list the sidebar shows: file tree, markdown notes, outline, or
 *  workspace-wide search. */
export type SidebarMode = "files" | "notes" | "outline" | "search";

/** Layout of the sidebar's notes mode: time-sorted cards or the folder tree. */
export type NotesViewMode = "cards" | "tree";

/**
 * Markdown editor view mode:
 * - "live": Typora hybrid preview, editable
 * - "source": raw markdown source, editable
 * - "readonly": Typora preview rendered but locked (no editing)
 */
export type MdViewMode = "live" | "source" | "readonly";
export type PresentationMode = "fullscreen" | "slides";

/**
 * Where a pasted image / attachment file is written, and how its markdown link
 * is formed:
 * - "relative": a sub-folder beside the current note (link relative to it)
 * - "project": a sub-folder under the workspace root (link relative to the note)
 * - "absolute": a fixed absolute folder (link is the absolute path)
 */
export type AttachmentLocation = "relative" | "project" | "absolute";

interface AppSettings {
  /** Id of the selected theme (built-in or custom). Source of truth for which
   *  palette is active; `appearanceMode` is the base mode derived from it. */
  themeId: string;
  /** User-created themes, persisted alongside the rest of the settings. */
  customThemes: ThemeDef[];
  appearanceMode: Theme;
  editorFontSize: number;
  editorLineHeight: number;
  editorLineNumbers: boolean;
  /** Editor body font. The persisted value is an `EDITOR_FONT_OPTIONS` key
   *  (`""` = system default); the actual CSS stack is resolved by editorFontStack. */
  editorFontFamily: string;
  /** Editor body font weight (100-700). Headings and bold derive from it via
   *  editorStrongFontWeight, so they stay clear of a heavy body. */
  editorFontWeight: number;
  /** Multiplier scaling every heading level together (1 = default). */
  editorHeadingScale: number;
  /** How many files may be open in the editor tab strip at once. */
  editorMaxTabs: number;
  aiAssistantFontSize: number;
  /** Maximum number of non-empty AI chat sessions kept on disk. */
  aiSessionHistoryLimit: number;
  /** How long an unlocked encryption key may sit in memory: -1 = drop it as
   *  soon as the work needing it is done, 0 = never, >0 = minutes from unlock.
   *  Enforced in Rust; persisted here so it survives a restart. */
  vaultTtlMinutes: number;
  compactSidebar: boolean;
  /** Tighten the editor's vertical rhythm (line spacing + heading padding). */
  compactEditor: boolean;
  /** Whole-UI zoom factor for every app window (1 = 100%). */
  uiZoom: number;
  /** Per-mode sidebar list font sizes (px). */
  sidebarFilesFontSize: number;
  sidebarNotesFontSize: number;
  sidebarOutlineFontSize: number;
  /** Font weight (100-700) shared by every sidebar list — unlike the size, it
   *  reads as one overall preference rather than a per-mode tweak. */
  sidebarFontWeight: number;
  /** Editor keyboard-shortcut overrides: command id -> key (CodeMirror notation).
   *  Absent ids fall back to their built-in default. See lib/codemirror/keybindings. */
  editorKeybindings: Record<string, string>;
}

/** The system default editor font stack — the chosen font (if any) is prepended
 *  before it so a font that isn't installed degrades gracefully. */
export const EDITOR_FONT_DEFAULT_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

/** Editor body font choices shown in Settings › 编辑器. `value` is what's
 *  persisted (`""` = system default); `stack` is the CSS font-family applied,
 *  always ending in a system fallback so an absent font still renders. */
export const EDITOR_FONT_OPTIONS: { value: string; label: string; stack: string }[] = [
  { value: "", get label() { return tr("系统默认"); }, stack: EDITOR_FONT_DEFAULT_STACK },
  { value: "PingFang SC", get label() { return tr("苹方 / PingFang"); }, stack: `"PingFang SC", ${EDITOR_FONT_DEFAULT_STACK}` },
  { value: "Microsoft YaHei", get label() { return tr("微软雅黑 / YaHei"); }, stack: `"Microsoft YaHei", ${EDITOR_FONT_DEFAULT_STACK}` },
  { value: "Source Han Sans", get label() { return tr("思源黑体"); }, stack: `"Source Han Sans SC", "Noto Sans CJK SC", ${EDITOR_FONT_DEFAULT_STACK}` },
  { value: "Source Han Serif", get label() { return tr("思源宋体"); }, stack: `"Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", SimSun, serif` },
  { value: "Songti", get label() { return tr("宋体"); }, stack: `"Songti SC", STSong, SimSun, serif` },
  { value: "Kaiti", get label() { return tr("楷体"); }, stack: `"Kaiti SC", STKaiti, KaiTi, serif` },
  { value: "Heiti", get label() { return tr("黑体"); }, stack: `"Heiti SC", STHeiti, SimHei, sans-serif` },
  { value: "Georgia", get label() { return tr("Georgia（衬线）"); }, stack: `Georgia, "Times New Roman", "Songti SC", SimSun, serif` },
  { value: "monospace", get label() { return tr("等宽 / Monospace"); }, stack: `ui-monospace, SFMono-Regular, "JetBrains Mono", Consolas, "Songti SC", monospace` },
];

/** Resolve a persisted font key to its CSS font-family stack, falling back to
 *  the system default for unknown keys (e.g. an option removed in a later build). */
export function editorFontStack(value: string): string {
  return (EDITOR_FONT_OPTIONS.find((o) => o.value === value) ?? EDITOR_FONT_OPTIONS[0]).stack;
}

export const HEADING_SCALE_MIN = 0.7;
export const HEADING_SCALE_MAX = 1.6;
export const HEADING_SCALE_DEFAULT = 1;

/** Font-weight steppers (editor body + sidebar lists). The step is finer than
 *  the CSS 100 grid so variable fonts can be nudged; static faces snap to the
 *  nearest weight they ship, so neighbouring stops there may look identical. */
export const FONT_WEIGHT_MIN = 100;
export const FONT_WEIGHT_MAX = 700;
export const FONT_WEIGHT_STEP = 20;
export const FONT_WEIGHT_DEFAULT = 400;

/** Snap a font weight to the step grid and clamp it to the stepper's range.
 *  Non-finite input falls back to the default rather than propagating NaN into
 *  the CSS variable, which would silently drop the weight everywhere. */
export function clampFontWeight(value: number): number {
  if (!Number.isFinite(value)) return FONT_WEIGHT_DEFAULT;
  const snapped = Math.round(value / FONT_WEIGHT_STEP) * FONT_WEIGHT_STEP;
  return Math.min(FONT_WEIGHT_MAX, Math.max(FONT_WEIGHT_MIN, snapped));
}

/** Weight for editor headings and `**bold**`, derived from the body weight.
 *  It only ever moves UP: at a body weight of 500 or less the result is the
 *  historical 700, so lightening the body leaves headings untouched. Past that
 *  the body is closing in on bold, so bold lifts out of its way (600 -> 800,
 *  700 -> 900). Fonts without those faces (PingFang caps at Semibold) simply
 *  render the heaviest they have — the contrast narrows but nothing breaks. */
export function editorStrongFontWeight(body: number): number {
  return Math.min(900, Math.max(700, body + 200));
}

/** Sidebar counterpart of editorStrongFontWeight, for the note-card titles and
 *  top-level outline entries that need to sit above the surrounding rows. */
export function sidebarStrongFontWeight(base: number): number {
  return Math.min(700, Math.max(500, base + 100));
}

const ZOOM_MIN = 0.8;
const ZOOM_MAX = 1.5;
const EDITOR_MAX_TABS_MIN = 1;
const EDITOR_MAX_TABS_MAX = 20;
const EDITOR_MAX_TABS_DEFAULT = 5;
const SIDEBAR_FONT_MIN = 11;
const SIDEBAR_FONT_MAX = 20;
const SIDEBAR_FONT_DEFAULT = 14;
/** Must match DEFAULT_TTL_MINUTES in src-tauri/src/crypto.rs. */
const VAULT_TTL_DEFAULT = 15;
/** Offered key lifetimes: -1 = drop it as soon as the work needing it is
 *  done, 0 = never expire, >0 = minutes from successful unlock. */
export const VAULT_TTL_OPTIONS = [-1, 1, 5, 15, 30, 60, 0];

const AI_ASSISTANT_FONT_MIN = 11;
const AI_ASSISTANT_FONT_MAX = 18;
const AI_ASSISTANT_FONT_DEFAULT = 13;
export const AI_SESSION_HISTORY_LIMIT_MIN = 1;
export const AI_SESSION_HISTORY_LIMIT_MAX = 10_000;
export const AI_SESSION_HISTORY_LIMIT_DEFAULT = 100;
export const PRESENTATION_SCALE_MIN = 0.8;
export const PRESENTATION_SCALE_MAX = 2;
export const PRESENTATION_SCALE_DEFAULT = 1.25;
export const PRESENTATION_SCALE_STEP = 0.05;
const IMAGE_DIR_DEFAULT = "assets/images";
const ATTACHMENT_DIR_DEFAULT = "assets/files";

function sanitizeLocation(v: unknown, fb: AttachmentLocation): AttachmentLocation {
  return v === "relative" || v === "project" || v === "absolute" ? v : fb;
}
const RIGHT_PANEL_MIN_WIDTH = 220;
const RIGHT_PANEL_MAX_RATIO = 0.9;

/**
 * An in-app text prompt. Tauri's WKWebView does not implement
 * `window.prompt` (only alert/confirm), so naming dialogs go through this.
 */
export interface PromptRequest {
  title: string;
  defaultValue: string;
  fields?: Array<{
    name: string;
    label: string;
    defaultValue: string;
    placeholder?: string;
    /** Consecutive fields sharing a group id share one row and one label —
     *  used for the image dialog's 宽 × 高 pair. */
    group?: string;
    /** Separator drawn just before the input inside a group (e.g. "×"). */
    prefix?: string;
    /** Explanatory line under the row; the row shows the first one it finds. */
    hint?: string;
    actionLabel?: string;
    onAction?: () =>
      | string
      | null
      | undefined
      | Promise<string | null | undefined>;
  }>;
  onSubmit: (
    value: string,
    values: Record<string, string>,
  ) => void | Promise<void>;
}

export interface GitCredentialPromptRequest {
  dir: string;
  remoteUrl: string;
  defaultUsername: string;
  message: string;
  onSubmit: (credential: GitCredential) => void;
  onCancel: () => void;
}

/** An in-app confirmation dialog (WKWebView's window.confirm is unreliable). */
export interface ConfirmRequest {
  title: string;
  message: string;
  /** Optional secondary copy with an inline action, shown below the message. */
  hint?: {
    before: string;
    actionLabel: string;
    after?: string;
    onAction: () => void | Promise<void>;
  };
  /** Place this confirmation over the central editor instead of the window. */
  placement?: "editor-center";
  /** Label of the primary action button, e.g. "删除". */
  confirmLabel: string;
  onConfirm: () => void | Promise<void>;
  /** Primary button color: destructive red unless set to "primary" (accent). */
  tone?: "danger" | "primary";
  /** Optional second action button (neutral styling), e.g. "新窗口". */
  altLabel?: string;
  onAlt?: () => void | Promise<void>;
}

/** Remote-sync lifecycle for the title-bar button / settings page. */
export type SyncState = "idle" | "syncing" | "success" | "conflict" | "error";

/** A transient toast notification (e.g. sync finished). */
export interface ToastRequest {
  /** Monotonic id so repeated identical messages still restart the timer. */
  id: number;
  message: string;
  tone: "success" | "error";
}

/** Per-workspace auto-sync preferences (manual sync always works). The HTTP
 *  proxy and the commit-message settings are global (shared by all
 *  workspaces) — see readGlobalProxy / readCommitMessageConfig. */
export interface SyncConfig {
  autoSync: boolean;
  intervalMin: number;
  /** false = auto-sync only pulls and pushes; commits come from 手动同步. */
  autoCommit: boolean;
  /** Files created in the app are added to git at once. Syncs commit only
   *  tracked files, so anything else waits for 手动同步 → 添加. */
  autoAddNew: boolean;
}

/** Global sync commit-message settings (shared by all workspaces). */
export interface CommitMessageConfig {
  /** "default" = timestamp (sync: …), "ai" = generated from the staged diff
   *  by the model below (generation failure aborts the sync). */
  mode: "default" | "ai";
  /** AI model selection key (see modelSelection.ts); null = first configured. */
  model: string | null;
  /** Natural-language commit spec fed to the AI prompt verbatim ("" = none). */
  convention: string;
}

interface AppState {
  workspacePath: string | null;
  tree: FileNode[];
  loadingWorkspace: string | null;
  notesTree: FileNode[];
  notesLoading: boolean;
  notesError: string | null;
  notesLoaded: boolean;
  sidebarMode: SidebarMode;
  /** Sub-mode of the sidebar's notes mode (persisted). */
  notesViewMode: NotesViewMode;
  /** Global-search (sidebar search mode) state. Lives in the store so the
   *  query and results survive sidebar-mode switches. */
  searchQuery: string;
  /** Case-sensitive / whole-word / regex input-box toggles (persisted). */
  searchOptions: SearchOptions;
  searchHits: GlobalSearchHit[];
  /** Total hits seen from the backend, including ones not kept for rendering. */
  searchTotalHits: number;
  /** True once the result list reaches its UI rendering limit. */
  searchDisplayLimited: boolean;
  searchTruncated: boolean;
  searchLoading: boolean;
  /** Invalid-regex message from the last search, or null. */
  searchRegexError: string | null;
  /** Bumped by openGlobalSearch so the panel re-focuses its input. */
  searchFocusKey: number;
  /**
   * Folder expand/collapse state, keyed by absolute path. Lives in the store
   * (not per-row local state) so it survives sidebar-mode switches, which
   * unmount and remount the tree. Open folders are also persisted per workspace;
   * an absent key means collapsed.
   */
  expanded: Record<string, boolean>;
  /** Recently opened workspaces, most recent first. */
  recentWorkspaces: string[];
  activeFilePath: string | null;
  /** Open editor tabs, in display order (insertion order). The active tab is
   *  `activeFilePath`. Only the active tab can be dirty — switching tabs saves
   *  first — so background tabs always match disk and re-read on activation. */
  openTabs: string[];
  /** Live content of every open "untitled" draft buffer, keyed by its sentinel
   *  path. Unlike real files (re-read from disk on tab activation), drafts have
   *  no disk backing, so their text is stashed here while in the background. */
  draftContents: Record<string, string>;
  /** Monotonic counter making each new draft's sentinel path unique. */
  draftSeq: number;
  /** Highlighted item in the tree (a file OR a folder). The anchor for
   *  multi-select; opening a file/folder resets to a single selection. */
  selectedPath: string | null;
  /** Multi-selection set for the tree (⌘/Ctrl-click, ⇧-click). Empty when only
   *  `selectedPath` is selected; otherwise the full highlighted set. */
  selectedPaths: string[];
  /** When set, the right pane shows this folder's contents listing. */
  folderViewPath: string | null;
  /** Live Markdown/text content of the active editor. */
  content: string;
  /** In-memory fingerprint of the active file's most recently loaded/saved
   *  content. Null when no text file is active or the disk baseline is unknown. */
  savedContentHash: string | null;
  /** Bumped whenever a new file is loaded, so the editor can reset. */
  docKey: number;
  isDirty: boolean;
  /** Cheap on-disk stat (mtime + byte size) of the active file as of the last
   *  load/save. Compared on window refocus to detect external edits without
   *  reading the file; null while loading or for draft/non-text files. */
  diskStat: { mtime: number; size: number } | null;
  saving: boolean;
  /** A workspace-wide MK migration temporarily makes every matching editor
   *  read-only so clean buffers cannot diverge from the files being replaced. */
  vaultRotationBusy: boolean;
  vaultRotationOperation: string | null;
  theme: Theme;
  appearanceMode: Theme;
  /** Selected theme id (built-in or custom). */
  themeId: string;
  /** User-created themes. */
  customThemes: ThemeDef[];
  editorFontSize: number;
  editorLineHeight: number;
  editorLineNumbers: boolean;
  editorFontFamily: string;
  editorFontWeight: number;
  editorHeadingScale: number;
  editorMaxTabs: number;
  aiAssistantFontSize: number;
  aiSessionHistoryLimit: number;
  vaultTtlMinutes: number;
  compactSidebar: boolean;
  compactEditor: boolean;
  uiZoom: number;
  sidebarFilesFontSize: number;
  sidebarNotesFontSize: number;
  sidebarOutlineFontSize: number;
  sidebarFontWeight: number;
  /** Editor keyboard-shortcut overrides (command id -> key). */
  editorKeybindings: Record<string, string>;
  /** Pasted image / attachment save locations (see AttachmentLocation). */
  imageLocation: AttachmentLocation;
  imageDir: string;
  attachmentLocation: AttachmentLocation;
  attachmentDir: string;
  sidebarOpen: boolean;
  /** Markdown editor view mode (Typora preview / raw source / read-only preview). */
  mdViewMode: MdViewMode;
  /** Immersive, read-only presentation of the current file. Session-only. */
  presentationActive: boolean;
  presentationMode: PresentationMode;
  presentationPage: number;
  presentationPageCount: number;
  /** Presentation content zoom (0.8–2.0). Session-only. */
  presentationScale: number;
  /** Bottom panel hosting the integrated terminal(s). */
  bottomPanelOpen: boolean;
  /** Bottom panel height in px (drag the top border to resize). */
  bottomPanelHeight: number;
  /** Right-hand AI assistant panel. */
  rightPanelOpen: boolean;
  /** Dedicated code-block run-output panel. */
  runPanelOpen: boolean;
  /** Runner table for executable code blocks, synced via "code-runners:changed". */
  codeRunConfig: CodeRunConfig;
  /** Text queued for the active integrated terminal ("在终端运行"). */
  pendingTerminalInput: string | null;
  /** Configured AI models, synced across windows via "ai-models:changed". */
  aiModels: AiModel[];
  /** AI assistant panel width in px. */
  rightPanelWidth: number;
  /** Code-block run-output panel width in px. */
  runPanelWidth: number;
  /** Formatting active at the editor's current selection (toolbar highlight). */
  activeFormats: ActiveFormats;
  /** Pending in-app naming prompt, or null when none is open. */
  prompt: PromptRequest | null;
  /** Pending HTTPS git credential prompt, or null when none is open. */
  gitCredentialPrompt: GitCredentialPromptRequest | null;
  /** Pending in-app confirmation, or null when none is open. */
  confirm: ConfirmRequest | null;
  /** History modal: target path + kind, snapshotted at open time. "file" is
   *  the single-file view; "dir" covers a folder or the whole project. */
  history: { path: string; kind: "file" | "dir" } | null;
  /** Git status of the current workspace (null until probed / no workspace). */
  gitInfo: GitInfo | null;
  syncState: SyncState;
  lastSyncMessage: string | null;
  lastSyncAt: number | null;
  syncConfig: SyncConfig;
  /** Transient sync-result bubble by the title-bar sync button (auto-dismissed). */
  toast: ToastRequest | null;

  openWorkspace: () => Promise<void>;
  /** Open a specific workspace folder (used by the recent-projects menu). */
  openWorkspaceAt: (path: string) => Promise<void>;
  /** Close the current workspace, returning to the empty "no workspace" state. */
  closeWorkspace: () => Promise<void>;
  /** Close the current project; as one of several project tabs, the tab
   *  (window) goes too once the project is closed. */
  closeProjectTab: () => Promise<void>;
  /** Close the workspace in every open window (broadcasts to all mains). */
  closeAllWorkspaces: () => Promise<void>;
  /** Reopen the last workspace from localStorage on app start. */
  restoreWorkspace: () => Promise<void>;
  setSidebarMode: (mode: SidebarMode) => void;
  setNotesViewMode: (mode: NotesViewMode) => void;
  setSearchQuery: (query: string) => void;
  /** Toggle one search option and re-run the current query immediately. */
  toggleSearchOption: (key: keyof SearchOptions) => void;
  /** Run the workspace-wide search now (the panel debounces calls to this). */
  runGlobalSearch: (query: string) => Promise<void>;
  /** Stop the current workspace-wide search and keep the results collected so far. */
  stopGlobalSearch: () => void;
  /** Switch the sidebar to search mode and focus the query input (⌘⇧F). */
  openGlobalSearch: () => void;
  /** Set a folder's expand/collapse state (persisted in `expanded`). */
  setExpanded: (path: string, open: boolean) => void;
  /** Collapse every folder of the workspace (files and notes modes share it). */
  collapseAllFolders: () => void;
  /** Expand every folder of the current sidebar tree; in files mode unread
   *  folders are loaded on the way (see EXPAND_ALL_LIMIT for what is skipped). */
  expandAllFolders: () => Promise<void>;
  /** Expand the folders above `path` and select it in the current sidebar
   *  tree, loading them first in files mode. False outside the workspace. */
  revealInTree: (path: string) => Promise<boolean>;
  refreshTree: () => Promise<void>;
  loadDirectory: (path: string) => Promise<FileNode[]>;
  loadNotes: () => Promise<void>;
  openFile: (path: string) => Promise<void>;
  /** Select a folder: open its README.md if present, else show its listing. */
  openFolder: (node: FileNode) => Promise<void>;
  /** Close the active tab (saving it first if dirty), activating a neighbor. */
  closeFile: () => Promise<void>;
  /** Close one editor tab by path; activates a neighbor if the active one closes. */
  closeTab: (path: string) => Promise<void>;
  /** Close every tab except `path`, which becomes the active tab. */
  closeOtherTabs: (path: string) => Promise<void>;
  /** Close all open tabs, returning the editor to its empty state. */
  closeAllTabs: () => Promise<void>;
  /** Move an open tab from one index to another (drag-to-reorder). */
  reorderTabs: (from: number, to: number) => void;
  setContent: (markdown: string) => void;
  setActiveFormats: (formats: ActiveFormats) => void;
  save: () => Promise<void>;
  /** Re-read the active file from disk when the window regains focus: reload
   *  silently if the buffer is clean, prompt (keep / reload) if it has unsaved
   *  edits. No-op when nothing changed on disk. */
  checkExternalChange: () => Promise<void>;
  /** Open a new empty "untitled" editor tab with no file on disk yet. */
  newDraft: () => Promise<void>;
  /** Flush the active tab before switching away: write a dirty real file, or
   *  stash a draft's live text (no disk write, no prompt). Internal helper. */
  flushActiveTab: () => Promise<void>;
  newFile: (dir: string | null, name: string) => Promise<void>;
  newRawFile: (dir: string | null, name: string) => Promise<void>;
  newFolder: (dir: string | null, name: string) => Promise<void>;
  rename: (path: string, newName: string) => Promise<void>;
  /** Move `path` into `destDir` immediately (no dialog). */
  moveNode: (path: string, destDir: string) => Promise<void>;
  /** Move several paths into `destDir` immediately (no dialog). */
  moveNodes: (paths: string[], destDir: string) => Promise<void>;
  /** Drag-and-drop move with a confirmation dialog; no-ops if already there. */
  requestMove: (path: string, destDir: string) => void;
  /** Drag-and-drop move of several paths, with a count in the confirmation. */
  requestMoveMany: (paths: string[], destDir: string) => void;
  /** Replace the tree multi-selection (and the anchor). */
  setSelection: (paths: string[], anchor?: string | null) => void;
  /** ⌘/Ctrl-click: add/remove `path` from the selection. */
  toggleSelection: (path: string) => void;
  /** ⇧-click: select every visible row between the anchor and `path`. */
  selectRange: (path: string, visibleOrder: string[]) => void;
  /** Drop the multi-selection back to nothing. */
  clearSelection: () => void;
  /** Delete immediately (no dialog) — callers handle their own confirmation. */
  removeNow: (path: string) => Promise<void>;
  /** Delete several paths immediately, refreshing and repairing UI state once. */
  removeManyNow: (paths: string[]) => Promise<void>;
  remove: (path: string) => Promise<void>;
  /** Ask once before deleting several selected paths. */
  removeMany: (paths: string[]) => Promise<void>;
  // In-app prompt: open with a request, the modal calls onSubmit / closePrompt.
  openPrompt: (req: PromptRequest) => void;
  requestGitCredential: GitCredentialProvider;
  requestNewFile: (dir?: string) => void;
  requestNewRawFile: (dir?: string) => void;
  requestNewFolder: (dir?: string) => void;
  requestRename: (path: string) => void;
  closePrompt: () => void;
  closeGitCredentialPrompt: () => void;
  openConfirm: (req: ConfirmRequest) => void;
  closeConfirm: () => void;
  /** Open the history modal: current file + global tabs when a file is open,
   *  otherwise the global project history. */
  openHistory: () => void;
  /** Open the history modal for a specific path (sidebar context menu). */
  openHistoryAt: (path: string, kind: "file" | "dir") => void;
  closeHistory: () => void;
  /** Overwrite the open file with an old version's content (after committing). */
  rollbackToVersion: (commit: FileCommit, oldContent: string) => Promise<void>;
  /** Restore the whole project to a commit snapshot without rewriting history. */
  rollbackWorkspaceToVersion: (commit: FileCommit) => Promise<void>;
  /** Discard selected uncommitted git changes from a history view. */
  discardHistoryChanges: (files: CommitFile[]) => Promise<void>;
  /** Open (or focus) the standalone settings window, optionally on a given tab
   *  (e.g. "sync" to jump straight to 远程同步). */
  openSettings: (tab?: string) => Promise<void>;
  /**
   * Open another full editor window; the current one stays as is. With no
   * argument the new window starts as an empty project, otherwise it opens
   * the given workspace folder.
   */
  /** Resolves to the new window's label, or null when `workspacePath` was
   *  already open somewhere and that tab came forward instead. */
  openNewWindow: (workspacePath?: string) => Promise<string | null>;
  /**
   * Open a project tab: another editor window joined to this window's tab
   * group (or `group`), stacked on the same frame. `show: false` loads it in
   * the background; the promise resolves once the new window has registered.
   */
  openNewTab: (workspacePath?: string, options?: { show?: boolean; group?: string }) => Promise<void>;
  /** Pick a folder, then ask current-vs-new tab and open it there. */
  requestOpenWorkspace: () => Promise<void>;
  /** Ask current-vs-new tab, then open `path` there; when some tab already
   *  has `path` open, switch to it instead. */
  requestOpenWorkspaceAt: (path: string) => void;
  /** The current-vs-new tab question itself (no open-elsewhere check). */
  askOpenWorkspaceAt: (path: string) => void;
  /** Select a theme by id (built-in or custom). */
  setTheme: (themeId: string) => void;
  /** Create a custom theme cloned from `sourceId`, select it, and return its id. */
  addCustomTheme: (sourceId: string) => string;
  /** Patch a custom theme (name / base mode / individual colours). */
  updateCustomTheme: (id: string, patch: Partial<Pick<ThemeDef, "name" | "dark">> & { colors?: Record<string, string> }) => void;
  /** Delete a custom theme; if it was active, fall back to light. */
  deleteCustomTheme: (id: string) => void;
  setEditorFontSize: (size: number) => void;
  setEditorLineHeight: (height: number) => void;
  setEditorFontFamily: (value: string) => void;
  setEditorFontWeight: (weight: number) => void;
  setEditorHeadingScale: (scale: number) => void;
  setEditorLineNumbers: (show: boolean) => void;
  setEditorMaxTabs: (max: number) => void;
  /** Rebind an editor command, or clear its override (key=null) to restore the default. */
  setEditorKeybinding: (commandId: string, key: string | null) => void;
  /** Clear all editor-shortcut overrides, restoring every default. */
  resetEditorKeybindings: () => void;
  setAiAssistantFontSize: (size: number) => void;
  setAiSessionHistoryLimit: (limit: number) => void;
  /** Set how long an unlocked encryption key lives (minutes; 0 = never). */
  setVaultTtlMinutes: (minutes: number) => Promise<void>;
  setVaultRotationState: (busy: boolean, operation?: string | null) => void;
  setCompactSidebar: (compact: boolean) => void;
  setCompactEditor: (compact: boolean) => void;
  setUiZoom: (zoom: number) => void;
  /** Set the list font size (px) for one sidebar mode. */
  setSidebarFontSize: (mode: SidebarMode, size: number) => void;
  /** Set the font weight shared by every sidebar list. */
  setSidebarFontWeight: (weight: number) => void;
  /** Update the active workspace's pasted-image / attachment save locations. */
  setAttachmentSettings: (patch: Partial<AttachmentConfig>) => void;
  toggleTheme: () => void;
  toggleSidebar: () => void;
  setMdViewMode: (mode: MdViewMode) => void;
  /** Present the current file without saving or replacing its editor buffer. */
  enterPresentation: (mode?: PresentationMode) => void;
  exitPresentation: () => void;
  setPresentationScale: (scale: number) => void;
  setPresentationPage: (page: number) => void;
  setPresentationPageCount: (count: number) => void;
  toggleBottomPanel: () => void;
  setBottomPanelHeight: (height: number) => void;
  toggleRightPanel: () => void;
  toggleRunPanel: () => void;
  /** Persist the runner table and broadcast it to the other window. */
  setCodeRunConfig: (config: CodeRunConfig) => Promise<void>;
  /** Queue code for the integrated terminal, opening the panel if needed. */
  sendToTerminal: (text: string) => void;
  /** Called by the terminal that consumed {@link pendingTerminalInput}. */
  clearTerminalInput: () => void;
  setRightPanelWidth: (width: number) => void;
  setRunPanelWidth: (width: number) => void;
  addAiModel: (model: AiModel) => Promise<void>;
  updateAiModel: (id: string, patch: Partial<Omit<AiModel, "id">>) => Promise<void>;
  removeAiModel: (id: string) => Promise<void>;
  /** Re-probe the workspace's git status (after attaching a remote, etc.). */
  refreshGitInfo: () => Promise<void>;
  /** Run a full git sync of the current workspace (main windows only).
   *  `auto` marks the timer's run, which skips committing when the workspace
   *  is in manual-commit mode (SyncConfig.autoCommit = false). */
  syncNow: (opts?: { auto?: boolean }) => Promise<void>;
  /** Internal: run one sync task with the shared status, file reload and
   *  conflict handling; resolves to whether it succeeded. */
  runSyncTask: (task: (workspacePath: string) => Promise<SyncResult>) => Promise<boolean>;
  /** The 手动同步 dialog is open; the auto-sync timer waits meanwhile. */
  manualSyncOpen: boolean;
  setManualSyncOpen: (open: boolean) => void;
  branchManagerOpen: boolean;
  branchTaskBusy: boolean;
  setBranchManagerOpen: (open: boolean) => void;
  /** Serialize branch mutations with sync; true means the task changed files. */
  runBranchTask: (task: (workspacePath: string) => Promise<boolean>) => Promise<void>;
  /** Commit just `paths` (repo-root-relative) with `message`, then pull and
   *  push when `push` and a remote exists. Resolves to whether it succeeded. */
  manualSync: (paths: string[], message: string, push: boolean) => Promise<boolean>;
  /** AI commit message for just `paths`, using 设置 → 提交文案's model and
   *  convention (stages those paths to read their diff). */
  generateManualCommitMessage: (paths: string[]) => Promise<string>;
  setSyncConfig: (patch: Partial<SyncConfig>) => void;
  showToast: (message: string, tone?: ToastRequest["tone"]) => void;
  dismissToast: () => void;
}

const THEME_KEY = "idea-note:theme";
const SETTINGS_KEY = "idea-note:settings";
const WORKSPACE_KEY = "idea-note:workspace";
const SIDEBAR_MODE_KEY = "idea-note:sidebar-mode";
const NOTES_VIEW_KEY = "idea-note:notes-view-mode";
const SEARCH_OPTIONS_KEY = "idea-note:search-options";
const RECENT_WORKSPACES_KEY = "idea-note:recent-workspaces";
const EXPANDED_FOLDERS_KEY = "idea-note:expanded-folders";
const RECENT_MAX = 30;

function readSidebarMode(): SidebarMode {
  const raw = localStorage.getItem(SIDEBAR_MODE_KEY);
  return raw === "notes" || raw === "outline" || raw === "search" ? raw : "files";
}

function readSearchOptions(): SearchOptions {
  try {
    const parsed = JSON.parse(localStorage.getItem(SEARCH_OPTIONS_KEY) ?? "{}");
    return {
      caseSensitive: !!parsed.caseSensitive,
      wholeWord: !!parsed.wholeWord,
      regex: !!parsed.regex,
    };
  } catch {
    return { caseSensitive: false, wholeWord: false, regex: false };
  }
}

function readNotesViewMode(): NotesViewMode {
  return localStorage.getItem(NOTES_VIEW_KEY) === "tree" ? "tree" : "cards";
}

function readRecents(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_WORKSPACES_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

/** Move `path` to the front of the recent list (deduped, capped). */
function pushRecent(path: string): string[] {
  const recents = [path, ...readRecents().filter((p) => p !== path)].slice(0, RECENT_MAX);
  localStorage.setItem(RECENT_WORKSPACES_KEY, JSON.stringify(recents));
  return recents;
}

function dropRecent(path: string): string[] {
  const recents = readRecents().filter((p) => p !== path);
  localStorage.setItem(RECENT_WORKSPACES_KEY, JSON.stringify(recents));
  return recents;
}

/** "Expand all" stops after this many folders, so a huge workspace cannot
 * stall the window. Symlinked folders (possible cycles), hidden folders and
 * node_modules are left closed; they can still be opened one by one. */
const EXPAND_ALL_LIMIT = 2000;
const EXPAND_ALL_SKIP = /^(\.|node_modules$)/;

/** Read the folders left open in one workspace. Only open paths are stored;
 * missing paths therefore retain the default collapsed state. */
function readExpandedFolders(workspacePath: string): Record<string, boolean> {
  try {
    const all = JSON.parse(localStorage.getItem(EXPANDED_FOLDERS_KEY) ?? "{}");
    if (!all || typeof all !== "object" || Array.isArray(all)) return {};
    const paths = (all as Record<string, unknown>)[workspacePath];
    if (!Array.isArray(paths)) return {};
    return Object.fromEntries(
      paths
        .filter((path): path is string => typeof path === "string")
        .map((path) => [path, true]),
    );
  } catch {
    return {};
  }
}

/** Persist an expansion change without overwriting other workspaces (or
 * changes made by another window since this window last loaded its tree).
 * `"all"` with `open: false` collapses every folder of the workspace. */
function saveExpandedFolders(
  workspacePath: string,
  folderPaths: string[] | "all",
  open: boolean,
): void {
  try {
    const raw = JSON.parse(localStorage.getItem(EXPANDED_FOLDERS_KEY) ?? "{}");
    const all: Record<string, unknown> =
      raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const saved = all[workspacePath];
    const paths = new Set(
      Array.isArray(saved)
        ? saved.filter((path): path is string => typeof path === "string")
        : [],
    );
    if (folderPaths === "all") {
      if (!open) paths.clear();
    } else {
      for (const path of folderPaths) {
        if (open) paths.add(path);
        else paths.delete(path);
      }
    }
    all[workspacePath] = [...paths];
    localStorage.setItem(EXPANDED_FOLDERS_KEY, JSON.stringify(all));
  } catch {
    // Expansion still works for this session when local storage is unavailable.
  }
}

/**
 * Append `path` to the open-tab list, evicting the oldest tab(s) when the list
 * would exceed `max`. The just-opened `path` and the previously-active tab are
 * protected from eviction so opening a file never closes the one you came from.
 * All background tabs are clean (only the active tab can be dirty), so dropping
 * a tab never loses unsaved edits.
 */
/** Sentinel path prefix for in-memory "untitled" draft buffers that have no
 *  file on disk yet. A draft lives only in `draftContents` until its first
 *  save, at which point the user is prompted for a name and the sentinel tab
 *  is swapped for the real file path. */
const DRAFT_PREFIX = "untitled://";
export const isDraftPath = (p: string | null | undefined): p is string =>
  !!p && p.startsWith(DRAFT_PREFIX);

/** Fast, non-cryptographic 64-bit-ish fingerprint used only for dirty-state
 * comparisons. Keeping the length and two independent 32-bit lanes makes an
 * accidental match far less likely without retaining a second copy of a note. */
function hashContent(content: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < content.length; i++) {
    const code = content.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  const left = (a >>> 0).toString(16).padStart(8, "0");
  const right = (b >>> 0).toString(16).padStart(8, "0");
  return `${content.length}:${left}${right}`;
}

function addTab(
  tabs: string[],
  path: string,
  max: number,
  activePath: string | null,
): string[] {
  if (tabs.includes(path)) return tabs;
  const next = [...tabs, path];
  while (next.length > max) {
    let idx = next.findIndex((p) => p !== path && p !== activePath);
    // Only protected tabs remain over the limit: drop the oldest non-new one.
    if (idx === -1) idx = next.findIndex((p) => p !== path);
    if (idx === -1) break;
    next.splice(idx, 1);
  }
  return next;
}

/** Drop the oldest tabs until at most `max` remain, never evicting the active. */
function trimTabs(tabs: string[], max: number, activePath: string | null): string[] {
  const next = [...tabs];
  while (next.length > max) {
    const idx = next.findIndex((p) => p !== activePath);
    if (idx === -1) break;
    next.splice(idx, 1);
  }
  return next;
}
/** Cross-window broadcast: the settings window changes a value, the main
 *  window applies it live (and vice-versa). */
const SETTINGS_EVENT = "settings:changed";
/** Broadcast when the AI model list changes; both windows reload from disk. */
const AI_MODELS_EVENT = "ai-models:changed";
/** Broadcast when the code-runner table changes; both windows reload it. */
const CODE_RUNNERS_EVENT = "code-runners:changed";
const SETTINGS_WINDOW = "settings";

/* Remote-sync events. Sync always *runs* in a main window (it owns the tree
 * and editor); the settings window only configures and requests. Payloads
 * carry the target main-window label so multi-window setups stay correct. */
/** settings → main: run a sync now ({ target }). */
export const SYNC_REQUEST_EVENT = "sync:request";
/** main → settings: live sync status ({ syncState, lastSyncMessage, lastSyncAt }). */
export const SYNC_STATE_EVENT = "sync:state";
/** settings → main: auto-sync config changed ({ workspace }). */
export const SYNC_CONFIG_EVENT = "sync:config-changed";
/** settings → main: the global sync proxy changed ({ proxy }). */
export const GIT_PROXY_EVENT = "sync:proxy-changed";
/** settings → main: a remote was attached, re-probe git ({ workspace }). */
export const GIT_ATTACHED_EVENT = "git:attached";
/** settings → main: open a freshly cloned workspace ({ target, path }). */
export const WORKSPACE_OPEN_EVENT = "workspace:open";
/** main → settings (on focus of an existing window): refresh context. */
export const SETTINGS_CONTEXT_EVENT = "settings:context";

// Sync config is now Rust-owned (app config dir, sync-config.json) — it holds a
// proxy / git settings that don't belong in the WebView's localStorage. One map
// for all workspaces is cached in memory so the read/write API stays
// synchronous; the cache is hydrated from the backend on startup (and re-read
// across windows on SYNC_CONFIG_EVENT). Legacy per-workspace localStorage keys
// are imported once. Callers during startup should await ensureSyncConfigsLoaded().
const LEGACY_SYNC_CONFIG_PREFIX = "idea-note:sync:";
const SYNC_INTERVAL_MIN = 1;
const SYNC_INTERVAL_MAX = 60;
const DEFAULT_SYNC_CONFIG: SyncConfig = { autoSync: false, intervalMin: 10, autoCommit: true, autoAddNew: true };
const DEFAULT_COMMIT_MESSAGE_CONFIG: CommitMessageConfig = {
  mode: "default",
  model: null,
  convention: "",
};
/** Reserved sync-config.json key holding globals ({ commitMessage: … }) —
 *  workspace keys are absolute paths, so this can never collide. */
const GLOBAL_CONFIG_KEY = "__global__";

/** Where pasted images / attachments are saved, persisted per workspace. */
export interface AttachmentConfig {
  imageLocation: AttachmentLocation;
  imageDir: string;
  attachmentLocation: AttachmentLocation;
  attachmentDir: string;
}
const DEFAULT_ATTACHMENT_CONFIG: AttachmentConfig = {
  imageLocation: "project",
  imageDir: IMAGE_DIR_DEFAULT,
  attachmentLocation: "project",
  attachmentDir: ATTACHMENT_DIR_DEFAULT,
};

// Everything persisted per workspace, keyed by workspace path in
// sync-config.json: the git sync settings and the image/attachment save dirs.
// (Older builds stored a flat SyncConfig here; normalizeWorkspaceConfig wraps
// those on load — see below.)
interface WorkspaceConfig {
  sync: SyncConfig;
  attachments: AttachmentConfig;
}

let syncConfigCache: Record<string, WorkspaceConfig> = {};
let syncConfigLoaded: Promise<void> | null = null;
/** Global commit-message settings; null = not yet loaded and never saved
 *  in-memory (readers fall back to the default until hydration). */
let commitMessageCache: CommitMessageConfig | null = null;

// The sync proxy is global (one value for all workspaces), stored Rust-side in
// git-proxy.txt. Cached in memory so reads stay synchronous; hydrated on startup
// and re-read across windows on GIT_PROXY_EVENT.
let globalProxyCache = "";
let globalProxyLoaded: Promise<void> | null = null;

export function readGlobalProxy(): string {
  return globalProxyCache;
}

export function saveGlobalProxy(proxy: string) {
  globalProxyCache = proxy;
  void invoke("git_proxy_save", { proxy }).catch(() => {});
}

/** Hydrate the global proxy from the backend once (idempotent). On first run it
 *  also imports a proxy from any legacy per-workspace sync config. */
export function ensureGlobalProxyLoaded(): Promise<void> {
  if (!globalProxyLoaded) {
    globalProxyLoaded = (async () => {
      let disk = "";
      try {
        disk = await invoke<string>("git_proxy_load");
      } catch {
        /* keep empty */
      }
      if (disk.trim()) {
        globalProxyCache = disk;
        return;
      }
      // One-time migration: adopt the first non-empty proxy that older builds
      // stored per-workspace inside sync-config.json. Read the raw blob since
      // normalizeSyncConfig no longer keeps the proxy field.
      try {
        const raw = JSON.parse(await invoke<string>("sync_config_load"));
        if (raw && typeof raw === "object") {
          for (const cfg of Object.values(raw as Record<string, unknown>)) {
            const legacy = (cfg as { proxy?: unknown })?.proxy;
            if (typeof legacy === "string" && legacy.trim()) {
              globalProxyCache = legacy;
              saveGlobalProxy(legacy);
              break;
            }
          }
        }
      } catch {
        /* no legacy proxy */
      }
    })();
  }
  return globalProxyLoaded;
}

async function reloadGlobalProxy(): Promise<void> {
  await ensureGlobalProxyLoaded();
  try {
    globalProxyCache = await invoke<string>("git_proxy_load");
  } catch {
    /* keep current cache */
  }
}

function normalizeSyncConfig(parsed: unknown): SyncConfig {
  if (!parsed || typeof parsed !== "object") return DEFAULT_SYNC_CONFIG;
  const p = parsed as Partial<SyncConfig>;
  return {
    autoSync: typeof p.autoSync === "boolean" ? p.autoSync : false,
    intervalMin:
      typeof p.intervalMin === "number"
        ? Math.min(SYNC_INTERVAL_MAX, Math.max(SYNC_INTERVAL_MIN, p.intervalMin))
        : DEFAULT_SYNC_CONFIG.intervalMin,
    autoCommit: typeof p.autoCommit === "boolean" ? p.autoCommit : true,
    autoAddNew: typeof p.autoAddNew === "boolean" ? p.autoAddNew : true,
  };
}

function normalizeCommitMessageConfig(parsed: unknown): CommitMessageConfig {
  if (!parsed || typeof parsed !== "object") return DEFAULT_COMMIT_MESSAGE_CONFIG;
  const p = parsed as Partial<CommitMessageConfig>;
  return {
    mode: p.mode === "ai" ? "ai" : "default",
    model: typeof p.model === "string" && p.model ? p.model : null,
    convention: typeof p.convention === "string" ? p.convention : "",
  };
}

function normalizeAttachmentConfig(parsed: unknown): AttachmentConfig {
  if (!parsed || typeof parsed !== "object") return DEFAULT_ATTACHMENT_CONFIG;
  const p = parsed as Partial<AttachmentConfig>;
  return {
    imageLocation: sanitizeLocation(p.imageLocation, DEFAULT_ATTACHMENT_CONFIG.imageLocation),
    imageDir: typeof p.imageDir === "string" ? p.imageDir : DEFAULT_ATTACHMENT_CONFIG.imageDir,
    attachmentLocation: sanitizeLocation(
      p.attachmentLocation,
      DEFAULT_ATTACHMENT_CONFIG.attachmentLocation,
    ),
    attachmentDir:
      typeof p.attachmentDir === "string"
        ? p.attachmentDir
        : DEFAULT_ATTACHMENT_CONFIG.attachmentDir,
  };
}

/** A per-workspace entry. Legacy builds stored a flat SyncConfig
 *  ({ autoSync, intervalMin }) with no nesting; detect and wrap those. */
function normalizeWorkspaceConfig(parsed: unknown): WorkspaceConfig {
  if (!parsed || typeof parsed !== "object") {
    return { sync: DEFAULT_SYNC_CONFIG, attachments: DEFAULT_ATTACHMENT_CONFIG };
  }
  const p = parsed as { sync?: unknown; attachments?: unknown };
  const nested = "sync" in p || "attachments" in p;
  return {
    sync: normalizeSyncConfig(nested ? p.sync : parsed),
    attachments: normalizeAttachmentConfig(p.attachments),
  };
}

function parseSyncConfigMap(raw: string): Record<string, WorkspaceConfig> {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, WorkspaceConfig> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k === GLOBAL_CONFIG_KEY) continue; // globals, not a workspace entry
      out[k] = normalizeWorkspaceConfig(v);
    }
    return out;
  } catch {
    return {};
  }
}

/** The global entry's commit-message settings, or null when the file has no
 *  global entry yet (distinct from "present with default values"). */
function parseGlobalCommitMessage(raw: string): CommitMessageConfig | null {
  try {
    const entry = (JSON.parse(raw) as Record<string, unknown>)?.[GLOBAL_CONFIG_KEY];
    if (!entry || typeof entry !== "object") return null;
    return normalizeCommitMessageConfig((entry as { commitMessage?: unknown }).commitMessage);
  } catch {
    return null;
  }
}

/** One-time adoption of the short-lived per-workspace commit-message fields
 *  (an early build stored commitMessage/commitModel/commitConvention inside
 *  each workspace's sync config): adopt the first entry that actually enabled
 *  AI or wrote a convention. */
function migrateLegacyCommitMessage(raw: string): CommitMessageConfig | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    for (const [k, v] of Object.entries(parsed)) {
      if (k === GLOBAL_CONFIG_KEY || !v || typeof v !== "object") continue;
      const sync = ((v as { sync?: unknown }).sync ?? v) as {
        commitMessage?: unknown;
        commitModel?: unknown;
        commitConvention?: unknown;
      };
      if (
        sync.commitMessage === "ai" ||
        (typeof sync.commitConvention === "string" && sync.commitConvention.trim())
      ) {
        return normalizeCommitMessageConfig({
          mode: sync.commitMessage,
          model: sync.commitModel,
          convention: sync.commitConvention,
        });
      }
    }
  } catch {
    /* nothing to migrate */
  }
  return null;
}

export function readCommitMessageConfig(): CommitMessageConfig {
  return commitMessageCache ?? DEFAULT_COMMIT_MESSAGE_CONFIG;
}

export function saveCommitMessageConfig(config: CommitMessageConfig) {
  commitMessageCache = config;
  void flushSyncConfigs();
}

export function readSyncConfig(workspace: string | null): SyncConfig {
  if (!workspace) return DEFAULT_SYNC_CONFIG;
  return syncConfigCache[workspace]?.sync ?? DEFAULT_SYNC_CONFIG;
}

export function saveSyncConfig(workspace: string, config: SyncConfig) {
  // Update the cache synchronously (readers see it immediately), then flush the
  // whole map. flushSyncConfigs merges disk first, so a write that races the
  // initial load can't clobber other workspaces' configs. Preserve the sibling
  // attachment config so saving one half never drops the other.
  const prev = syncConfigCache[workspace];
  syncConfigCache[workspace] = {
    sync: config,
    attachments: prev?.attachments ?? DEFAULT_ATTACHMENT_CONFIG,
  };
  void flushSyncConfigs();
}

export function readAttachmentConfig(workspace: string | null): AttachmentConfig {
  if (!workspace) return DEFAULT_ATTACHMENT_CONFIG;
  return syncConfigCache[workspace]?.attachments ?? DEFAULT_ATTACHMENT_CONFIG;
}

export function saveAttachmentConfig(workspace: string, config: AttachmentConfig) {
  const prev = syncConfigCache[workspace];
  syncConfigCache[workspace] = {
    sync: prev?.sync ?? DEFAULT_SYNC_CONFIG,
    attachments: config,
  };
  void flushSyncConfigs();
}

async function flushSyncConfigs() {
  await ensureSyncConfigsLoaded();
  try {
    const blob: Record<string, unknown> = { ...syncConfigCache };
    if (commitMessageCache) blob[GLOBAL_CONFIG_KEY] = { commitMessage: commitMessageCache };
    await invoke("sync_config_save", { json: JSON.stringify(blob) });
  } catch {
    /* non-fatal */
  }
}

/** Hydrate the cache from the backend once (idempotent). In-memory edits win
 *  over disk, so a save made before this resolves isn't lost. */
export function ensureSyncConfigsLoaded(): Promise<void> {
  if (!syncConfigLoaded) {
    syncConfigLoaded = (async () => {
      let raw = "{}";
      try {
        raw = await invoke<string>("sync_config_load");
      } catch {
        /* keep empty */
      }
      syncConfigCache = { ...parseSyncConfigMap(raw), ...syncConfigCache };
      // In-memory (pre-load) saves win over disk, mirroring the map merge.
      if (commitMessageCache === null) {
        commitMessageCache = parseGlobalCommitMessage(raw);
        if (commitMessageCache === null) {
          commitMessageCache = migrateLegacyCommitMessage(raw);
          if (commitMessageCache) void flushSyncConfigs();
        }
      }
      migrateLegacySyncConfigs();
    })();
  }
  return syncConfigLoaded;
}

/** Re-read the backend map into the cache (cross-window refresh). The emitting
 *  window has already flushed to disk, so disk is authoritative here. */
async function reloadSyncConfigs(): Promise<void> {
  await ensureSyncConfigsLoaded();
  try {
    const raw = await invoke<string>("sync_config_load");
    syncConfigCache = parseSyncConfigMap(raw);
    commitMessageCache = parseGlobalCommitMessage(raw) ?? commitMessageCache;
  } catch {
    /* keep current cache */
  }
}

// One-time import of legacy per-workspace localStorage entries
// (idea-note:sync:<path>) into the cache, then flush and clear them.
function migrateLegacySyncConfigs() {
  let migrated = false;
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(LEGACY_SYNC_CONFIG_PREFIX)) continue;
    const workspace = key.slice(LEGACY_SYNC_CONFIG_PREFIX.length);
    if (!(workspace in syncConfigCache)) {
      try {
        syncConfigCache[workspace] = normalizeWorkspaceConfig(
          JSON.parse(localStorage.getItem(key) ?? "{}"),
        );
        migrated = true;
      } catch {
        /* skip malformed */
      }
    }
    localStorage.removeItem(key);
  }
  if (migrated) {
    void invoke("sync_config_save", { json: JSON.stringify(syncConfigCache) }).catch(() => {});
  }
}

const preferredTheme: Theme = window.matchMedia("(prefers-color-scheme: dark)")
  .matches
  ? "dark"
  : "light";

/** Keep only string->string entries; tolerate any malformed persisted shape. */
function sanitizeKeybindings(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [id, key] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof key === "string" && key.trim()) out[id] = key;
  }
  return out;
}

function readSettings(): AppSettings {
  const legacyTheme = localStorage.getItem(THEME_KEY) as Theme | null;
  const fallbackMode: Theme =
    legacyTheme === "light" || legacyTheme === "dark"
      ? legacyTheme
      : preferredTheme;
  const fallback: AppSettings = {
    themeId: fallbackMode,
    customThemes: [],
    appearanceMode: fallbackMode,
    editorFontSize: 15,
    editorLineHeight: 1.75,
    editorLineNumbers: true,
    editorFontFamily: "",
    editorFontWeight: FONT_WEIGHT_DEFAULT,
    editorHeadingScale: HEADING_SCALE_DEFAULT,
    editorMaxTabs: EDITOR_MAX_TABS_DEFAULT,
    aiAssistantFontSize: AI_ASSISTANT_FONT_DEFAULT,
    aiSessionHistoryLimit: AI_SESSION_HISTORY_LIMIT_DEFAULT,
    vaultTtlMinutes: VAULT_TTL_DEFAULT,
    compactSidebar: false,
    compactEditor: false,
    uiZoom: 1,
    sidebarFilesFontSize: SIDEBAR_FONT_DEFAULT,
    sidebarNotesFontSize: SIDEBAR_FONT_DEFAULT,
    sidebarOutlineFontSize: SIDEBAR_FONT_DEFAULT,
    sidebarFontWeight: FONT_WEIGHT_DEFAULT,
    editorKeybindings: {},
  };

  const sidebarFont = (v: unknown, fb: number) =>
    typeof v === "number"
      ? Math.min(SIDEBAR_FONT_MAX, Math.max(SIDEBAR_FONT_MIN, v))
      : fb;

  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;

    // Custom themes: keep only well-formed entries (missing colours are filled
    // from the matching base mode by normalizeCustomTheme).
    const customThemes = Array.isArray(parsed.customThemes)
      ? parsed.customThemes
          .map((t) => normalizeCustomTheme(t))
          .filter((t): t is ThemeDef => t !== null)
      : [];

    // themeId is the new selector; migrate from the legacy appearanceMode when
    // older settings predate it. The base mode (appearanceMode) is then derived
    // from whichever theme actually resolves, so e.g. "nord" reads as dark.
    const legacyMode: Theme =
      parsed.appearanceMode === "light" || parsed.appearanceMode === "dark"
        ? parsed.appearanceMode
        : fallback.appearanceMode;
    const themeId = canonicalThemeId(
      typeof parsed.themeId === "string" && parsed.themeId.trim()
        ? parsed.themeId.trim()
        : legacyMode,
    );
    const appearanceMode: Theme = resolveTheme(themeId, customThemes).dark
      ? "dark"
      : "light";

    return {
      themeId,
      customThemes,
      appearanceMode,
      editorFontSize:
        typeof parsed.editorFontSize === "number"
          ? Math.min(22, Math.max(12, parsed.editorFontSize))
          : fallback.editorFontSize,
      editorLineHeight:
        typeof parsed.editorLineHeight === "number"
          ? Math.min(2.2, Math.max(1.3, parsed.editorLineHeight))
          : fallback.editorLineHeight,
      editorLineNumbers:
        typeof parsed.editorLineNumbers === "boolean"
          ? parsed.editorLineNumbers
          : fallback.editorLineNumbers,
      editorFontFamily:
        typeof parsed.editorFontFamily === "string"
          ? parsed.editorFontFamily
          : fallback.editorFontFamily,
      editorFontWeight:
        typeof parsed.editorFontWeight === "number"
          ? clampFontWeight(parsed.editorFontWeight)
          : fallback.editorFontWeight,
      editorHeadingScale:
        typeof parsed.editorHeadingScale === "number"
          ? Math.min(HEADING_SCALE_MAX, Math.max(HEADING_SCALE_MIN, parsed.editorHeadingScale))
          : fallback.editorHeadingScale,
      editorMaxTabs:
        typeof parsed.editorMaxTabs === "number"
          ? Math.min(
              EDITOR_MAX_TABS_MAX,
              Math.max(EDITOR_MAX_TABS_MIN, Math.round(parsed.editorMaxTabs)),
            )
          : fallback.editorMaxTabs,
      aiAssistantFontSize:
        typeof parsed.aiAssistantFontSize === "number"
          ? Math.min(
              AI_ASSISTANT_FONT_MAX,
              Math.max(AI_ASSISTANT_FONT_MIN, parsed.aiAssistantFontSize),
            )
          : fallback.aiAssistantFontSize,
      aiSessionHistoryLimit:
        typeof parsed.aiSessionHistoryLimit === "number" &&
        Number.isFinite(parsed.aiSessionHistoryLimit)
          ? Math.min(
              AI_SESSION_HISTORY_LIMIT_MAX,
              Math.max(AI_SESSION_HISTORY_LIMIT_MIN, Math.round(parsed.aiSessionHistoryLimit)),
            )
          : fallback.aiSessionHistoryLimit,
      vaultTtlMinutes:
        typeof parsed.vaultTtlMinutes === "number" &&
        VAULT_TTL_OPTIONS.includes(parsed.vaultTtlMinutes)
          ? parsed.vaultTtlMinutes
          : fallback.vaultTtlMinutes,
      compactSidebar:
        typeof parsed.compactSidebar === "boolean"
          ? parsed.compactSidebar
          : fallback.compactSidebar,
      compactEditor:
        typeof parsed.compactEditor === "boolean"
          ? parsed.compactEditor
          : fallback.compactEditor,
      uiZoom:
        typeof parsed.uiZoom === "number"
          ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, parsed.uiZoom))
          : fallback.uiZoom,
      sidebarFilesFontSize: sidebarFont(parsed.sidebarFilesFontSize, fallback.sidebarFilesFontSize),
      sidebarNotesFontSize: sidebarFont(parsed.sidebarNotesFontSize, fallback.sidebarNotesFontSize),
      sidebarOutlineFontSize: sidebarFont(parsed.sidebarOutlineFontSize, fallback.sidebarOutlineFontSize),
      sidebarFontWeight:
        typeof parsed.sidebarFontWeight === "number"
          ? clampFontWeight(parsed.sidebarFontWeight)
          : fallback.sidebarFontWeight,
      editorKeybindings: sanitizeKeybindings(parsed.editorKeybindings),
    };
  } catch {
    return fallback;
  }
}

const initialSettings = readSettings();

/** Resolve the selected theme and write its palette + base-mode class onto the
 *  document. Returns the resolved base mode so callers can mirror it into state. */
function applyTheme(themeId: string, customThemes: ThemeDef[]): Theme {
  const def = resolveTheme(themeId, customThemes);
  applyThemeColors(def);
  return def.dark ? "dark" : "light";
}

function applyEditorSettings(
  settings: Pick<
    AppSettings,
    | "editorFontSize"
    | "editorLineHeight"
    | "compactEditor"
    | "editorFontFamily"
    | "editorFontWeight"
    | "editorHeadingScale"
  >,
) {
  document.documentElement.style.setProperty(
    "--editor-font-size",
    `${settings.editorFontSize}px`,
  );
  document.documentElement.style.setProperty(
    "--editor-line-height",
    String(settings.editorLineHeight),
  );
  document.documentElement.style.setProperty(
    "--editor-font-family",
    editorFontStack(settings.editorFontFamily),
  );
  document.documentElement.style.setProperty(
    "--editor-font-weight",
    String(settings.editorFontWeight),
  );
  document.documentElement.style.setProperty(
    "--editor-strong-font-weight",
    String(editorStrongFontWeight(settings.editorFontWeight)),
  );
  document.documentElement.style.setProperty(
    "--editor-heading-scale",
    String(settings.editorHeadingScale),
  );
  document.documentElement.classList.toggle("editor-compact", settings.compactEditor);
}

function applyAiAssistantSettings(settings: Pick<AppSettings, "aiAssistantFontSize">) {
  document.documentElement.style.setProperty(
    "--ai-assistant-font-size",
    `${settings.aiAssistantFontSize}px`,
  );
}

function applySidebarSettings(
  settings: Pick<
    AppSettings,
    | "sidebarFilesFontSize"
    | "sidebarNotesFontSize"
    | "sidebarOutlineFontSize"
    | "sidebarFontWeight"
  >,
) {
  const root = document.documentElement.style;
  root.setProperty("--sidebar-files-font-size", `${settings.sidebarFilesFontSize}px`);
  root.setProperty("--sidebar-notes-font-size", `${settings.sidebarNotesFontSize}px`);
  root.setProperty("--sidebar-outline-font-size", `${settings.sidebarOutlineFontSize}px`);
  root.setProperty("--sidebar-font-weight", String(settings.sidebarFontWeight));
  root.setProperty(
    "--sidebar-font-weight-strong",
    String(sidebarStrongFontWeight(settings.sidebarFontWeight)),
  );
}

let isUtilityWindow = false;
try {
  isUtilityWindow = [SETTINGS_WINDOW, "clipboard"].includes(getCurrentWindow().label);
} catch {
  // Not in a Tauri context (e.g. plain browser) — treat it as a main window.
}

function applyZoom(zoom: number) {
  // WKWebView's native page zoom re-rasterises text at the new scale (crisp),
  // unlike the CSS `zoom` property which WebKit composites by stretching a
  // bitmap of the page (blurry). Each window zooms its own webview.
  void getCurrentWebviewWindow().setZoom(zoom).catch(() => {});
}

function saveSettings(settings: AppSettings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  localStorage.setItem(THEME_KEY, settings.appearanceMode);
}

/** Persist + apply to the DOM + broadcast to the other window. */
function commitSettings(settings: AppSettings) {
  saveSettings(settings);
  applyTheme(settings.themeId, settings.customThemes);
  applyEditorSettings(settings);
  applyAiAssistantSettings(settings);
  applySidebarSettings(settings);
  applyZoom(settings.uiZoom);
  emit(SETTINGS_EVENT, settings).catch(() => {});
}

/** Pull the persisted-settings subset out of the live store state. */
function snapshotSettings(get: () => AppState): AppSettings {
  const s = get();
  return {
    themeId: s.themeId,
    customThemes: s.customThemes,
    appearanceMode: s.appearanceMode,
    editorFontSize: s.editorFontSize,
    editorLineHeight: s.editorLineHeight,
    editorLineNumbers: s.editorLineNumbers,
    editorFontFamily: s.editorFontFamily,
    editorFontWeight: s.editorFontWeight,
    editorHeadingScale: s.editorHeadingScale,
    editorMaxTabs: s.editorMaxTabs,
    aiAssistantFontSize: s.aiAssistantFontSize,
    aiSessionHistoryLimit: s.aiSessionHistoryLimit,
    vaultTtlMinutes: s.vaultTtlMinutes,
    compactSidebar: s.compactSidebar,
    compactEditor: s.compactEditor,
    uiZoom: s.uiZoom,
    sidebarFilesFontSize: s.sidebarFilesFontSize,
    sidebarNotesFontSize: s.sidebarNotesFontSize,
    sidebarOutlineFontSize: s.sidebarOutlineFontSize,
    sidebarFontWeight: s.sidebarFontWeight,
    editorKeybindings: s.editorKeybindings,
  };
}

const initialTheme = applyTheme(initialSettings.themeId, initialSettings.customThemes);
applyEditorSettings(initialSettings);
applyAiAssistantSettings(initialSettings);
applySidebarSettings(initialSettings);
applyZoom(initialSettings.uiZoom);

/** Monotonic ticket for runGlobalSearch so stale responses are dropped. */
let searchSeq = 0;
/** Rendering more than this in the sidebar makes common queries like "a" lock
 *  the WebView before the Stop button can be clicked. The backend still keeps
 *  searching; we just stop retaining extra rows for the list. */
const SEARCH_RENDER_HIT_LIMIT = 2_000;

/**
 * Prompt before closing a tab with unsaved changes. `proceed(true)` saves the
 * edits first, `proceed(false)` discards them; cancelling the dialog leaves the
 * tab open. The close itself is performed by re-invoking the close action once
 * the dirty state has been resolved (so it sees a clean tab and skips re-asking).
 */
function confirmUnsavedClose(
  get: () => AppState,
  proceed: (save: boolean) => void | Promise<void>,
) {
  get().openConfirm({
    title: tr("未保存的更改"),
    message: tr("此标签页有未保存的更改，关闭后将丢失。是否先保存？"),
    confirmLabel: tr("保存"),
    tone: "primary",
    onConfirm: () => proceed(true),
    altLabel: tr("不保存"),
    onAlt: () => proceed(false),
  });
}

/** Snapshot a file's on-disk stat as the change-detection baseline for the
 *  active file. Fire-and-forget after a load/save; ignores its result if the
 *  user switched files while the stat was in flight. */
async function captureDiskStat(path: string): Promise<void> {
  const st = await fileStat(path);
  if (useAppStore.getState().activeFilePath === path)
    useAppStore.setState({ diskStat: st });
}

/**
 * Create another editor window and return its label. Every main or main-N
 * window renders the full app (main.tsx branches on the label), so a fresh
 * "main-N" label is all it needs. Reuse the lowest free N so the window-state
 * plugin restores the position a closed window of that slot was last left at.
 * The URL carries what App.tsx should do on start: `ws` (workspace to open),
 * `group` (project tab group to join) and `show` (bring the tab forward once
 * registered). Without `ws` the window starts as an empty project (App.tsx
 * only restores the last workspace in the original "main"). Tabs start hidden:
 * Rust shows them on the group's frame when activated.
 */
async function createEditorWindow(query: Record<string, string>, visible: boolean): Promise<string> {
  const taken = new Set((await getAllWebviewWindows()).map((w) => w.label));
  let n = 2;
  while (taken.has(`main-${n}`)) n++;
  const label = `main-${n}`;
  const search = new URLSearchParams(query).toString();
  new WebviewWindow(label, {
    url: search ? `index.html?${search}` : "index.html",
    title: "Idea Note",
    width: 960,
    height: 640,
    minWidth: 640,
    minHeight: 420,
    visible,
    // Same chrome as the config's main window: macOS hides the title under
    // the traffic-light overlay, Windows drops decorations entirely and the
    // TitleBar component draws its own window controls.
    ...(isWindows
      ? { decorations: false }
      : { titleBarStyle: "overlay" as const, hiddenTitle: true }),
  });
  return label;
}

let workspaceRequest = 0;
let workspaceQueue: Promise<void> = Promise.resolve();
let workspaceController: AbortController | null = null;
let directoryTree: DirectoryTree | null = null;
let notesController: AbortController | null = null;

export const useAppStore = create<AppState>((set, get) => ({
  workspacePath: null,
  tree: [],
  loadingWorkspace: null,
  notesTree: [],
  notesLoading: false,
  notesError: null,
  notesLoaded: false,
  sidebarMode: readSidebarMode(),
  notesViewMode: readNotesViewMode(),
  searchQuery: "",
  searchOptions: readSearchOptions(),
  searchHits: [],
  searchTotalHits: 0,
  searchDisplayLimited: false,
  searchTruncated: false,
  searchLoading: false,
  searchRegexError: null,
  searchFocusKey: 0,
  expanded: {},
  recentWorkspaces: readRecents(),
  activeFilePath: null,
  openTabs: [],
  draftContents: {},
  draftSeq: 0,
  selectedPath: null,
  selectedPaths: [],
  folderViewPath: null,
  content: "",
  savedContentHash: null,
  docKey: 0,
  isDirty: false,
  diskStat: null,
  saving: false,
  vaultRotationBusy: false,
  vaultRotationOperation: null,
  theme: initialTheme,
  appearanceMode: initialSettings.appearanceMode,
  themeId: initialSettings.themeId,
  customThemes: initialSettings.customThemes,
  editorFontSize: initialSettings.editorFontSize,
  editorLineHeight: initialSettings.editorLineHeight,
  editorLineNumbers: initialSettings.editorLineNumbers,
  editorFontFamily: initialSettings.editorFontFamily,
  editorFontWeight: initialSettings.editorFontWeight,
  editorHeadingScale: initialSettings.editorHeadingScale,
  editorMaxTabs: initialSettings.editorMaxTabs,
  aiAssistantFontSize: initialSettings.aiAssistantFontSize,
  aiSessionHistoryLimit: initialSettings.aiSessionHistoryLimit,
  vaultTtlMinutes: initialSettings.vaultTtlMinutes,
  compactSidebar: initialSettings.compactSidebar,
  compactEditor: initialSettings.compactEditor,
  uiZoom: initialSettings.uiZoom,
  sidebarFilesFontSize: initialSettings.sidebarFilesFontSize,
  sidebarNotesFontSize: initialSettings.sidebarNotesFontSize,
  sidebarOutlineFontSize: initialSettings.sidebarOutlineFontSize,
  sidebarFontWeight: initialSettings.sidebarFontWeight,
  editorKeybindings: initialSettings.editorKeybindings,
  // Image/attachment dirs are per-workspace (persisted in sync-config.json);
  // these mirror the active workspace and are hydrated on open/restore below.
  ...DEFAULT_ATTACHMENT_CONFIG,
  sidebarOpen: true,
  mdViewMode: "live",
  presentationActive: false,
  presentationMode: "fullscreen",
  presentationPage: 0,
  presentationPageCount: 1,
  presentationScale: PRESENTATION_SCALE_DEFAULT,
  bottomPanelOpen: false,
  bottomPanelHeight: 260,
  rightPanelOpen: false,
  runPanelOpen: false,
  codeRunConfig: defaultCodeRunConfig(),
  pendingTerminalInput: null,
  rightPanelWidth: 300,
  runPanelWidth: 320,
  aiModels: [],
  activeFormats: emptyFormats,
  prompt: null,
  gitCredentialPrompt: null,
  confirm: null,
  history: null,
  gitInfo: null,
  syncState: "idle",
  lastSyncMessage: null,
  lastSyncAt: null,
  syncConfig: DEFAULT_SYNC_CONFIG,
  manualSyncOpen: false,
  branchManagerOpen: false,
  branchTaskBusy: false,
  toast: null,

  openWorkspace: async () => {
    const path = await pickWorkspace();
    if (!path) return;
    if (await revealOpenProject(path)) return;
    await get().openWorkspaceAt(path);
  },

  openWorkspaceAt: async (path) => {
    const request = ++workspaceRequest;
    workspaceController?.abort();
    const controller = new AbortController();
    workspaceController = controller;
    set({ loadingWorkspace: path });
    // Serialize save/vault transitions, while letting a newer selection supersede
    // a queued or reading request. Only the newest request may commit UI state.
    const task = workspaceQueue.catch(() => {}).then(async () => {
      if (request !== workspaceRequest) return;
      try {
        await get().flushActiveTab();
        if (request !== workspaceRequest) return;
        const nextTree = new DirectoryTree(path, listDirectory);
        let tree: FileNode[];
        try {
          await abortable(controller.signal, () => nextTree.load(path));
          tree = nextTree.snapshot();
        } catch {
          if (request !== workspaceRequest) return;
          window.alert(tr("无法打开「{{0}}」（文件夹可能已被移动或删除）。", { 0: path }));
          set({ recentWorkspaces: dropRecent(path) });
          return;
        }
        if (request !== workspaceRequest) return;
        const previousWorkspace = get().workspacePath;
        if (previousWorkspace && previousWorkspace !== path)
          await useVaultStore.getState().lock();
        await ensureSyncConfigsLoaded();
        if (request !== workspaceRequest) return;
        // This window leaves its previous vault session behind explicitly, while
        // sessions owned by other project windows remain available in Rust.
        await useVaultStore.getState().refresh(path);
        if (request !== workspaceRequest) {
          await useVaultStore.getState().refresh(get().workspacePath ?? "");
          return;
        }
        localStorage.setItem(WORKSPACE_KEY, path);
        notesController?.abort();
        notesController = null;
        get().stopGlobalSearch();
        directoryTree?.dispose();
        directoryTree = nextTree;
        set((s) => ({
          workspacePath: path,
          tree,
          notesTree: [],
          notesLoaded: false,
          notesLoading: false,
          notesError: null,
          expanded: readExpandedFolders(path),
          recentWorkspaces: pushRecent(path),
          activeFilePath: null,
          openTabs: [],
          draftContents: {},
          selectedPath: null,
          selectedPaths: [],
          folderViewPath: null,
          content: "",
          savedContentHash: null,
          isDirty: false,
          docKey: s.docKey + 1,
          activeFormats: emptyFormats,
          searchQuery: "",
          searchHits: [],
          searchTotalHits: 0,
          searchDisplayLimited: false,
          searchTruncated: false,
          searchLoading: false,
          searchRegexError: null,
          gitInfo: null,
          syncState: "idle",
          lastSyncMessage: null,
          lastSyncAt: null,
          syncConfig: readSyncConfig(path),
          ...readAttachmentConfig(path),
        }));
        void get().refreshGitInfo();
        if (get().sidebarMode === "notes") void get().loadNotes();
      } finally {
        if (request === workspaceRequest) set({ loadingWorkspace: null });
      }
    });
    workspaceQueue = task;
    await task;
  },

  closeWorkspace: async () => {
    ++workspaceRequest;
    workspaceController?.abort();
    workspaceController = null;
    set({ loadingWorkspace: null });
    if (!get().workspacePath) return;

    // Closing drops every open tab; confirm before discarding unsaved changes
    // (only the active tab can be dirty), then re-run once it's resolved.
    if (get().isDirty) {
      confirmUnsavedClose(get, async (saveFirst) => {
        if (saveFirst) {
          await get().save();
          if (get().isDirty) return; // save cancelled
        } else {
          set({ isDirty: false });
        }
        await get().closeWorkspace();
      });
      return;
    }

    localStorage.removeItem(WORKSPACE_KEY);
    notesController?.abort();
    notesController = null;
    directoryTree?.dispose();
    directoryTree = null;
    get().stopGlobalSearch();
    void useVaultStore.getState().lock();
    set((s) => ({
      workspacePath: null,
      tree: [],
      notesTree: [],
      notesLoading: false,
      notesError: null,
      notesLoaded: false,
      expanded: {},
      activeFilePath: null,
      openTabs: [],
      draftContents: {},
      selectedPath: null,
      folderViewPath: null,
      content: "",
      savedContentHash: null,
      isDirty: false,
      docKey: s.docKey + 1,
      activeFormats: emptyFormats,
      searchQuery: "",
      searchHits: [],
      searchTotalHits: 0,
      searchDisplayLimited: false,
      searchTruncated: false,
      searchLoading: false,
      searchRegexError: null,
      gitInfo: null,
      syncState: "idle",
      lastSyncMessage: null,
      lastSyncAt: null,
    }));
  },

  closeProjectTab: async () => {
    // Same unsaved-changes flow as closeWorkspace, so the window only goes
    // once the project is really closed (a cancelled prompt keeps both).
    if (get().isDirty) {
      confirmUnsavedClose(get, async (saveFirst) => {
        if (saveFirst) {
          await get().save();
          if (get().isDirty) return; // save cancelled
        } else {
          set({ isDirty: false });
        }
        await get().closeProjectTab();
      });
      return;
    }
    await get().closeWorkspace();
    if (get().workspacePath || projectTabCount() < 2) return;
    await getCurrentWindow().close();
  },

  closeAllWorkspaces: async () => {
    // Leave only the current window: close every other open window (other mains
    // and the settings window), then drop this window's own workspace. Closing
    // the current workspace last keeps its unsaved-changes prompt intact.
    const current = getCurrentWindow().label;
    const windows = await getAllWebviewWindows();
    await Promise.all(
      windows
        .filter((w) => w.label !== current)
        .map((w) => w.close().catch(() => {})),
    );
    await get().closeWorkspace();
  },

  requestOpenWorkspace: async () => {
    // Pick the folder first; the current-vs-new-window question only makes
    // sense once we know something was actually chosen.
    const path = await pickWorkspace();
    if (path) get().requestOpenWorkspaceAt(path);
  },

  requestOpenWorkspaceAt: (path) => {
    // Already open in some tab or window: go there instead of asking.
    void revealOpenProject(path).then((open) => {
      if (!open) get().askOpenWorkspaceAt(path);
    });
  },

  askOpenWorkspaceAt: (path) => {
    set({
      confirm: {
        title: tr("打开项目"),
        message: tr("在哪个标签打开「{{0}}」？", { 0: basename(path) }),
        confirmLabel: tr("当前标签"),
        tone: "primary",
        onConfirm: () => get().openWorkspaceAt(path),
        altLabel: tr("新标签"),
        onAlt: () => get().openNewTab(path),
      },
    });
  },

  restoreWorkspace: async () => {
    if (get().workspacePath || get().loadingWorkspace) return;
    const saved = localStorage.getItem(WORKSPACE_KEY);
    if (!saved) return;
    try {
      await get().openWorkspaceAt(saved);
      if (!get().workspacePath && !get().loadingWorkspace && localStorage.getItem(WORKSPACE_KEY) === saved)
        localStorage.removeItem(WORKSPACE_KEY);
    } catch {
      // Folder was moved or deleted since last run — forget it.
      localStorage.removeItem(WORKSPACE_KEY);
    }
  },

  setSidebarMode: (sidebarMode) => {
    localStorage.setItem(SIDEBAR_MODE_KEY, sidebarMode);
    set({ sidebarMode });
    if (sidebarMode === "notes") void get().loadNotes();
    else if (notesController) {
      notesController.abort();
      notesController = null;
      set({ notesLoading: false });
    }
  },

  setSearchQuery: (searchQuery) => set({ searchQuery }),

  toggleSearchOption: (key) => {
    const searchOptions = { ...get().searchOptions, [key]: !get().searchOptions[key] };
    localStorage.setItem(SEARCH_OPTIONS_KEY, JSON.stringify(searchOptions));
    set({ searchOptions });
    void get().runGlobalSearch(get().searchQuery);
  },

  runGlobalSearch: async (query) => {
    const { workspacePath, searchOptions } = get();
    const seq = ++searchSeq;
    // Regex patterns keep their spacing; trimming only gates emptiness.
    if (!workspacePath || !query.trim()) {
      void stopGlobalSearchBackend().catch(() => {});
      set({
        searchHits: [],
        searchTotalHits: 0,
        searchDisplayLimited: false,
        searchTruncated: false,
        searchLoading: false,
        searchRegexError: null,
      });
      return;
    }
    // Clear prior results up front so hits stream in from empty; the backend
    // pushes them file-by-file via the channel below.
    set({
      searchHits: [],
      searchTotalHits: 0,
      searchDisplayLimited: false,
      searchTruncated: false,
      searchLoading: true,
      searchRegexError: null,
    });
    // Coalesce streamed hits into ~frame-sized batches: the backend can emit a
    // burst of files faster than React should re-render, so we buffer and flush
    // on a short timer instead of calling set() once per file.
    let pending: GlobalSearchHit[] = [];
    let pendingTotal = 0;
    let pendingDisplayLimited = false;
    let keptHits = 0;
    let flushTimer: number | null = null;
    const flush = () => {
      flushTimer = null;
      if (seq !== searchSeq || (pending.length === 0 && pendingTotal === 0)) return;
      const batch = pending;
      const total = pendingTotal;
      const displayLimited = pendingDisplayLimited;
      pending = [];
      pendingTotal = 0;
      pendingDisplayLimited = false;
      set((s) => ({
        searchHits: batch.length ? s.searchHits.concat(batch) : s.searchHits,
        searchTotalHits: s.searchTotalHits + total,
        searchDisplayLimited: s.searchDisplayLimited || displayLimited,
      }));
    };
    try {
      await globalSearchStream(workspacePath, query, searchOptions, (event) => {
        // Drop events from a search that's since been superseded (the channel
        // outlives the invoke, so stale hits can still arrive).
        if (seq !== searchSeq) return;
        if (event.kind === "hits") {
          pendingTotal += event.hits.length;
          const remaining = SEARCH_RENDER_HIT_LIMIT - keptHits;
          if (remaining > 0) {
            const kept = event.hits.slice(0, remaining);
            pending.push(...kept);
            keptHits += kept.length;
          }
          if (keptHits >= SEARCH_RENDER_HIT_LIMIT && pendingTotal > pending.length) {
            pendingDisplayLimited = true;
          }
          if (flushTimer === null) flushTimer = window.setTimeout(flush, 40);
        } else if (event.kind === "regexError") {
          set({ searchRegexError: event.message });
        } else {
          // Done: drain whatever's buffered together with the terminal flags in
          // a single set so the final frame doesn't render twice.
          if (flushTimer !== null) {
            window.clearTimeout(flushTimer);
            flushTimer = null;
          }
          const batch = pending;
          const total = pendingTotal;
          const displayLimited = pendingDisplayLimited;
          pending = [];
          pendingTotal = 0;
          pendingDisplayLimited = false;
          set((s) => ({
            searchHits: batch.length ? s.searchHits.concat(batch) : s.searchHits,
            searchTotalHits: s.searchTotalHits + total,
            searchDisplayLimited: s.searchDisplayLimited || displayLimited,
            searchTruncated: event.truncated,
            searchLoading: false,
          }));
        }
      });
    } catch {
      if (seq !== searchSeq) return;
      set({
        searchHits: [],
        searchTotalHits: 0,
        searchDisplayLimited: false,
        searchTruncated: false,
        searchLoading: false,
        searchRegexError: null,
      });
    }
  },

  stopGlobalSearch: () => {
    searchSeq += 1;
    void stopGlobalSearchBackend().catch(() => {});
    set({ searchLoading: false, searchTruncated: true });
  },

  openGlobalSearch: () => {
    get().setSidebarMode("search");
    set((s) => ({ sidebarOpen: true, searchFocusKey: s.searchFocusKey + 1 }));
  },

  setNotesViewMode: (notesViewMode) => {
    localStorage.setItem(NOTES_VIEW_KEY, notesViewMode);
    set({ notesViewMode });
  },

  setExpanded: (path, open) => {
    const { workspacePath, expanded } = get();
    const next = { ...expanded };
    if (open) next[path] = true;
    else delete next[path];
    if (workspacePath) saveExpandedFolders(workspacePath, [path], open);
    set({ expanded: next });
  },

  collapseAllFolders: () => {
    const { workspacePath } = get();
    if (workspacePath) saveExpandedFolders(workspacePath, "all", false);
    set({ expanded: {} });
  },

  expandAllFolders: async () => {
    const { workspacePath, sidebarMode } = get();
    if (!workspacePath) return;
    const open = (paths: string[], extra?: Partial<AppState>) => {
      if (get().workspacePath !== workspacePath) return;
      saveExpandedFolders(workspacePath, paths, true);
      const expanded = { ...get().expanded };
      for (const path of paths) expanded[path] = true;
      set({ ...extra, expanded });
    };
    if (sidebarMode === "notes") {
      const paths: string[] = [];
      const walk = (nodes: FileNode[]) => {
        for (const node of nodes) {
          if (!node.is_dir) continue;
          paths.push(node.path);
          walk(node.children ?? []);
        }
      };
      walk(get().notesTree);
      open(paths);
      return;
    }
    // Files mode reads folders lazily: open the tree level by level, loading
    // each level before showing it so no folder flashes an empty state.
    const current = directoryTree;
    if (!current) return;
    let budget = EXPAND_ALL_LIMIT;
    let level = await current.load(current.root);
    while (budget > 0) {
      const dirs = level
        .filter((node) => node.is_dir && !node.is_symlink && !EXPAND_ALL_SKIP.test(node.name))
        .slice(0, budget);
      if (!dirs.length) return;
      budget -= dirs.length;
      const children = await Promise.all(
        dirs.map((dir) => current.load(dir.path).catch(() => [] as FileNode[])),
      );
      if (directoryTree !== current) return;
      open(dirs.map((dir) => dir.path), { tree: current.snapshot() });
      level = children.flat();
    }
  },

  revealInTree: async (path) => {
    const { workspacePath, sidebarMode } = get();
    if (!workspacePath || !relativePathWithinWorkspace(workspacePath, path)) return false;
    // Walk up with dirname so the keys keep the backend's own path style.
    const parents: string[] = [];
    for (let dir = dirname(path); relativePathWithinWorkspace(workspacePath, dir); dir = dirname(dir))
      parents.unshift(dir);
    let tree: FileNode[] | undefined;
    if (sidebarMode !== "notes") {
      const current = directoryTree;
      if (!current) return false;
      try {
        await current.load(parents[parents.length - 1] ?? current.root);
      } catch {
        return false;
      }
      if (directoryTree !== current) return false;
      tree = current.snapshot();
    }
    if (get().workspacePath !== workspacePath) return false;
    saveExpandedFolders(workspacePath, parents, true);
    const expanded = { ...get().expanded };
    for (const dir of parents) expanded[dir] = true;
    set({ ...(tree && { tree }), expanded, selectedPath: path, selectedPaths: [] });
    return true;
  },

  refreshTree: async () => {
    const { workspacePath } = get();
    if (!workspacePath) return;
    const nextTree = new DirectoryTree(workspacePath, listDirectory);
    directoryTree?.dispose();
    directoryTree = nextTree;
    notesController?.abort();
    notesController = null;
    clearNoteExcerpts();
    set({ notesLoaded: false, notesLoading: false, notesError: null });
    if (get().sidebarMode === "notes") void get().loadNotes();
    try { await nextTree.load(workspacePath); }
    catch (error) {
      if (directoryTree !== nextTree) return;
      throw error;
    }
    if (directoryTree !== nextTree || get().workspacePath !== workspacePath) return;
    set({ tree: nextTree.snapshot() });
    const folder = get().folderViewPath;
    if (folder) {
      try { await get().loadDirectory(folder); }
      catch {
        if (directoryTree === nextTree && get().folderViewPath === folder)
          set({ folderViewPath: null, selectedPath: null });
      }
    }
  },

  loadDirectory: async (path) => {
    const current = directoryTree;
    if (!current) return [];
    const children = await current.load(path);
    if (directoryTree === current && get().workspacePath === current.root)
      set({ tree: current.snapshot() });
    return children;
  },

  loadNotes: async () => {
    const { workspacePath, notesLoaded, notesLoading } = get();
    if (!workspacePath || notesLoaded || notesLoading) return;
    const controller = new AbortController();
    notesController = controller;
    set({ notesLoading: true, notesError: null });
    try {
      const notesTree = await listNotesIndex(workspacePath, controller.signal);
      if (notesController === controller && get().workspacePath === workspacePath)
        set({ notesTree, notesLoaded: true });
    } catch (error) {
      if (!controller.signal.aborted && notesController === controller)
        set({ notesError: tr("无法加载笔记：{{0}}", { 0: String(error) }) });
    } finally {
      if (notesController === controller) {
        notesController = null;
        set({ notesLoading: false });
      }
    }
  },

  openFile: async (path) => {
    const request = workspaceRequest;
    await get().flushActiveTab();
    if (request !== workspaceRequest) return;
    // Opening collapses any multi-selection back to this single item.
    set({ selectedPaths: [] });
    // Drafts have no disk file: restore their stashed text instead of reading.
    if (isDraftPath(path)) {
      const content = get().draftContents[path] ?? "";
      set((s) => ({
        activeFilePath: path,
        openTabs: addTab(s.openTabs, path, get().editorMaxTabs, s.activeFilePath),
        selectedPath: null,
        folderViewPath: null,
        content,
        savedContentHash: hashContent(content),
        isDirty: false,
        diskStat: null,
        docKey: s.docKey + 1,
        activeFormats: emptyFormats,
      }));
      return;
    }
    // Binary images have no text buffer. SVG uses the normal read/save lifecycle.
    if (isBinaryImageFile(path)) {
      set((s) => ({
        activeFilePath: path,
        openTabs: addTab(s.openTabs, path, get().editorMaxTabs, s.activeFilePath),
        selectedPath: path,
        folderViewPath: null,
        content: "",
        savedContentHash: null,
        isDirty: false,
        diskStat: null,
        docKey: s.docKey + 1,
        activeFormats: emptyFormats,
      }));
      return;
    }
    let content: string;
    try {
      content = await readFile(path);
    } catch {
      if (request !== workspaceRequest) return;
      // Other non-text files (PDFs, binaries, …) can't be read as UTF-8.
      get().showToast(
        tr("无法以文本方式打开「{{0}}」（可能是二进制文件）。", { 0: basename(path) }),
        "error",
      );
      return;
    }
    if (request !== workspaceRequest) return;
    set((s) => ({
      activeFilePath: path,
      openTabs: addTab(s.openTabs, path, get().editorMaxTabs, s.activeFilePath),
      selectedPath: path,
      folderViewPath: null,
      content,
      savedContentHash: hashContent(content),
      isDirty: false,
      // Cleared now, then filled by the stat probe — so a focus check in the
      // brief gap sees no baseline and stays quiet rather than false-firing.
      diskStat: null,
      docKey: s.docKey + 1,
      activeFormats: emptyFormats,
    }));
    void captureDiskStat(path);
  },

  openFolder: async (node) => {
    const current = directoryTree;
    let children: FileNode[];
    try { children = await get().loadDirectory(node.path); }
    catch (error) {
      if (directoryTree === current) get().showToast(tr("无法打开文件夹：{{0}}", { 0: String(error) }), "error");
      return;
    }
    if (directoryTree !== current) return;
    set({ selectedPaths: [] });
    // Open the folder's README.md if it has one, keeping the folder selected.
    const readme = children.find(
      (c) => !c.is_dir && c.name.toLowerCase() === "readme.md",
    );
    if (readme) {
      await get().openFile(readme.path);
      if (directoryTree !== current) return;
      set({ selectedPath: node.path, folderViewPath: null });
      return;
    }
    // Otherwise show the folder's contents in the right pane.
    await get().flushActiveTab();
    if (directoryTree !== current) return;
    set((s) => ({
      selectedPath: node.path,
      folderViewPath: node.path,
      activeFilePath: null,
      content: "",
      savedContentHash: null,
      isDirty: false,
      docKey: s.docKey + 1,
      activeFormats: emptyFormats,
    }));
  },

  closeFile: async () => {
    const { activeFilePath } = get();
    if (activeFilePath) {
      await get().closeTab(activeFilePath);
      return;
    }
    // No active file (e.g. a folder listing is showing): just clear the pane.
    await get().flushActiveTab();
    set((s) => ({
      activeFilePath: null,
      selectedPath: null,
      folderViewPath: null,
      content: "",
      savedContentHash: null,
      isDirty: false,
      docKey: s.docKey + 1,
      activeFormats: emptyFormats,
    }));
  },

  closeTab: async (path) => {
    const { openTabs, activeFilePath, isDirty } = get();
    if (!openTabs.includes(path)) return;

    // The closed tab carries unsaved changes (only the active tab can be dirty):
    // confirm before discarding them. Saving a draft may rename its tab, so the
    // re-invocation closes whatever the active tab has become.
    if (isDirty && path === activeFilePath) {
      confirmUnsavedClose(get, async (saveFirst) => {
        if (saveFirst) {
          await get().save();
          if (get().isDirty) return; // save cancelled (e.g. draft "save as")
          await get().closeTab(get().activeFilePath!);
        } else {
          set({ isDirty: false });
          await get().closeTab(path);
        }
      });
      return;
    }

    const idx = openTabs.indexOf(path);
    const remaining = openTabs.filter((p) => p !== path);

    // Run output is scoped to the note it came from; the tab is gone, so are
    // its results (they were never persisted anyway). Parameter values live the
    // same life: the note keeps the defaults, the session kept the rest.
    useRunStore.getState().clearFile(path);
    useInputStore.getState().clearFile(path);

    // Closing a draft discards its in-memory buffer (no disk file to keep).
    if (isDraftPath(path)) {
      set((s) => {
        const { [path]: _drop, ...rest } = s.draftContents;
        return { draftContents: rest };
      });
    }

    // Closing a background tab: it's clean by construction, so just drop it.
    if (path !== activeFilePath) {
      set({ openTabs: remaining });
      return;
    }

    // Closing the active tab (already clean here — any unsaved changes were
    // resolved by the confirm guard above): move to a neighbor.
    if (remaining.length === 0) {
      set((s) => ({
        openTabs: [],
        activeFilePath: null,
        selectedPath: null,
        folderViewPath: null,
        content: "",
        savedContentHash: null,
        isDirty: false,
        docKey: s.docKey + 1,
        activeFormats: emptyFormats,
      }));
      return;
    }
    const neighbor = remaining[Math.min(idx, remaining.length - 1)];
    // Clear the active pointer before activating the neighbor so the upcoming
    // flush (in openFile) doesn't re-stash the just-closed draft.
    set({
      openTabs: remaining,
      activeFilePath: null,
      content: "",
      savedContentHash: null,
      isDirty: false,
    });
    await get().openFile(neighbor);
  },

  closeOtherTabs: async (path) => {
    const { openTabs, activeFilePath, isDirty } = get();
    if (!openTabs.includes(path)) return;
    const closed = openTabs.filter((p) => p !== path);
    if (closed.length === 0) return;

    // The active tab is dirty and about to be closed (it isn't the kept tab):
    // confirm before discarding its unsaved changes.
    if (isDirty && activeFilePath !== path) {
      confirmUnsavedClose(get, async (saveFirst) => {
        if (saveFirst) {
          await get().save();
          if (get().isDirty) return;
        } else {
          set({ isDirty: false });
        }
        await get().closeOtherTabs(path);
      });
      return;
    }

    // Drop the in-memory buffers of any closed drafts.
    set((s) => {
      const drafts = { ...s.draftContents };
      for (const p of closed) if (isDraftPath(p)) delete drafts[p];
      return { draftContents: drafts };
    });

    if (path === activeFilePath) {
      set({ openTabs: [path] });
      return;
    }
    // Kept tab wasn't active: clear the pointer (so openFile doesn't re-stash a
    // just-closed draft) before activating it.
    set({
      openTabs: [path],
      activeFilePath: null,
      content: "",
      savedContentHash: null,
      isDirty: false,
    });
    await get().openFile(path);
  },

  closeAllTabs: async () => {
    const { openTabs, isDirty } = get();
    if (openTabs.length === 0) return;

    // The active tab carries unsaved changes: confirm before discarding them.
    if (isDirty) {
      confirmUnsavedClose(get, async (saveFirst) => {
        if (saveFirst) {
          await get().save();
          if (get().isDirty) return;
        } else {
          set({ isDirty: false });
        }
        await get().closeAllTabs();
      });
      return;
    }

    set((s) => ({
      openTabs: [],
      activeFilePath: null,
      selectedPath: null,
      folderViewPath: null,
      content: "",
      savedContentHash: null,
      isDirty: false,
      docKey: s.docKey + 1,
      activeFormats: emptyFormats,
      draftContents: {},
    }));
  },

  reorderTabs: (from, to) => {
    set((s) => {
      const tabs = s.openTabs;
      if (
        from === to ||
        from < 0 ||
        to < 0 ||
        from >= tabs.length ||
        to >= tabs.length
      ) {
        return {};
      }
      const next = tabs.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return { openTabs: next };
    });
  },

  setContent: (markdown) => {
    const { content, savedContentHash } = get();
    if (markdown === content) return;
    set({
      content: markdown,
      isDirty: savedContentHash === null || hashContent(markdown) !== savedContentHash,
    });
  },

  setActiveFormats: (formats) => set({ activeFormats: formats }),

  checkExternalChange: async () => {
    const { activeFilePath, isDirty, diskStat, confirm } = get();
    // Don't stack on top of an open dialog (e.g. a prior conflict prompt).
    if (confirm) return;
    if (
      !activeFilePath ||
      isDraftPath(activeFilePath) ||
      isBinaryImageFile(activeFilePath) ||
      // No snapshot yet (still loading, or a previous stat failed).
      !diskStat
    )
      return;

    // Cheap stat only — no content read. Same mtime + size ⇒ treat as unchanged.
    const now = await fileStat(activeFilePath);
    if (!now) return; // removed/unreadable — leave as-is; saving will surface it
    if (now.mtime === diskStat.mtime && now.size === diskStat.size) return;

    const path = activeFilePath;
    if (!isDirty) {
      // Clean buffer: adopt the external version silently. This is the only
      // place we read the file, and only because a change was detected.
      try {
        const disk = await readFile(path);
        if (get().activeFilePath !== path) return; // switched files mid-read
        set((s) => ({
          content: disk,
          savedContentHash: hashContent(disk),
          docKey: s.docKey + 1,
          diskStat: now,
        }));
      } catch {
        // Vanished between stat and read — leave the buffer alone.
      }
      return;
    }

    // Unsaved edits + external change → ask. Never discard the buffer without
    // consent; only read the file if the user actually chooses to reload.
    set({
      confirm: {
        title: tr("文件已被外部修改"),
        message: tr("「{{0}}」在应用外被修改，而你有未保存的改动。重新加载会丢失这些改动。", { 0: basename(path) }),
        tone: "primary",
        confirmLabel: tr("保留我的修改"),
        // Keep the buffer; adopt the new on-disk stat so the same external
        // change won't prompt again. A later save overwrites the disk version.
        // The external content was deliberately not read, so its hash is
        // unknown. Keep the editor dirty until the user explicitly saves.
        onConfirm: () => set({ diskStat: now, savedContentHash: null }),
        altLabel: tr("重新加载"),
        onAlt: async () => {
          const disk = await readFile(path);
          if (get().activeFilePath !== path) return;
          set((s) => ({
            content: disk,
            savedContentHash: hashContent(disk),
            isDirty: false,
            docKey: s.docKey + 1,
            diskStat: now,
          }));
        },
      },
    });
  },

  save: async () => {
    // Encrypt any edits still sitting in an unlocked block's nested editor
    // before reading `content`: the main buffer holds ciphertext, so an
    // un-flushed block would be saved with its previous contents.
    const flushed = await flushSecretEdits(get().activeFilePath ?? "", undefined, {
      prompt: true,
    });
    if (flushed.blocked > 0)
      get().showToast(
        tr("有 {{0}} 个加密块未能保存：需要先解锁", { 0: flushed.blocked }),
        "error",
      );
    const { activeFilePath, content, isDirty } = get();
    // First save of an untitled draft: let the user pick a directory + filename
    // via the native "save as" dialog, then swap the sentinel tab for the path.
    if (isDraftPath(activeFilePath)) {
      const draftPath = activeFilePath;
      const ws = get().workspacePath;
      const chosen = await pickSavePath(ws ? tr("{{0}}/未命名.md", { 0: ws }) : tr("未命名.md"));
      if (!chosen) return; // cancelled
      const savedContent = get().content;
      const savedContentHash = hashContent(savedContent);
      set({ saving: true });
      try {
        await writeFile(chosen, savedContent);
        notifyPathsCreated([chosen]);
        set((s) => {
          const { [draftPath]: _drop, ...rest } = s.draftContents;
          return {
            draftContents: rest,
            openTabs: s.openTabs.map((p) => (p === draftPath ? chosen : p)),
            activeFilePath: s.activeFilePath === draftPath ? chosen : s.activeFilePath,
            selectedPath: chosen,
            savedContentHash,
            isDirty: hashContent(s.content) !== savedContentHash,
          };
        });
        void captureDiskStat(chosen);
        await get().refreshTree();
      } finally {
        set({ saving: false });
      }
      return;
    }
    if (!activeFilePath || !isDirty) return;
    set({ saving: true });
    try {
      await writeFile(activeFilePath, content);
      const savedContentHash = hashContent(content);
      set((s) =>
        s.activeFilePath === activeFilePath
          ? {
              savedContentHash,
              isDirty: hashContent(s.content) !== savedContentHash,
            }
          : {},
      );
      void captureDiskStat(activeFilePath);
      // Keep the notes-mode excerpt/mtime of this file fresh in the sidebar.
      void get().refreshTree();
    } finally {
      set({ saving: false });
    }
  },

  newDraft: async () => {
    await get().flushActiveTab();
    const seq = get().draftSeq + 1;
    const path = `${DRAFT_PREFIX}${seq}`;
    set((s) => {
      const openTabs = addTab(s.openTabs, path, get().editorMaxTabs, s.activeFilePath);
      // Drop stashed text for any draft addTab evicted from the tab strip.
      const draftContents: Record<string, string> = { [path]: "" };
      for (const p of openTabs) {
        if (isDraftPath(p) && p in s.draftContents) draftContents[p] = s.draftContents[p];
      }
      return {
        draftSeq: seq,
        draftContents,
        activeFilePath: path,
        openTabs,
        selectedPath: null,
        folderViewPath: null,
        content: "",
        savedContentHash: hashContent(""),
        isDirty: false,
        docKey: s.docKey + 1,
        activeFormats: emptyFormats,
      };
    });
  },

  flushActiveTab: async () => {
    // Edits inside an unlocked block live in useVaultStore, not in the
    // document, so a note can have unsaved secret changes while `isDirty` is
    // still false. Encrypt them first — otherwise switching tabs drops them.
    const flushed = await flushSecretEdits(get().activeFilePath ?? "", undefined, {
      prompt: true,
    });
    if (flushed.blocked > 0)
      get().showToast(
        tr("有 {{0}} 个加密块未能保存：需要先解锁", { 0: flushed.blocked }),
        "error",
      );
    const { activeFilePath, content, isDirty } = get();
    if (isDraftPath(activeFilePath)) {
      // Stash the live text so it survives while the draft is backgrounded.
      set((s) => ({
        draftContents: { ...s.draftContents, [activeFilePath]: content },
        savedContentHash: hashContent(content),
        isDirty: false,
      }));
      return;
    }
    if (activeFilePath && isDirty) await get().save();
  },

  newFile: async (dir, name) => {
    const trimmed = name.trim();
    const target = dir ?? get().workspacePath;
    if (!target || !trimmed) return;
    const { refreshTree, openFile } = get();
    const created = await createFile(target, trimmed);
    await refreshTree();
    await openFile(created);
  },

  newRawFile: async (dir, name) => {
    const trimmed = name.trim();
    const target = dir ?? get().workspacePath;
    if (!target || !trimmed) return;
    const { refreshTree, openFile } = get();
    const created = await createRawFile(target, trimmed);
    await refreshTree();
    await openFile(created);
  },

  newFolder: async (dir, name) => {
    const trimmed = name.trim();
    const target = dir ?? get().workspacePath;
    if (!target || !trimmed) return;
    await createFolder(target, trimmed);
    await get().refreshTree();
  },

  rename: async (path, newName) => {
    const trimmed = newName.trim();
    const current = basename(path);
    if (!trimmed || trimmed === current) return;
    const newPath = await renamePath(path, trimmed);
    await remapShareAssociations(path, newPath).catch(error => get().showToast(String(error), "error"));
    const { activeFilePath, selectedPath, folderViewPath, refreshTree } = get();
    await refreshTree();
    // Remap any open tab whose path is (or is nested under) the renamed node.
    const remap = (p: string) =>
      p === path ? newPath : p.startsWith(path + "/") ? newPath + p.slice(path.length) : p;
    set((s) => ({ openTabs: s.openTabs.map(remap) }));
    if (activeFilePath && (activeFilePath === path || activeFilePath.startsWith(path + "/")))
      set({ activeFilePath: remap(activeFilePath) });
    if (selectedPath === path) set({ selectedPath: newPath });
    if (folderViewPath === path) set({ folderViewPath: newPath });
  },

  moveNode: async (path, destDir) => {
    await get().moveNodes([path], destDir);
  },

  moveNodes: async (paths, destDir) => {
    // Moving a folder carries its descendants, so drop any path whose ancestor
    // is also moving; skip no-ops (already in destDir, or destDir is inside a
    // moved folder's own subtree).
    const roots = paths.filter((p) => !paths.some((o) => o !== p && p.startsWith(o + "/")));
    const toMove = roots.filter(
      (p) => p !== destDir && dirname(p) !== destDir && !destDir.startsWith(p + "/"),
    );
    if (toMove.length === 0) return;

    const moved: Array<[string, string]> = [];
    const failed: string[] = [];
    for (const p of toMove) {
      try {
        moved.push([p, await movePath(p, destDir)]);
      } catch {
        failed.push(basename(p));
      }
    }
    for (const [from, to] of moved) await remapShareAssociations(from, to).catch(error => get().showToast(String(error), "error"));
    await get().refreshTree();

    // Each moved node keeps its name, so only its parent prefix changes.
    const remap = (p: string): string => {
      for (const [oldP, newP] of moved) {
        if (p === oldP) return newP;
        if (p.startsWith(oldP + "/")) return newP + p.slice(oldP.length);
      }
      return p;
    };
    const { activeFilePath, selectedPath, folderViewPath } = get();
    set((s) => ({ openTabs: s.openTabs.map(remap), selectedPaths: [] }));
    if (activeFilePath) set({ activeFilePath: remap(activeFilePath) });
    if (selectedPath) set({ selectedPath: remap(selectedPath) });
    if (folderViewPath) set({ folderViewPath: remap(folderViewPath) });

    if (failed.length) get().showToast(tr("有 {{0}} 项未能移动", { 0: failed.length }), "error");
  },

  requestMove: (path, destDir) => get().requestMoveMany([path], destDir),

  requestMoveMany: (paths, destDir) => {
    const roots = paths.filter((p) => !paths.some((o) => o !== p && p.startsWith(o + "/")));
    const movable = roots.filter(
      (p) => p !== destDir && dirname(p) !== destDir && !destDir.startsWith(p + "/"),
    );
    if (movable.length === 0) return;
    const message =
      movable.length === 1
        ? tr("将「{{0}}」移动到「{{1}}」？", { 0: basename(movable[0]), 1: basename(destDir) })
        : tr("将 {{0}} 个项目移动到「{{1}}」？", { 0: movable.length, 1: basename(destDir) });
    set({
      confirm: {
        title: tr("移动"),
        message,
        confirmLabel: tr("移动"),
        tone: "primary",
        onConfirm: () => get().moveNodes(movable, destDir),
      },
    });
  },

  setSelection: (paths, anchor) =>
    set(anchor !== undefined ? { selectedPaths: paths, selectedPath: anchor } : { selectedPaths: paths }),

  toggleSelection: (path) => {
    const { selectedPaths, selectedPath } = get();
    const base = selectedPaths.length ? selectedPaths : selectedPath ? [selectedPath] : [];
    const next = base.includes(path) ? base.filter((p) => p !== path) : [...base, path];
    set({ selectedPaths: next, selectedPath: path });
  },

  selectRange: (path, visibleOrder) => {
    const anchor = get().selectedPath ?? path;
    const a = visibleOrder.indexOf(anchor);
    const b = visibleOrder.indexOf(path);
    if (a === -1 || b === -1) {
      set({ selectedPaths: [path], selectedPath: path });
      return;
    }
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    set({ selectedPaths: visibleOrder.slice(lo, hi + 1) });
  },

  clearSelection: () => set({ selectedPaths: [] }),

  removeNow: async (path) => get().removeManyNow([path]),

  removeManyNow: async (paths) => {
    // A selected folder already deletes everything below it. De-duplicate and
    // omit selected descendants so the backend never tries to delete them a
    // second time after their parent is gone.
    const unique = [...new Set(paths)];
    const roots = unique.filter(
      (path) =>
        !unique.some(
          (other) =>
            other !== path &&
            (path.startsWith(other + "/") || path.startsWith(other + "\\")),
        ),
    );
    if (!roots.length) return;

    const deleted: string[] = [];
    const failed: string[] = [];
    for (const path of roots) {
      try {
        await deletePath(path);
        deleted.push(path);
      } catch {
        failed.push(basename(path));
      }
    }
    if (!deleted.length) {
      throw new Error(
        failed.length === 1 ? tr("无法删除「{{0}}」", { 0: failed[0] }) : tr("有 {{0}} 个项目删除失败", { 0: failed.length }),
      );
    }

    const {
      activeFilePath,
      selectedPath,
      selectedPaths,
      folderViewPath,
      openTabs,
      refreshTree,
    } = get();
    await refreshTree();
    const underDeleted = (path: string | null) =>
      !!path &&
      deleted.some(
        (root) =>
          path === root || path.startsWith(root + "/") || path.startsWith(root + "\\"),
      );

    // Drop every open tab and tree selection that lived under a deleted root.
    const remaining = openTabs.filter((path) => !underDeleted(path));
    const remainingSelection = selectedPaths.filter((path) => !underDeleted(path));
    set({ openTabs: remaining, selectedPaths: remainingSelection });

    if (underDeleted(selectedPath)) {
      set({ selectedPath: remainingSelection[remainingSelection.length - 1] ?? null });
    }
    if (underDeleted(folderViewPath)) set({ folderViewPath: null });

    if (underDeleted(activeFilePath)) {
      // Activate a neighbor tab if any survive; otherwise clear the pane.
      if (remaining.length > 0) {
        const idx = openTabs.indexOf(activeFilePath!);
        const neighbor = remaining[Math.min(Math.max(idx, 0), remaining.length - 1)];
        set({
          activeFilePath: null,
          content: "",
          savedContentHash: null,
          isDirty: false,
        });
        await get().openFile(neighbor);
      } else {
        set((s) => ({
          activeFilePath: null,
          content: "",
          savedContentHash: null,
          isDirty: false,
          docKey: s.docKey + 1,
          activeFormats: emptyFormats,
        }));
      }
    }

    if (failed.length) get().showToast(tr("有 {{0}} 个项目删除失败", { 0: failed.length }), "error");
  },

  remove: async (path) => get().removeMany([path]),

  removeMany: async (paths) => {
    const unique = [...new Set(paths)];
    const roots = unique.filter(
      (path) =>
        !unique.some(
          (other) =>
            other !== path &&
            (path.startsWith(other + "/") || path.startsWith(other + "\\")),
        ),
    );
    if (!roots.length) return;
    set({
      confirm: {
        title: tr("删除"),
        message:
          roots.length === 1
            ? tr("确定删除「{{0}}」？此操作不可撤销。", { 0: basename(roots[0]) })
            : tr("确定删除选中的 {{0}} 个项目？此操作不可撤销。", { 0: roots.length }),
        confirmLabel: tr("删除"),
        onConfirm: () => get().removeManyNow(roots),
      },
    });
  },

  openPrompt: (req) => set({ prompt: req }),

  requestGitCredential: (req) =>
    new Promise((resolve) => {
      set({
        gitCredentialPrompt: {
          ...req,
          onSubmit: (credential) => {
            set({ gitCredentialPrompt: null });
            resolve(credential);
          },
          onCancel: () => {
            set({ gitCredentialPrompt: null });
            resolve(null);
          },
        },
      });
    }),

  requestNewFile: (dir) => {
    const target = dir ?? get().workspacePath;
    if (!target) return;
    set({
      prompt: {
        title: tr("新建笔记"),
        defaultValue: tr("未命名"),
        onSubmit: (name) => get().newFile(target, name),
      },
    });
  },

  requestNewRawFile: (dir) => {
    const target = dir ?? get().workspacePath;
    if (!target) return;
    set({
      prompt: {
        title: tr("新建文件"),
        defaultValue: tr("未命名.txt"),
        onSubmit: (name) => {
          if (!/\.[^./\\]+$/.test(name.trim())) {
            throw tr("请填写文件后缀名（例如 .txt、.json）");
          }
          return get().newRawFile(target, name);
        },
      },
    });
  },

  requestNewFolder: (dir) => {
    const target = dir ?? get().workspacePath;
    if (!target) return;
    set({
      prompt: {
        title: tr("新建文件夹"),
        defaultValue: tr("新建文件夹"),
        onSubmit: (name) => get().newFolder(target, name),
      },
    });
  },

  requestRename: (path) => {
    set({
      prompt: {
        title: tr("重命名"),
        defaultValue: basename(path),
        onSubmit: (name) => get().rename(path, name),
      },
    });
  },

  closePrompt: () => set({ prompt: null }),

  closeGitCredentialPrompt: () => {
    const prompt = get().gitCredentialPrompt;
    if (prompt) prompt.onCancel();
  },

  openConfirm: (req) => set({ confirm: req }),

  closeConfirm: () => set({ confirm: null }),

  openHistory: () => {
    const { activeFilePath, workspacePath } = get();
    if (activeFilePath) {
      set({ history: { path: activeFilePath, kind: "file" } });
    } else if (workspacePath) {
      set({ history: { path: workspacePath, kind: "dir" } });
    }
  },

  openHistoryAt: (path, kind) => set({ history: { path, kind } }),

  closeHistory: () => set({ history: null }),

  openNewWindow: async (workspacePath) => {
    if (workspacePath && (await revealOpenProject(workspacePath))) return null;
    return createEditorWindow(workspacePath ? { ws: workspacePath } : {}, true);
  },

  openNewTab: async (workspacePath, options) => {
    if (workspacePath && (await revealOpenProject(workspacePath))) return;
    const group = options?.group ?? currentProjectGroup();
    // Without the tab backend (plain browser) a tab degrades to a window.
    if (!group) {
      await get().openNewWindow(workspacePath);
      return;
    }
    const label = await createEditorWindow(
      {
        ...(workspacePath ? { ws: workspacePath } : {}),
        group,
        ...(options?.show === false ? {} : { show: "1" }),
      },
      false,
    );
    await waitForProjectTab(label);
  },

  openSettings: async (tab) => {
    // The settings window has no workspace of its own, so the opener's
    // workspace + label travel along (URL on creation, event when reusing)
    // for the remote-sync tab to act on the right main window. An optional
    // `tab` selects which settings section to show on open.
    const context = {
      ws: get().workspacePath,
      src: getCurrentWindow().label,
      tab,
    };
    const existing = await WebviewWindow.getByLabel(SETTINGS_WINDOW);
    if (existing) {
      await existing.setFocus();
      emit(SETTINGS_CONTEXT_EVENT, context).catch(() => {});
      return;
    }
    const params = new URLSearchParams();
    if (context.ws) params.set("ws", context.ws);
    params.set("src", context.src);
    if (tab) params.set("tab", tab);
    // A real OS window: it can be dragged anywhere (including off the main
    // window) and is non-modal, so the main window stays fully editable.
    new WebviewWindow(SETTINGS_WINDOW, {
      url: `index.html?${params.toString()}`,
      title: tr("设置"),
      width: 720,
      height: 460,
      resizable: false,
      decorations: false,
      center: true,
    });
  },

  setTheme: (themeId) => {
    const customThemes = get().customThemes;
    const mode: Theme = resolveTheme(themeId, customThemes).dark ? "dark" : "light";
    commitSettings({ ...snapshotSettings(get), themeId, appearanceMode: mode });
    set({ themeId, theme: mode, appearanceMode: mode });
  },

  addCustomTheme: (sourceId) => {
    const { customThemes } = get();
    const source = resolveTheme(sourceId, customThemes);
    const id = newThemeId();
    // Name new themes "<source> 副本", de-duplicated with a numeric suffix.
    const baseName = tr("{{0}} 副本", { 0: source.name });
    const taken = new Set([
      ...BUILTIN_THEMES.map((t) => t.name),
      ...customThemes.map((t) => t.name),
    ]);
    let name = baseName;
    for (let i = 2; taken.has(name); i++) name = `${baseName} ${i}`;
    const theme = makeCustomTheme(source, id, name);
    const nextCustom = [...customThemes, theme];
    const mode: Theme = theme.dark ? "dark" : "light";
    commitSettings({
      ...snapshotSettings(get),
      customThemes: nextCustom,
      themeId: id,
      appearanceMode: mode,
    });
    set({ customThemes: nextCustom, themeId: id, theme: mode, appearanceMode: mode });
    return id;
  },

  updateCustomTheme: (id, patch) => {
    const { customThemes, themeId } = get();
    const nextCustom = customThemes.map((t) =>
      t.id === id
        ? {
            ...t,
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.dark !== undefined ? { dark: patch.dark } : {}),
            colors: patch.colors ? { ...t.colors, ...patch.colors } : t.colors,
          }
        : t,
    );
    const active = nextCustom.find((t) => t.id === themeId);
    const mode: Theme = active?.dark ? "dark" : themeId === id ? "light" : get().theme;
    commitSettings({ ...snapshotSettings(get), customThemes: nextCustom, appearanceMode: mode });
    set({ customThemes: nextCustom, theme: mode, appearanceMode: mode });
  },

  deleteCustomTheme: (id) => {
    const { customThemes, themeId } = get();
    const nextCustom = customThemes.filter((t) => t.id !== id);
    // If the deleted theme was active, fall back to light.
    const nextId = themeId === id ? "light" : themeId;
    const mode: Theme = resolveTheme(nextId, nextCustom).dark ? "dark" : "light";
    commitSettings({
      ...snapshotSettings(get),
      customThemes: nextCustom,
      themeId: nextId,
      appearanceMode: mode,
    });
    set({ customThemes: nextCustom, themeId: nextId, theme: mode, appearanceMode: mode });
  },

  setEditorFontSize: (size) => {
    const editorFontSize = Math.min(22, Math.max(12, size));
    commitSettings({ ...snapshotSettings(get), editorFontSize });
    set({ editorFontSize });
  },

  setEditorLineHeight: (height) => {
    const editorLineHeight = Math.min(2.2, Math.max(1.3, height));
    commitSettings({ ...snapshotSettings(get), editorLineHeight });
    set({ editorLineHeight });
  },

  setEditorFontFamily: (value) => {
    const editorFontFamily = EDITOR_FONT_OPTIONS.some((o) => o.value === value)
      ? value
      : "";
    commitSettings({ ...snapshotSettings(get), editorFontFamily });
    set({ editorFontFamily });
  },

  setEditorFontWeight: (weight) => {
    const editorFontWeight = clampFontWeight(weight);
    commitSettings({ ...snapshotSettings(get), editorFontWeight });
    set({ editorFontWeight });
  },

  setEditorHeadingScale: (scale) => {
    const editorHeadingScale = Math.min(
      HEADING_SCALE_MAX,
      Math.max(HEADING_SCALE_MIN, scale),
    );
    commitSettings({ ...snapshotSettings(get), editorHeadingScale });
    set({ editorHeadingScale });
  },

  setEditorLineNumbers: (editorLineNumbers) => {
    commitSettings({ ...snapshotSettings(get), editorLineNumbers });
    set({ editorLineNumbers });
  },

  setEditorKeybinding: (commandId, key) => {
    const next = { ...get().editorKeybindings };
    if (key && key.trim()) next[commandId] = key;
    else delete next[commandId];
    commitSettings({ ...snapshotSettings(get), editorKeybindings: next });
    set({ editorKeybindings: next });
  },

  resetEditorKeybindings: () => {
    commitSettings({ ...snapshotSettings(get), editorKeybindings: {} });
    set({ editorKeybindings: {} });
  },

  setEditorMaxTabs: (max) => {
    const editorMaxTabs = Math.min(
      EDITOR_MAX_TABS_MAX,
      Math.max(EDITOR_MAX_TABS_MIN, Math.round(max)),
    );
    commitSettings({ ...snapshotSettings(get), editorMaxTabs });
    // Lowering the cap may leave too many tabs open — trim the oldest now.
    set((s) => ({ editorMaxTabs, openTabs: trimTabs(s.openTabs, editorMaxTabs, s.activeFilePath) }));
  },

  setVaultTtlMinutes: async (minutes) => {
    const vaultTtlMinutes = VAULT_TTL_OPTIONS.includes(minutes)
      ? minutes
      : VAULT_TTL_DEFAULT;
    set({ vaultTtlMinutes });
    commitSettings(snapshotSettings(get));
    // Rust holds the key and enforces the timer; this is only where the number
    // is remembered across restarts.
    await useVaultStore.getState().setTtlMinutes(vaultTtlMinutes);
  },

  setVaultRotationState: (busy, operation = null) =>
    set({ vaultRotationBusy: busy, vaultRotationOperation: busy ? operation : null }),

  setAiAssistantFontSize: (size) => {
    const aiAssistantFontSize = Math.min(
      AI_ASSISTANT_FONT_MAX,
      Math.max(AI_ASSISTANT_FONT_MIN, size),
    );
    commitSettings({ ...snapshotSettings(get), aiAssistantFontSize });
    set({ aiAssistantFontSize });
  },

  setAiSessionHistoryLimit: (limit) => {
    const aiSessionHistoryLimit = Math.min(
      AI_SESSION_HISTORY_LIMIT_MAX,
      Math.max(AI_SESSION_HISTORY_LIMIT_MIN, Math.round(limit)),
    );
    commitSettings({ ...snapshotSettings(get), aiSessionHistoryLimit });
    set({ aiSessionHistoryLimit });
  },

  setCompactSidebar: (compactSidebar) => {
    commitSettings({ ...snapshotSettings(get), compactSidebar });
    set({ compactSidebar });
  },

  setCompactEditor: (compactEditor) => {
    commitSettings({ ...snapshotSettings(get), compactEditor });
    set({ compactEditor });
  },

  setUiZoom: (zoom) => {
    const uiZoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
    commitSettings({ ...snapshotSettings(get), uiZoom });
    set({ uiZoom });
  },

  enterPresentation: (mode = "fullscreen") => {
    if (!get().activeFilePath || get().folderViewPath) {
      get().showToast(tr("请先打开一个文件再开始演示"), "error");
      return;
    }
    set({
      presentationActive: true,
      presentationMode: mode,
      presentationPage: 0,
      presentationPageCount: 1,
      presentationScale: PRESENTATION_SCALE_DEFAULT,
    });
  },

  exitPresentation: () => set({ presentationActive: false }),

  setPresentationPage: (page) => {
    if (!Number.isFinite(page)) return;
    set({ presentationPage: Math.max(0, Math.min(get().presentationPageCount - 1, Math.floor(page))) });
  },

  setPresentationPageCount: (count) => {
    if (!Number.isFinite(count)) return;
    const presentationPageCount = Math.max(1, Math.floor(count));
    set({
      presentationPageCount,
      presentationPage: Math.min(get().presentationPage, presentationPageCount - 1),
    });
  },

  setPresentationScale: (scale) => {
    if (!Number.isFinite(scale)) return;
    const clamped = Math.min(
      PRESENTATION_SCALE_MAX,
      Math.max(PRESENTATION_SCALE_MIN, scale),
    );
    // Keep button/shortcut increments on a stable 5% grid.
    set({
      presentationScale:
        Math.round(
          Math.round(clamped / PRESENTATION_SCALE_STEP) *
            PRESENTATION_SCALE_STEP *
            100,
        ) / 100,
    });
  },

  setSidebarFontSize: (mode, size) => {
    const clamped = Math.min(SIDEBAR_FONT_MAX, Math.max(SIDEBAR_FONT_MIN, size));
    const key =
      mode === "files"
        ? "sidebarFilesFontSize"
        : mode === "notes"
          ? "sidebarNotesFontSize"
          : "sidebarOutlineFontSize";
    commitSettings({ ...snapshotSettings(get), [key]: clamped });
    set({ [key]: clamped });
  },

  setSidebarFontWeight: (weight) => {
    const sidebarFontWeight = clampFontWeight(weight);
    commitSettings({ ...snapshotSettings(get), sidebarFontWeight });
    set({ sidebarFontWeight });
  },

  setAttachmentSettings: (patch) => {
    const { workspacePath } = get();
    set(patch);
    if (workspacePath) {
      const s = get();
      saveAttachmentConfig(workspacePath, {
        imageLocation: s.imageLocation,
        imageDir: s.imageDir,
        attachmentLocation: s.attachmentLocation,
        attachmentDir: s.attachmentDir,
      });
      emit(SYNC_CONFIG_EVENT, { workspace: workspacePath }).catch(() => {});
    }
  },

  toggleTheme: () => {
    const next: Theme = get().theme === "dark" ? "light" : "dark";
    get().setTheme(next);
  },

  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setMdViewMode: (mode) => set({ mdViewMode: mode }),

  toggleBottomPanel: () => set((s) => ({ bottomPanelOpen: !s.bottomPanelOpen })),

  setBottomPanelHeight: (height) =>
    set({ bottomPanelHeight: Math.min(window.innerHeight - 120, Math.max(120, height)) }),

  toggleRightPanel: () => set((s) => ({ rightPanelOpen: !s.rightPanelOpen })),

  toggleRunPanel: () => set((s) => ({ runPanelOpen: !s.runPanelOpen })),

  // Runner config lives in a Rust-owned file, like the AI models above.
  setCodeRunConfig: async (config) => {
    set({ codeRunConfig: config });
    await saveCodeRunConfig(config);
    emit(CODE_RUNNERS_EVENT).catch(() => {});
  },

  // The bottom panel mounts itself once `bottomPanelOpen` flips (see App.tsx);
  // the active terminal picks the text up from here and writes it to its pty.
  sendToTerminal: (text) =>
    set({ pendingTerminalInput: text, bottomPanelOpen: true }),

  clearTerminalInput: () => set({ pendingTerminalInput: null }),

  setRightPanelWidth: (width) => {
    const maxWidth = Math.max(
      RIGHT_PANEL_MIN_WIDTH,
      window.innerWidth * RIGHT_PANEL_MAX_RATIO,
    );
    set({ rightPanelWidth: Math.min(maxWidth, Math.max(RIGHT_PANEL_MIN_WIDTH, width)) });
  },

  setRunPanelWidth: (width) => {
    const maxWidth = Math.max(
      RIGHT_PANEL_MIN_WIDTH,
      window.innerWidth * RIGHT_PANEL_MAX_RATIO,
    );
    set({ runPanelWidth: Math.min(maxWidth, Math.max(RIGHT_PANEL_MIN_WIDTH, width)) });
  },

  // AI model config lives in a Rust-owned file (not localStorage). After every
  // change we persist the whole list and broadcast so the other window (e.g.
  // the settings window adding a model, the main window's chat) reloads it.
  addAiModel: async (model) => {
    const aiModels = [...get().aiModels, model];
    set({ aiModels });
    await saveModels(aiModels);
    emit(AI_MODELS_EVENT).catch(() => {});
  },

  updateAiModel: async (id, patch) => {
    const aiModels = get().aiModels.map((m) => (m.id === id ? { ...m, ...patch } : m));
    set({ aiModels });
    await saveModels(aiModels);
    emit(AI_MODELS_EVENT).catch(() => {});
  },

  removeAiModel: async (id) => {
    const aiModels = get().aiModels.filter((m) => m.id !== id);
    set({ aiModels });
    await saveModels(aiModels);
    emit(AI_MODELS_EVENT).catch(() => {});
  },

  refreshGitInfo: async () => {
    const { workspacePath } = get();
    if (!workspacePath) {
      set({ gitInfo: null });
      return;
    }
    const gitInfo = await getGitInfo(workspacePath);
    // Workspace may have changed while we probed.
    if (get().workspacePath === workspacePath) set({ gitInfo });
  },

  syncNow: async (opts) => {
    await get().runSyncTask(async (workspacePath) => {
      // AI commit messages (设置 → 远程同步 → 提交文案, global). Resolved here
      // per sync so config/model edits in the settings window take effect
      // immediately; in AI mode generation failure aborts sync with an error.
      let commitMessage: CommitMessageProvider | undefined;
      const commitCfg = readCommitMessageConfig();
      if (commitCfg.mode === "ai") {
        const models = get().aiModels;
        const model =
          resolveModelSelection(models, commitCfg.model) ??
          resolveModelSelection(models, firstModelSelection(models));
        commitMessage = model
          ? (dir) => generateCommitMessage(model, dir, commitCfg.convention)
          : async () => {
              throw new Error(tr("AI 提交文案生成失败：没有可用的 AI 模型，请先在设置中配置"));
            };
      }
      // In manual-commit mode the timer only pulls and pushes; an explicit
      // 立即同步 still commits everything.
      const commitLocal = !opts?.auto || get().syncConfig.autoCommit;
      const result = await syncWorkspace(
        workspacePath,
        readGlobalProxy(),
        get().requestGitCredential,
        commitMessage,
        commitLocal,
      );
      // Syncs commit only tracked files; say when new files are being left out
      // so a note never silently stops syncing.
      const untracked = result.ok ? await countUntracked(workspacePath).catch(() => 0) : 0;
      return untracked
        ? {
            ...result,
            message: tr("{{0}}（{{1}} 个新文件未添加到 Git，可在“手动同步”中添加）", { 0: result.message, 1: untracked }),
          }
        : result;
    });
  },

  setManualSyncOpen: (manualSyncOpen) => set({ manualSyncOpen }),

  setBranchManagerOpen: (branchManagerOpen) => set({ branchManagerOpen }),

  runBranchTask: async (task) => {
    const { workspacePath, syncState, branchTaskBusy, vaultRotationBusy } = get();
    if (!workspacePath) throw new Error(tr("未打开工作区"));
    if (syncState === "syncing" || branchTaskBusy || vaultRotationBusy) {
      throw new Error(tr("正在同步或处理工作区，请稍后重试"));
    }
    set({ branchTaskBusy: true });
    try {
      await get().flushActiveTab();
      if (get().workspacePath !== workspacePath) return;
      const changedFiles = await task(workspacePath);
      if (get().workspacePath !== workspacePath) return;
      if (changedFiles) {
        await get().refreshTree();
        const { activeFilePath, openTabs } = get();
        const surviving = new Set((await Promise.all(openTabs.map(async (path) =>
          isDraftPath(path) || (path === activeFilePath && get().isDirty) || await fileStat(path) ? path : null,
        ))).filter((path): path is string => path !== null));
        if (get().workspacePath !== workspacePath) return;
        set((s) => ({ openTabs: s.openTabs.filter((path) => surviving.has(path)) }));
        if (activeFilePath && !isDraftPath(activeFilePath) && !get().isDirty) {
          if (await fileStat(activeFilePath)) await get().openFile(activeFilePath);
          else set((s) => ({
            activeFilePath: null, selectedPath: null, folderViewPath: null,
            content: "", savedContentHash: null, isDirty: false,
            docKey: s.docKey + 1, activeFormats: emptyFormats,
          }));
        }
      }
    } finally {
      set({ branchTaskBusy: false });
      await get().refreshGitInfo();
    }
  },

  manualSync: (paths, message, push) =>
    get().runSyncTask(async (workspacePath) => {
      const committed = await commitSelected(workspacePath, paths, message);
      if (!push || !get().gitInfo?.remoteUrl) {
        return committed
          ? { ok: true, conflictFiles: [], changed: true, message: tr("已提交到本地仓库") }
          : { ok: true, conflictFiles: [], changed: false, message: tr("没有可提交的更改") };
      }
      // Pull and push only: the unselected changes stay uncommitted.
      const result = await syncWorkspace(
        workspacePath,
        readGlobalProxy(),
        get().requestGitCredential,
        undefined,
        false,
      );
      return { ...result, changed: result.changed || committed };
    }),

  generateManualCommitMessage: async (paths) => {
    const { workspacePath, aiModels } = get();
    if (!workspacePath) throw new Error(tr("未打开工作区"));
    const commitCfg = readCommitMessageConfig();
    const model =
      resolveModelSelection(aiModels, commitCfg.model) ??
      resolveModelSelection(aiModels, firstModelSelection(aiModels));
    if (!model) throw new Error(tr("AI 提交文案生成失败：没有可用的 AI 模型，请先在设置中配置"));
    await stageOnly(workspacePath, paths);
    return generateCommitMessage(model, workspacePath, commitCfg.convention);
  },

  runSyncTask: async (task) => {
    const { workspacePath, syncState, vaultRotationBusy } = get();
    if (!workspacePath || syncState === "syncing" || get().branchTaskBusy) return false;
    if (vaultRotationBusy) {
      get().showToast(tr("MK 正在迁移，完成后再同步。"), "error");
      return false;
    }

    const broadcast = () => {
      const { syncState, lastSyncMessage, lastSyncAt } = get();
      emit(SYNC_STATE_EVENT, { syncState, lastSyncMessage, lastSyncAt }).catch(() => {});
    };

    set({ syncState: "syncing", lastSyncMessage: null });
    broadcast();
    try {
      await get().flushActiveTab();
      const result = await task(workspacePath);

      // The merge may have rewritten files on disk: refresh the tree, and
      // reload the open file unless the user kept typing during the sync.
      // An "already up to date" sync touched nothing — skip both.
      if (result.changed) {
        await get().refreshTree().catch(() => {});
        const { activeFilePath } = get();
        if (
          activeFilePath &&
          !isDraftPath(activeFilePath) &&
          !get().isDirty &&
          !isBinaryImageFile(activeFilePath)
        ) {
          try {
            const fresh = await readFile(activeFilePath);
            if (fresh !== get().content) {
              set((s) => ({
                content: fresh,
                savedContentHash: hashContent(fresh),
                isDirty: false,
                docKey: s.docKey + 1,
              }));
            } else {
              set({ savedContentHash: hashContent(fresh), isDirty: false });
            }
            // Sync rewrote the file on disk; refresh the stat baseline so the
            // next focus check doesn't re-trigger on this same change.
            void captureDiskStat(activeFilePath);
          } catch {
            // File removed by the merge — clear the editor and drop its tab.
            set((s) => ({
              activeFilePath: null,
              selectedPath: null,
              content: "",
              savedContentHash: null,
              isDirty: false,
              openTabs: s.openTabs.filter((p) => p !== activeFilePath),
            }));
          }
        }
      }

      set({
        syncState: result.ok ? (result.conflictFiles.length > 0 ? "conflict" : "success") : "error",
        lastSyncMessage: result.message,
        // The shown "last synced" time only advances when something actually
        // moved; the auto-sync timer (App.tsx setInterval) is unaffected.
        lastSyncAt: result.changed ? Date.now() : get().lastSyncAt,
      });
      void get().refreshGitInfo();

      // The conflict case opens its own modal below; everything else gets a toast.
      if (result.conflictFiles.length === 0) {
        get().showToast(result.message, result.ok ? "success" : "error");
      }

      if (result.conflictFiles.length > 0) {
        const first = result.conflictFiles[0];
        set({
          confirm: {
            title: tr("同步冲突"),
            message:
              tr("{{0}} 个文件存在冲突，双方修改均已保留（以 <<<<<<< 标记区分）。", { 0: result.conflictFiles.length }) +
              tr("请整理后再次同步：\n{{0}}", { 0: result.conflictFiles.slice(0, 5).join("\n") }) +
              (result.conflictFiles.length > 5 ? "\n…" : ""),
            confirmLabel: tr("查看冲突"),
            tone: "primary",
            onConfirm: () => get().openFile(`${workspacePath}/${first}`),
          },
        });
      }
      return result.ok;
    } catch (err) {
      const message = tr("同步失败：{{0}}", { 0: err instanceof Error ? err.message : String(err) });
      set({ syncState: "error", lastSyncMessage: message, lastSyncAt: Date.now() });
      get().showToast(message, "error");
      return false;
    } finally {
      broadcast();
    }
  },

  rollbackToVersion: async (commit, oldContent) => {
    const { workspacePath, history, isDirty } = get();
    if (!workspacePath || !history) return;
    if (history.kind !== "file" || !relativePathWithinWorkspace(workspacePath, history.path)) {
      get().showToast(tr("当前文件不属于此项目，无法回退版本"), "error");
      return;
    }
    if (isDirty) {
      get().showToast(tr("当前文件有未保存更改，请先同步后再回退"), "error");
      return;
    }
    if ((await listWorkingChanges(workspacePath)).length > 0) {
      get().showToast(tr("当前有未提交更改，请先同步后再回退"), "error");
      return;
    }
    // A confirmation or pending Git query must not restore a different target
    // after the user switches workspace or closes/reopens the history dialog.
    if (get().workspacePath !== workspacePath || get().history !== history) return;
    await writeFile(history.path, oldContent);
    if (get().activeFilePath === history.path) {
      set((s) => ({
        content: oldContent,
        savedContentHash: hashContent(oldContent),
        docKey: s.docKey + 1,
        isDirty: false,
      }));
      void captureDiskStat(history.path);
    }
    set({ history: null });
    get().showToast(tr("已回退到 {{0}}，可在同步时提交", { 0: commit.shortHash }));
    void get().refreshGitInfo();
  },

  rollbackWorkspaceToVersion: async (commit) => {
    const { workspacePath, activeFilePath, isDirty } = get();
    if (!workspacePath) return;
    if (isDirty) {
      get().showToast(tr("当前文件有未保存更改，请先同步后再回退"), "error");
      return;
    }
    if ((await listWorkingChanges(workspacePath)).length > 0) {
      get().showToast(tr("当前有未提交更改，请先同步后再回退"), "error");
      return;
    }
    // Restore the target tree without moving HEAD. The rollback remains an
    // ordinary working-tree change for manual or scheduled sync to commit.
    await restoreWorkspaceToCommit(workspacePath, commit.hash);
    // Check open tabs on disk: unloaded directories are not absent files.
    const candidates = [...new Set([...get().openTabs, ...(activeFilePath ? [activeFilePath] : [])])];
    const surviving = new Set(await Promise.all(candidates.map(async (path) =>
      await fileStat(path) && !await pathIsDir(path) ? path : null,
    )));
    if (get().workspacePath !== workspacePath) return;
    const survives = (path: string) => surviving.has(path);
    set((s) => ({ openTabs: s.openTabs.filter(survives) }));
    await get().refreshTree();

    if (activeFilePath) {
      if (survives(activeFilePath)) {
        await get().openFile(activeFilePath);
      } else {
        // Active file gone: fall back to a surviving tab, or clear the pane.
        const next = get().openTabs;
        if (next.length > 0) {
          await get().openFile(next[next.length - 1]);
        } else {
          set((s) => ({
            activeFilePath: null,
            selectedPath: null,
            folderViewPath: null,
            content: "",
            savedContentHash: null,
            isDirty: false,
            docKey: s.docKey + 1,
            activeFormats: emptyFormats,
          }));
        }
      }
    }

    set({ history: null });
    get().showToast(tr("已将项目回退到 {{0}}，可在同步时提交", { 0: commit.shortHash }));
    void get().refreshGitInfo();
  },

  discardHistoryChanges: async (files) => {
    const { workspacePath, activeFilePath, isDirty, save } = get();
    if (!workspacePath || files.length === 0) return;

    const repoRoot = await getRepoRoot(workspacePath);
    const activeRepoPath =
      activeFilePath && activeFilePath.startsWith(repoRoot)
        ? activeFilePath.slice(repoRoot.length).replace(/^[\\/]/, "").replace(/\\/g, "/")
        : null;
    const touchesActive =
      !!activeRepoPath &&
      files.some((f) => f.path === activeRepoPath || f.oldPath === activeRepoPath);

    // If the open file is the file being discarded, flush the editor first so
    // the git operation discards exactly what the user sees.
    if (touchesActive && isDirty) await save();

    await discardWorkingChanges(workspacePath, files);
    await get().refreshTree().catch(() => {});

    if (activeFilePath && touchesActive) {
      try {
        const fresh = await readFile(activeFilePath);
        set((s) => ({
          content: fresh,
          savedContentHash: hashContent(fresh),
          docKey: s.docKey + 1,
          isDirty: false,
        }));
        void captureDiskStat(activeFilePath);
      } catch {
        set((s) => ({
          activeFilePath: null,
          selectedPath: null,
          folderViewPath: null,
          content: "",
          savedContentHash: null,
          isDirty: false,
          docKey: s.docKey + 1,
          activeFormats: emptyFormats,
        }));
      }
    }

    get().showToast(files.length === 1 ? tr("已撤销未提交更改") : tr("已撤销 {{0}} 个未提交文件", { 0: files.length }));
    void get().refreshGitInfo();
  },

  showToast: (message, tone = "success") => {
    set((s) => ({ toast: { id: (s.toast?.id ?? 0) + 1, message, tone } }));
  },

  dismissToast: () => set({ toast: null }),

  setSyncConfig: (patch) => {
    const { workspacePath, syncConfig } = get();
    const next = { ...syncConfig, ...patch };
    set({ syncConfig: next });
    if (workspacePath) {
      saveSyncConfig(workspacePath, next);
      emit(SYNC_CONFIG_EVENT, { workspace: workspacePath }).catch(() => {});
    }
  },
}));

// Files the app creates (new, pasted, dropped, renamed or moved) are added to
// git right away, since syncs commit only tracked files. An ignored path just
// stays out; git still adds the rest of the batch.
onPathsCreated((paths) => {
  const { workspacePath, gitInfo, syncConfig } = useAppStore.getState();
  if (!workspacePath || !gitInfo?.isRepo || !syncConfig.autoAddNew) return;
  const inside = paths
    .map((path) => relativePathWithinWorkspace(workspacePath, path))
    .filter((path): path is string => !!path);
  if (inside.length) void addToGit(workspacePath, inside).catch(() => {});
});

// Apply settings changed in the *other* window (the broadcaster also receives
// its own event — harmless, since we only set state + DOM here, never re-emit).
listen<AppSettings>(SETTINGS_EVENT, ({ payload }) => {
  const customThemes = payload.customThemes ?? [];
  const themeId = canonicalThemeId(payload.themeId ?? payload.appearanceMode);
  const mode: Theme = applyTheme(themeId, customThemes);
  applyEditorSettings(payload);
  applyAiAssistantSettings(payload);
  applySidebarSettings(payload);
  applyZoom(payload.uiZoom);
  // The key lives in one Rust process shared by both windows, so a change made
  // in settings has to reach it from whichever window emitted.
  void vaultSetTtl(payload.vaultTtlMinutes).catch(() => {});
  useAppStore.setState((s) => ({
    theme: mode,
    themeId,
    customThemes,
    openTabs: trimTabs(s.openTabs, payload.editorMaxTabs, s.activeFilePath),
    appearanceMode: mode,
    editorFontSize: payload.editorFontSize,
    editorLineHeight: payload.editorLineHeight,
    editorLineNumbers: payload.editorLineNumbers,
    editorFontFamily: payload.editorFontFamily,
    editorFontWeight: payload.editorFontWeight,
    editorHeadingScale: payload.editorHeadingScale,
    editorMaxTabs: payload.editorMaxTabs,
    aiAssistantFontSize: payload.aiAssistantFontSize,
    aiSessionHistoryLimit:
      typeof payload.aiSessionHistoryLimit === "number"
        ? payload.aiSessionHistoryLimit
        : s.aiSessionHistoryLimit,
    vaultTtlMinutes: payload.vaultTtlMinutes,
    compactSidebar: payload.compactSidebar,
    compactEditor: payload.compactEditor,
    uiZoom: payload.uiZoom,
    sidebarFilesFontSize: payload.sidebarFilesFontSize,
    sidebarNotesFontSize: payload.sidebarNotesFontSize,
    sidebarOutlineFontSize: payload.sidebarOutlineFontSize,
    sidebarFontWeight: payload.sidebarFontWeight,
    editorKeybindings: payload.editorKeybindings ?? {},
  }));
}).catch(() => {});

// Rust starts every launch on its built-in default; hand it the remembered
// setting as soon as the store loads, in both windows (idempotent).
void vaultSetTtl(initialSettings.vaultTtlMinutes).catch(() => {});

// Warm the sync-config cache (and run the one-time localStorage migration) as
// soon as the store loads, in both the main and settings windows.
void ensureSyncConfigsLoaded();
// Warm the global proxy cache (and migrate any legacy per-workspace proxy).
void ensureGlobalProxyLoaded();

// Keep the global proxy cache fresh when another window edits it (all windows
// read it: main to sync, settings to seed the proxy field).
listen(GIT_PROXY_EVENT, () => {
  void reloadGlobalProxy();
}).catch(() => {});

// Load the AI model list on startup, and reload whenever the other window
// changes it (the broadcaster also receives its own event — harmless re-read).
void loadModels().then((aiModels) => useAppStore.setState({ aiModels }));
listen(AI_MODELS_EVENT, () => {
  void loadModels().then((aiModels) => useAppStore.setState({ aiModels }));
}).catch(() => {});

// Same arrangement for the code-block runner table.
void loadCodeRunConfig().then((codeRunConfig) =>
  useAppStore.setState({ codeRunConfig }),
);
listen(CODE_RUNNERS_EVENT, () => {
  void loadCodeRunConfig().then((codeRunConfig) =>
    useAppStore.setState({ codeRunConfig }),
  );
}).catch(() => {});

// Remote-sync requests from the settings window. Each event names its target
// main window, so only that window acts (the settings window never syncs).
if (!isUtilityWindow) {
  const myLabel = (() => {
    try {
      return getCurrentWindow().label;
    } catch {
      return "main";
    }
  })();

  listen<{ target: string }>(SYNC_REQUEST_EVENT, ({ payload }) => {
    if (payload.target === myLabel) void useAppStore.getState().syncNow();
  }).catch(() => {});

  listen<{ target: string; path: string }>(WORKSPACE_OPEN_EVENT, ({ payload }) => {
    if (payload.target !== myLabel) return;
    void revealOpenProject(payload.path).then((open) => {
      if (!open) void useAppStore.getState().openWorkspaceAt(payload.path);
    });
  }).catch(() => {});

  listen<{ workspace: string }>(GIT_ATTACHED_EVENT, ({ payload }) => {
    if (useAppStore.getState().workspacePath === payload.workspace)
      void useAppStore.getState().refreshGitInfo();
  }).catch(() => {});

  listen<{ workspace: string }>(SYNC_CONFIG_EVENT, ({ payload }) => {
    // The other window wrote the workspace-config file (sync and/or attachment
    // dirs); re-read it before mirroring the active workspace into state.
    void reloadSyncConfigs().then(() => {
      if (useAppStore.getState().workspacePath === payload.workspace)
        useAppStore.setState({
          syncConfig: readSyncConfig(payload.workspace),
          ...readAttachmentConfig(payload.workspace),
        });
    });
  }).catch(() => {});

  listen<VaultRotationPrepare>(VAULT_ROTATION_PREPARE, ({ payload }) => {
    if (!payload.targets.includes(myLabel)) return;
    const app = useAppStore.getState();
    const matches = app.workspacePath === payload.workspace;
    const reason = matches
      ? vaultRotationBlockReason({
          isDirty: app.isDirty,
          saving: app.saving,
          pendingSecretEdits: hasPendingSecretEdits(),
        })
      : null;
    if (matches && !reason) {
      app.setVaultRotationState(true, payload.operation);
      // Close the keystroke-sized gap before React remounts the editor with its
      // read-only extension. The END path always bumps docKey, so this direct
      // DOM guard never survives the operation.
      const view = getActiveView();
      view?.contentDOM.blur();
      view?.contentDOM.setAttribute("contenteditable", "false");
    }
    emit(VAULT_ROTATION_ACK, {
      operation: payload.operation,
      window: myLabel,
      matches,
      ready: reason === null,
      ...(reason ? { reason } : {}),
    }).catch(() => {});
  }).catch(() => {});

  listen<VaultRotationEnd>(VAULT_ROTATION_END, ({ payload }) => {
    const app = useAppStore.getState();
    if (
      app.vaultRotationOperation !== payload.operation ||
      app.workspacePath !== payload.workspace
    )
      return;
    void (async () => {
      try {
        const active = useAppStore.getState().activeFilePath;
        if (payload.reload && active && !isDraftPath(active) && !isBinaryImageFile(active)) {
          try {
            const content = await readFile(active);
            if (useAppStore.getState().activeFilePath === active) {
              useAppStore.setState((s) => ({
                content,
                savedContentHash: hashContent(content),
                isDirty: false,
                diskStat: null,
                docKey: s.docKey + 1,
              }));
              void captureDiskStat(active);
            }
          } catch {
            // A preflight failure normally changed no file. Keep the clean
            // in-memory buffer if its disk file cannot be re-read.
          }
        }
        useVaultStore.getState().sealClean();
        await Promise.all([
          useAppStore.getState().refreshTree(),
          useVaultStore.getState().refresh(payload.workspace),
        ]);
      } finally {
        useAppStore.setState((s) => ({
          vaultRotationBusy: false,
          vaultRotationOperation: null,
          docKey: s.docKey + 1,
        }));
      }
    })();
  }).catch(() => {});
}

export { dirname };
