// 移动端的应用状态。编辑器（拷贝自电脑版）通过这里的字段知道当前是哪篇笔记、
// 内容和模式；字段名和含义与电脑版一致，编辑器那边不用改。

import type { Platform } from "../lib/accounts";
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { placeCaptureImages } from "../lib/attachments";
import { emptyFormats, type ActiveFormats } from "../lib/codemirror/activeFormats";
import { mobileCodeRunConfig } from "../lib/codeRun/config";
import type { CodeRunConfig } from "../lib/codeRun/runners";
import { flushSecretEdits } from "../lib/crypto/secretEdits";
import {
  basename, createBook, createFile, createFolder, deletePath, dirname, fileStat, isMarkdownFile, isImageFile,
  listBooks, movePath, readFile, removeBook, renameBook, renamePath, writeFile, type Book, type Entry,
} from "../lib/fs";
import { gitMerge, type Merged } from "../lib/git";
import { parsePlace, placeOf } from "../lib/lastPlace";
import { isBinaryName } from "../lib/newFile";
import { forgetOpened, noteOpened, openedBookRenamed, openedMoved } from "../lib/opened";
import { useAppLockStore } from "./useAppLockStore";
import { useChatStore } from "./useChatStore";
import { moveFileDirs } from "./useSettingsStore";
import { hasPendingSecretEdits, useVaultStore } from "./useVaultStore";

export type MdViewMode = "live" | "source" | "readonly";

/** 手机版没有“未保存的草稿”：随手记一保存就是文件。保留判断供编辑器使用。 */
export const isDraftPath = (p: string | null | undefined): p is string => !!p && p.startsWith("untitled://");

/** 和电脑版的 PromptRequest 相同，另加了几项手机上用的说明。 */
export interface PromptRequest {
  title: string;
  subtitle?: string;
  icon?: "folder" | "note";
  placeholder?: string;
  /** 确认按钮上的字，默认“确定”。 */
  confirmLabel?: string;
  defaultValue: string;
  fields?: Array<{
    name: string;
    label: string;
    defaultValue: string;
    placeholder?: string;
    group?: string;
    prefix?: string;
    hint?: string;
    actionLabel?: string;
    onAction?: () => string | null | undefined | Promise<string | null | undefined>;
  }>;
  onSubmit: (value: string, values: Record<string, string>) => void | Promise<void>;
}

/** 运行代码前的确认。 */
export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  /** 勾选后以后不再问。 */
  skipLabel?: string;
  onSkip?: () => void;
}

export type Screen =
  | { kind: "dir"; path: string }
  | { kind: "note"; path: string }
  | { kind: "image"; path: string }
  | { kind: "search" }
  | { kind: "sync" }
  | { kind: "settings" }
  /** 分享服务和我的分享。 */
  | { kind: "shares" }
  | { kind: "clipboard"; path: string }
  /** 笔记助手。显示哪次对话由 useChatStore 决定。 */
  | { kind: "chat" }
  /** 助手的模型；id 是空的时候是添加。 */
  | { kind: "models" }
  | { kind: "model"; id: string | null }
  /** 选仓库在哪里 → 登录平台选仓库，或者手填地址。 */
  | { kind: "source"; purpose: "clone" | "attach" }
  /** login：当前笔记本改用这个账号；account：只登录。 */
  | { kind: "account"; platform: Platform; purpose: "clone" | "attach" | "login" | "account" }
  /** 克隆仓库、给当前笔记本关联仓库、更换令牌，用同一个表单。 */
  | { kind: "remote"; purpose: "clone" | "attach" | "login" };

export type Sheet =
  | "books" | "newBook" | "bookMore" | "removeBook" | "capture" | "outline" | "more" | "move" | "remove" | "selection" | "run" | "share" | "chats" | "chatModel" | "imageDir" | "attachmentDir" | "levels";

export interface Toast { id: number; message: string; kind: "success" | "error" | "info" }

interface AppState {
  /* 编辑器使用的字段 */
  activeFilePath: string | null;
  docKey: number;
  workspacePath: string | null;
  content: string;
  isDirty: boolean;
  mdViewMode: MdViewMode;
  activeFormats: ActiveFormats;
  presentationActive: boolean;
  presentationMode: "scroll" | "slides";
  editorLineNumbers: boolean;
  editorKeybindings: Record<string, string>;
  codeRunConfig: CodeRunConfig;
  vaultRotationBusy: boolean;
  runPanelOpen: boolean;
  toggleRunPanel: () => void;
  setContent: (content: string) => void;
  setActiveFormats: (formats: ActiveFormats) => void;
  openFile: (path: string) => Promise<void>;
  showToast: (message: string, kind?: Toast["kind"]) => void;
  prompt: PromptRequest | null;
  openPrompt: (request: PromptRequest) => void;
  closePrompt: () => void;
  confirm: ConfirmRequest | null;

  /* 移动端界面 */
  ready: boolean;
  books: Book[];
  stack: Screen[];
  sheet: Sheet | null;
  /** “更多”“移到”“删除”作用的对象，也可以是一个笔记本；为空时是当前笔记。 */
  target: { path: string; isDir: boolean } | null;
  /** 文件列表里正在多选，这是选中的路径。没在多选时是 null。 */
  picked: string[] | null;
  toast: Toast | null;
  /** 目录内容变了，列表要重读。 */
  treeRev: number;

  init: () => Promise<void>;
  openBook: (book: Book) => Promise<void>;
  newBook: (name: string) => Promise<void>;
  renameBook: (book: Book, name: string) => Promise<void>;
  /** 从手机上删除。删的是当前笔记本时，换到另一个。 */
  removeBook: (book: Book) => Promise<void>;
  reloadBooks: () => Promise<void>;
  push: (screen: Screen) => void;
  /** 助手页盖在笔记上面，返回时重新读笔记，助手改过的内容就能看到。 */
  openChat: () => Promise<void>;
  back: () => void;
  /** 跳回上面的某一层文件夹。 */
  backTo: (dir: string) => void;
  /** 仓库选好了，退出选仓库的那几页。 */
  leaveRemote: () => void;
  openEntry: (entry: Pick<Entry, "path" | "is_dir">) => Promise<void>;
  openSheet: (sheet: Sheet, target?: AppState["target"]) => void;
  closeSheet: () => void;
  setMode: (mode: MdViewMode) => Promise<void>;
  /** 存盘。写不进去时返回 false。prompt：有加密内容待保存而已上锁时，要不要弹出解锁。 */
  save: (prompt?: boolean) => Promise<boolean>;
  /** 存成目录里的一篇新笔记；append 时接在已有的笔记后面。 */
  capture: (text: string, path: string, append: boolean) => Promise<void>;
  renameTarget: (name: string) => Promise<void>;
  moveTarget: (dir: string) => Promise<void>;
  removeTarget: () => Promise<void>;
  /** 移动或删除多选的那些。做不成的留着不动，仍然选中。 */
  movePicked: (dir: string) => Promise<void>;
  removePicked: () => Promise<void>;
  addFolder: (dir: string, name: string) => Promise<void>;
  /** name 要带扩展名。建好后直接打开。 */
  addFile: (dir: string, name: string) => Promise<void>;
}

const LAST_BOOK_KEY = "idea-note-mobile:last-book";
const PLACE_KEY = "idea-note-mobile:place";
/** 恢复上次的位置后，过这么久没出问题才重新记住它。 */
const SETTLE_MS = 3000;
const AUTOSAVE_MS = 800;
let saveTimer: number | undefined;
let toastTimer: number | undefined;
let saving: Promise<boolean> = Promise.resolve(true);
let ignorePop = false;

const screenPath = (s: Screen) => ("path" in s ? s.path : null);
export const inside = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);

/** 文件名里不能有的字符换成空格；太长的标题截短。 */
export function fileNameFrom(text: string): string {
  const first = text.split("\n").find((l) => l.trim() && !/^\s*!\[[^\]]*\]\([^)]*\)\s*$/.test(l)) ?? "";
  const name = first
    .replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|>\s*|\d+[.)]\s+)/, "")
    .replace(/[\\/:*?"<>|#[\]\n\r\t`]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");
  if (name) return [...name].slice(0, 40).join("").trim();
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `随手记 ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())}`;
}

/** 名字里有斜杠会建出好几层，以点开头的界面上不显示。 */
function checkName(name: string) {
  if (!name || name.startsWith(".") || /[\\/:]/.test(name)) throw new Error("名字不能为空，不能以点开头，也不能包含 / \\ :");
}
/** 重名时后端返回的是英文和完整路径，换成看得懂的话。 */
const named = <T,>(job: Promise<T>, taken = "这里已经有同名的了，换一个名字") =>
  job.catch((e) => { throw /already exists/.test(String(e)) ? new Error(taken) : e; });

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const useAppStore = create<AppState>((set, get) => ({
  activeFilePath: null,
  docKey: 0,
  workspacePath: null,
  content: "",
  isDirty: false,
  mdViewMode: "readonly",
  activeFormats: emptyFormats,
  presentationActive: false,
  presentationMode: "scroll",
  editorLineNumbers: false,
  editorKeybindings: {},
  codeRunConfig: mobileCodeRunConfig(),
  vaultRotationBusy: false,
  runPanelOpen: false,
  toggleRunPanel: () => (get().sheet === "run" ? get().closeSheet() : get().openSheet("run")),
  prompt: null,
  confirm: null,

  ready: false,
  books: [],
  stack: [],
  sheet: null,
  target: null,
  picked: null,
  toast: null,
  treeRev: 0,

  setContent: (content) => {
    if (content === get().content) return;
    set({ content, isDirty: true });
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void get().save(), AUTOSAVE_MS);
  },
  setActiveFormats: (activeFormats) => set({ activeFormats }),
  showToast: (message, kind = "info") => {
    window.clearTimeout(toastTimer);
    set({ toast: { id: Date.now(), message, kind } });
    toastTimer = window.setTimeout(() => set({ toast: null }), kind === "error" ? 4000 : 2200);
  },
  openPrompt: (prompt) => set({ prompt }),
  closePrompt: () => set({ prompt: null }),

  init: async () => {
    const books = await listBooks();
    set({ books });
    const last = localStorage.getItem(LAST_BOOK_KEY);
    const book = books.find((b) => b.name === last) ?? books[0];
    if (book) {
      const { stack, note } = await lastStack(book);
      // 上次停在里面几层，返回时就能一层层退出来。
      for (let i = 1; i < stack.length; i++) history.pushState(null, "");
      localStorage.setItem(LAST_BOOK_KEY, book.name);
      set((s) => ({ workspacePath: book.path, stack, ...(note && loaded(note.path, note.content, s.docKey)) }));
      await useVaultStore.getState().refresh(book.path);
    }
    set({ ready: true });
    window.setTimeout(rememberPlace, SETTLE_MS);
  },

  openBook: async (book) => {
    if (!(await leaveNote())) return;
    // 换笔记本就上锁，密钥不跨笔记本保留。
    if (get().workspacePath && get().workspacePath !== book.path) await useVaultStore.getState().lock();
    // 从克隆页过来时，前面的页面不再有用。
    dropHistory();
    // 只记名字：应用更新后，iOS 上的绝对路径会变。
    localStorage.setItem(LAST_BOOK_KEY, book.name);
    set((s) => ({
      workspacePath: book.path,
      stack: [{ kind: "dir", path: book.path }],
      sheet: null, target: null, activeFilePath: null, content: "", treeRev: s.treeRev + 1,
    }));
    await useVaultStore.getState().refresh(book.path);
  },

  reloadBooks: async () => set({ books: await listBooks() }),

  newBook: async (name) => {
    const book = await createBook(name);
    await get().reloadBooks();
    await get().openBook(book);
  },

  renameBook: async (book, name) => {
    const next = name.trim();
    checkName(next);
    if (next === book.name) return;
    const current = get().workspacePath === book.path;
    if (current) {
      if (!(await leaveNote()) || hasPendingSecretEdits()) throw new Error("当前笔记没能存盘，先处理好再改名");
      // 解锁的密钥是按笔记本的位置记的，改名后重新解锁。
      await useVaultStore.getState().lock();
    }
    // 和存盘排队，免得自动保存写回旧位置。
    await queued(async () => {
      const { path } = await renameBook(book.name, next);
      openedBookRenamed(book.name, next);
      moveFileDirs(book.name, next);
      const books = await listBooks();
      if (!current) return set({ books });
      localStorage.setItem(LAST_BOOK_KEY, next);
      const map = (p: string) => (inside(p, book.path) ? path + p.slice(book.path.length) : p);
      const open = get().activeFilePath;
      // 重新读一遍，后端也就知道这篇笔记在新位置用的是什么编码。
      const note = open && { path: map(open), content: await readFile(map(open)) };
      set((s) => ({
        books, workspacePath: path, target: null, treeRev: s.treeRev + 1,
        stack: s.stack.map((x) => ("path" in x ? { ...x, path: map(x.path) } : x)),
        ...(note && loaded(note.path, note.content, s.docKey)),
      }));
      await useVaultStore.getState().refresh(path);
    });
    useChatStore.getState().bookRenamed(book.name, next);
    get().showToast(`已改名为「${next}」`, "success");
  },

  removeBook: async (book) => {
    const current = get().workspacePath === book.path;
    if (current) {
      window.clearTimeout(saveTimer);
      set({ activeFilePath: null, content: "", isDirty: false });
      await saving;
    }
    await removeBook(book.name);
    forgetOpened(book.path);
    moveFileDirs(book.name, null);
    useChatStore.getState().bookRemoved(book.name);
    get().closeSheet();
    await get().reloadBooks();
    if (current) {
      await useVaultStore.getState().lock();
      dropHistory();
      localStorage.removeItem(LAST_BOOK_KEY);
      // 先离开已经不在的目录；一个笔记本都没有时，停在欢迎页。
      set({ workspacePath: null, stack: [] });
      await useVaultStore.getState().refresh("");
      const next = get().books[0];
      if (next) await get().openBook(next);
    }
    get().showToast(`已从手机上删除「${book.name}」`, "success");
  },

  push: (screen) => {
    history.pushState(null, "");
    set((s) => ({ stack: [...s.stack, screen], sheet: null, target: null }));
  },
  openChat: async () => {
    if (!(await leaveNote())) return;
    get().push({ kind: "chat" });
    set({ activeFilePath: null, content: "", isDirty: false });
  },
  // 界面上的返回、左边缘右滑和 Android 返回键走同一条路：都由 popstate 处理。
  back: () => history.back(),
  backTo: (dir) => {
    const { stack, push } = get();
    const at = stack.slice(0, -1).map((s) => (s.kind === "dir" ? s.path : "")).lastIndexOf(dir);
    // 从搜索等地方直接进来的，没有经过这一层，就当作新打开。
    if (at < 0) return push({ kind: "dir", path: dir });
    ignorePop = true;
    history.go(at + 1 - stack.length);
    set({ stack: stack.slice(0, at + 1), sheet: null, target: null });
  },
  leaveRemote: () => {
    const { stack } = get();
    const keep = stack.filter((s) => !["source", "account", "remote"].includes(s.kind));
    if (keep.length === stack.length) return;
    ignorePop = true;
    history.go(keep.length - stack.length);
    set({ stack: keep });
  },

  openEntry: async ({ path, is_dir }) => {
    if (is_dir) return get().push({ kind: "dir", path });
    await get().openFile(path);
  },

  openFile: async (path) => {
    if (isImageFile(path) && !/\.svg$/i.test(path)) return get().push({ kind: "image", path });
    let content: string;
    try {
      if (!(await leaveNote())) return;
      content = await readFile(path);
    } catch (e) {
      const text = /\.(md|markdown|txt)$/i.test(path) ? `打不开：${reason(e)}` : "这种文件暂时不能在手机上查看";
      return get().showToast(text, "error");
    }
    history.pushState(null, "");
    set((s) => ({
      ...loaded(path, content, s.docKey),
      stack: [...s.stack, { kind: "note", path }],
      sheet: null, target: null,
    }));
    const root = get().workspacePath;
    if (root && isMarkdownFile(path) && inside(path, root)) noteOpened(root, path);
  },

  openSheet: (sheet, target) => set((s) => ({ sheet, target: target === undefined ? s.target : target })),
  closeSheet: () => set({ sheet: null, target: null }),

  setMode: async (mdViewMode) => {
    set({ mdViewMode, sheet: null });
    if (mdViewMode === "readonly") await get().save();
  },

  // 排队执行：自动保存和返回时的保存撞在一起，也不会用旧内容盖掉新内容。
  save: (prompt = false) => {
    window.clearTimeout(saveTimer);
    saving = saving.catch(() => false).then(async () => {
      const path = get().activeFilePath;
      if (!path) return true;
      try {
        // 解锁后改过的加密内容先重新加密，再连同正文一起写进文件。
        const { blocked } = await flushSecretEdits(path, undefined, { prompt });
        if (blocked) get().showToast(`有 ${blocked} 个加密块未能保存：需要先解锁`, "error");
        const { activeFilePath, content, isDirty } = get();
        if (activeFilePath !== path) return true;
        if (isDirty) {
          await writeFile(path, content);
          set((s) => ({
            isDirty: s.activeFilePath === path && s.content !== content,
            treeRev: s.treeRev + 1,
          }));
        }
        return true;
      } catch (e) {
        get().showToast(`保存失败：${reason(e)}`, "error");
        return false;
      }
    });
    return saving;
  },

  capture: async (text, path, append) => {
    if (!text.trim()) return;
    const { text: body, moved } = await placeCaptureImages(text.trim(), append ? dirname(path) : path);
    if (append) {
      // 和合并排队，免得读完之后文件被换掉，又用旧内容写回去。
      await queued(async () => {
        const old = (await readFile(path)).trimEnd();
        await writeFile(path, `${old}${old && "\n\n"}${body}\n`);
      });
    } else {
      await writeFile(await createUnique(path, fileNameFrom(body)), `${body}\n`);
    }
    // 笔记存好了才删，中途出错时草稿里的图还在。
    for (const image of moved) await deletePath(image).catch(() => {});
    set((s) => ({ sheet: null, treeRev: s.treeRev + 1 }));
    get().showToast(append ? `已追加到「${title(path)}」` : `已存到「${placeName(path)}」`, "success");
  },

  renameTarget: async (name) => {
    const from = targetPath();
    const isDir = get().target?.isDir ?? false;
    const next = name.trim();
    if (!from) return;
    checkName(next);
    // 界面上不显示 .md，改名后要保留它；名字里本来就可能有点（“1.2 版”）。
    const ext = isDir ? "" : (/\.[^.]+$/.exec(basename(from))?.[0] ?? "");
    const full = isDir || next.toLowerCase().endsWith(ext.toLowerCase()) ? next : next + ext;
    if (full === basename(from)) return;
    if (!(await get().save())) return;
    const to = await named(renamePath(from, full));
    relocate(from, to);
  },

  moveTarget: async (dir) => {
    const from = targetPath();
    if (!from) return;
    if (dirname(from) === dir) return get().closeSheet();
    if (!(await get().save())) return;
    relocate(from, await named(movePath(from, dir), "那里已经有同名的了"));
    get().showToast(`已移到「${basename(dir)}」`, "success");
  },

  removeTarget: async () => {
    const path = targetPath();
    if (!path) return;
    const { stack } = get();
    await deleteSafely(path);
    set({ sheet: null, target: null });
    await leaveScreens(stack, path);
    get().showToast(`已删除「${title(path)}」`, "success");
  },

  movePicked: async (dir) => {
    // 多选的都在同一层。
    if (get().picked?.some((path) => dirname(path) === dir)) return get().closeSheet();
    if (!(await get().save())) return;
    await eachPicked("移动", `已移到「${basename(dir)}」`, async (from) => {
      relocate(from, await named(movePath(from, dir), "那里已经有同名的了"));
    });
  },

  removePicked: () => eachPicked("删除", "已删除", deleteSafely),

  addFolder: async (dir, name) => {
    checkName(name.trim());
    await named(createFolder(dir, name.trim()));
    set((s) => ({ treeRev: s.treeRev + 1 }));
  },

  addFile: async (dir, name) => {
    checkName(name);
    if (isBinaryName(name)) throw new Error("这里只能新建文本和代码文件");
    const path = await named(createFile(dir, name));
    set((s) => ({ treeRev: s.treeRev + 1 }));
    await get().openFile(path);
  },
}));

const loaded = (path: string, content: string, docKey: number) => ({
  activeFilePath: path,
  content,
  isDirty: false,
  docKey: docKey + 1,
  activeFormats: emptyFormats,
  // 空笔记和空文件直接进入编辑，其余先阅读。
  mdViewMode: (content.trim() ? "readonly" : "live") as MdViewMode,
});

/** 上次停在哪里。中间有哪一层不在了，就停在它的上一层。 */
async function lastStack(book: Book): Promise<{ stack: Screen[]; note: { path: string; content: string } | null }> {
  const stack: Screen[] = [{ kind: "dir", path: book.path }];
  const place = parsePlace(localStorage.getItem(PLACE_KEY));
  // 先忘掉，稳定后再记：要是正好这篇笔记让应用打不开，下次就从首页开始，不会每次都卡住。
  localStorage.removeItem(PLACE_KEY);
  if (place?.book !== book.name) return { stack, note: null };
  for (const { kind, path } of place.steps) {
    const full = `${book.path}/${path}`;
    if (!(await fileStat(full))) break;
    stack.push({ kind, path: full });
  }
  // 只有最上面的笔记要读内容，下面的等返回时再读。
  for (let top = stack[stack.length - 1]; top.kind === "note"; top = stack[stack.length - 1]) {
    try {
      return { stack, note: { path: top.path, content: await readFile(top.path) } };
    } catch {
      stack.pop();
    }
  }
  return { stack, note: null };
}

let remembering = false;
function savePlace() {
  const { workspacePath, stack } = useAppStore.getState();
  if (workspacePath) localStorage.setItem(PLACE_KEY, JSON.stringify(placeOf(workspacePath, basename(workspacePath), stack)));
  else localStorage.removeItem(PLACE_KEY);
}
/** 从现在起，页面一变就记下来：应用在后台被系统结束时，没有机会再存。 */
function rememberPlace() {
  if (remembering) return;
  remembering = true;
  savePlace();
  useAppStore.subscribe((s, old) => { if (s.stack !== old.stack || s.workspacePath !== old.workspacePath) savePlace(); });
}

/** 打开当前页面前往浏览器历史里加了几条。首页不占；还没有笔记本时，欢迎页也不占。 */
const historyDepth = (stack: Screen[]) => stack.length - (stack[0]?.kind === "dir" ? 1 : 0);

/** 左上角有返回箭头，而且没有被面板或弹窗盖住。 */
export function canGoBack() {
  const { stack, sheet, confirm, prompt } = useAppStore.getState();
  return !useAppLockStore.getState().locked && historyDepth(stack) > 0 && !sheet && !confirm && !prompt && !useVaultStore.getState().unlockRequest;
}

/** 要换到另一个笔记本的首页，浏览器历史一起退回去。 */
function dropHistory() {
  const depth = historyDepth(useAppStore.getState().stack);
  if (depth <= 0) return;
  ignorePop = true;
  history.go(-depth);
}

/** 文件或文件夹没有了，退出还停在它里面的页面。 */
async function leaveScreens(stack: Screen[], path: string) {
  const at = stack.findIndex((x) => { const p = screenPath(x); return p !== null && inside(p, path); });
  if (at <= 0) return;
  // 页面已经在这里换好，浏览器历史只需跟着后退，不再当成一次“返回”。
  ignorePop = true;
  history.go(at - stack.length);
  await showTop(stack.slice(0, at));
}

/** 删除文件或文件夹，不管页面停在哪里。 */
async function deleteSafely(path: string) {
  window.clearTimeout(saveTimer);
  // 先断开编辑器，免得自动保存把删掉的文件又写回来。
  const { activeFilePath: open, isDirty } = useAppStore.getState();
  if (open && inside(open, path)) useAppStore.setState({ activeFilePath: null, isDirty: false });
  await saving;
  try {
    await deletePath(path);
  } catch (e) {
    useAppStore.setState({ activeFilePath: open, isDirty });
    throw e;
  }
  if (open && inside(open, path)) useVaultStore.getState().forgetFile(open);
  useAppStore.setState((s) => ({ treeRev: s.treeRev + 1 }));
}

/** 逐个处理多选的那些，一个失败不影响其他的。 */
async function eachPicked(what: string, done: string, run: (path: string) => Promise<void>) {
  const { picked, showToast } = useAppStore.getState();
  if (!picked?.length) return;
  const failed: string[] = [];
  let why = "";
  for (const path of picked) {
    try {
      await run(path);
    } catch (e) {
      failed.push(path);
      why ||= `「${title(path)}」没能${what}：${reason(e)}`;
    }
  }
  useAppStore.setState({ sheet: null, target: null, picked: failed.length ? failed : null });
  if (failed.length) showToast(failed.length > 1 ? `有 ${failed.length} 项没能${what}。${why}` : why, "error");
  else showToast(`${done}，共 ${picked.length} 项`, "success");
}

/* 助手用的。用户可能已经回到笔记里，所以都和存盘排队，也不碰正在编辑的笔记。 */

/** 笔记的最新内容，没存盘的先存盘。 */
export async function readLatest(path: string): Promise<string> {
  if (useAppStore.getState().activeFilePath === path) await useAppStore.getState().save();
  return readFile(path);
}

/** 内容还是 before 时才换成 after；之后又改过的，不覆盖。 */
export const editNote = (path: string, before: string, after: string) => queued(async () => {
  const { activeFilePath, mdViewMode, isDirty } = useAppStore.getState();
  const open = activeFilePath === path;
  if (open && (mdViewMode !== "readonly" || isDirty)) throw new Error("这篇笔记正在编辑，先点“完成”");
  if ((await readFile(path)) !== before) throw new Error("这篇笔记刚刚有了新的修改，没有覆盖");
  await writeFile(path, after);
  useAppStore.setState((s) => ({
    treeRev: s.treeRev + 1,
    ...(open && s.activeFilePath === path && { ...loaded(path, after, s.docKey), mdViewMode: "readonly" as const }),
  }));
});

/** 新建一篇笔记，不打开。返回它的路径。 */
export async function addNote(dir: string, name: string, content: string): Promise<string> {
  checkName(name);
  const path = await named(createFile(dir, isMarkdownFile(name) ? name : `${name}.md`));
  if (content) await writeFile(path, content);
  useAppStore.setState((s) => ({ treeRev: s.treeRev + 1 }));
  return path;
}

/** 删除后留在助手页，下面停在它里面的页面去掉。 */
export async function removeEntry(path: string) {
  await deleteSafely(path);
  const { stack } = useAppStore.getState();
  const kept = stack.filter((s) => { const p = screenPath(s); return p === null || !inside(p, path); });
  if (kept.length === stack.length) return;
  ignorePop = true;
  history.go(kept.length - stack.length);
  useAppStore.setState({ stack: kept });
}

/** 和存盘排队执行，期间不会有自动保存插进来。 */
function queued<T>(run: () => Promise<T>): Promise<T> {
  const job = saving.catch(() => false).then(run);
  saving = job.then(() => true, () => true);
  return job;
}

/**
 * 把拉取到的内容合并进笔记目录。合并会改文件，所以先存盘、和存盘排队；打开着的笔记
 * 被改了就重新读。正在编辑的笔记不替换，留到编辑完再合并。
 */
export async function mergeBook(book: string, message: string): Promise<Merged> {
  const { workspacePath, save } = useAppStore.getState();
  if (workspacePath !== book) return gitMerge(book, message, null);
  if (!(await save())) throw new Error("当前笔记没能存盘，先不合并");
  return queued(async () => {
    const { activeFilePath, mdViewMode, isDirty } = useAppStore.getState();
    const editing = mdViewMode !== "readonly" || isDirty ? activeFilePath : null;
    const merged = await gitMerge(book, message, editing);
    if (merged === "updated" && useAppStore.getState().workspacePath === book) {
      await reopen();
      useAppStore.setState((s) => ({ treeRev: s.treeRev + 1 }));
      // 加密口令可能在别的设备上改过。
      await useVaultStore.getState().refresh(book);
    }
    return merged;
  });
}

/** 合并之后，让打开着的页面和磁盘上的一致。 */
async function reopen() {
  const { activeFilePath, content, stack, showToast } = useAppStore.getState();
  for (const screen of stack) {
    const path = screenPath(screen);
    if (path === null || (await fileStat(path))) continue;
    if (activeFilePath && inside(activeFilePath, path)) useAppStore.setState({ activeFilePath: null, isDirty: false });
    await leaveScreens(stack, path);
    return showToast(`「${title(path)}」已在其他设备上删除或移走`);
  }
  if (!activeFilePath) return;
  const now = await readFile(activeFilePath);
  if (now !== content) useAppStore.setState((s) => ({ ...loaded(activeFilePath, now, s.docKey), mdViewMode: "readonly" }));
}

/** 离开当前笔记前先存盘。存不下时留在原处，不丢内容。 */
async function leaveNote(): Promise<boolean> {
  const { activeFilePath, save } = useAppStore.getState();
  return !activeFilePath || save(true);
}

export const targetPath = (): string | null => {
  const s = useAppStore.getState();
  return s.target?.path ?? s.activeFilePath;
};

/** 显示用的名字：笔记不带扩展名。 */
export const title = (path: string) => basename(path).replace(/\.(md|markdown)$/i, "");

/** 目录相对笔记本的位置，如“工作/会议”；根目录用笔记本的名字。 */
export function placeName(dir: string): string {
  const root = useAppStore.getState().workspacePath ?? "";
  return dir === root ? basename(root) : dir.slice(root.length + 1);
}

async function createUnique(dir: string, name: string): Promise<string> {
  for (let i = 1; ; i++) {
    try {
      // 名字里可能有点（如“1.2 版”），扩展名由这里明确加上。
      return await createFile(dir, `${i === 1 ? name : `${name} ${i}`}.md`);
    } catch (e) {
      if (i > 99 || !/already exists/.test(String(e))) throw e;
    }
  }
}

/** 重命名或移动之后，打开着的页面跟着换成新路径。 */
function relocate(from: string, to: string) {
  const root = useAppStore.getState().workspacePath;
  if (root) {
    openedMoved(root, from, to);
    useChatStore.getState().noteMoved(from.slice(root.length + 1), to.slice(root.length + 1));
    // 分享链接继续对应这篇笔记。
    void invoke("share_moved", { book: root, from, to }).catch((e) => useAppStore.getState().showToast(reason(e), "error"));
  }
  const map = (p: string) => (inside(p, from) ? to + p.slice(from.length) : p);
  useAppStore.setState((s) => {
    const activeFilePath = s.activeFilePath && map(s.activeFilePath);
    return {
      activeFilePath,
      docKey: activeFilePath === s.activeFilePath ? s.docKey : s.docKey + 1,
      stack: s.stack.map((x) => ("path" in x ? { ...x, path: map(x.path) } : x)),
      sheet: null, target: null, treeRev: s.treeRev + 1,
    };
  });
}

// 编辑器里的按钮按 runPanelOpen 显示，和面板保持一致。
useAppStore.subscribe(({ sheet, runPanelOpen }) => {
  if ((sheet === "run") !== runPanelOpen) useAppStore.setState({ runPanelOpen: sheet === "run" });
});

/** 左边缘右滑、Android 返回键和界面上的返回按钮都会到这里。
 *  依次：关面板 → 结束编辑 → 退回上一页。 */
async function onBack() {
  if (ignorePop) return void (ignorePop = false);
  const s = useAppStore.getState();
  const stay = () => history.pushState(null, "");
  if (useAppLockStore.getState().locked) return stay();
  const vault = useVaultStore.getState();
  if (vault.unlockRequest) {
    stay();
    // 恢复码只显示一次，不能误关。
    if (!vault.holdOpen) vault.closeUnlockRequest(false);
    return;
  }
  if (s.confirm) return stay(), useAppStore.setState({ confirm: null });
  if (s.prompt) return stay(), s.closePrompt();
  if (s.sheet) return stay(), s.closeSheet();
  if (s.picked) return stay(), useAppStore.setState({ picked: null });
  const top = s.stack[s.stack.length - 1];
  if (top?.kind === "note" && s.mdViewMode !== "readonly") return stay(), void s.setMode("readonly");
  if (historyDepth(s.stack) < 1) return;
  if (top?.kind === "note" && !(await leaveNote())) return stay();
  await showTop(s.stack.slice(0, -1));
}

/** 换到给定的页面栈。从笔记里的链接点开另一篇后返回，要重新读前一篇。 */
async function showTop(stack: Screen[]) {
  const top = stack[stack.length - 1];
  if (top?.kind === "note") {
    try {
      const content = await readFile(top.path);
      return useAppStore.setState((s) => ({ ...loaded(top.path, content, s.docKey), stack }));
    } catch (e) {
      useAppStore.getState().showToast(`打不开：${reason(e)}`, "error");
      stack = stack.slice(0, -1);
      history.back();
      ignorePop = true;
    }
  }
  useAppStore.setState({ stack, activeFilePath: null, content: "", isDirty: false });
}

export function listenForLeaving() {
  window.addEventListener("popstate", () => void onBack());
  // 离开应用或锁屏：存盘并上锁。
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") return;
    if (useAppStore.getState().ready) rememberPlace();
    void useAppStore.getState().save().then((ok) => {
      if (ok) return useVaultStore.getState().lock();
    });
  });
}
