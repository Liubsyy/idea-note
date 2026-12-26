// 移动端的应用状态。编辑器（拷贝自电脑版）通过这里的字段知道当前是哪篇笔记、
// 内容和模式；字段名和含义与电脑版一致，编辑器那边不用改。

import { create } from "zustand";
import { relinkCaptureImages } from "../lib/attachments";
import { emptyFormats, type ActiveFormats } from "../lib/codemirror/activeFormats";
import { defaultCodeRunConfig, type CodeRunConfig } from "../lib/codeRun/runners";
import { flushSecretEdits } from "../lib/crypto/secretEdits";
import {
  basename, createBook, createFile, createFolder, deletePath, dirname, isMarkdownFile, isImageFile,
  listBooks, movePath, readFile, renamePath, writeFile, type Book, type Entry,
} from "../lib/fs";
import { useVaultStore } from "./useVaultStore";

export type MdViewMode = "live" | "source" | "readonly";
export type AttachmentLocation = "relative" | "project" | "absolute";

/** 手机版没有“未保存的草稿”：随手记一保存就是文件。保留判断供编辑器使用。 */
export const isDraftPath = (p: string | null | undefined): p is string => !!p && p.startsWith("untitled://");

/** 和电脑版的 PromptRequest 相同。 */
export interface PromptRequest {
  title: string;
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

export type Screen =
  | { kind: "dir"; path: string }
  | { kind: "note"; path: string }
  | { kind: "image"; path: string }
  | { kind: "search" };

export type Sheet =
  | "books" | "newBook" | "capture" | "outline" | "more" | "move" | "remove" | "selection";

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
  imageLocation: AttachmentLocation;
  imageDir: string;
  attachmentLocation: AttachmentLocation;
  attachmentDir: string;
  setContent: (content: string) => void;
  setActiveFormats: (formats: ActiveFormats) => void;
  openFile: (path: string) => Promise<void>;
  showToast: (message: string, kind?: Toast["kind"]) => void;
  prompt: PromptRequest | null;
  openPrompt: (request: PromptRequest) => void;
  closePrompt: () => void;

  /* 移动端界面 */
  ready: boolean;
  books: Book[];
  stack: Screen[];
  sheet: Sheet | null;
  /** “更多”“移到”“删除”作用的对象；为空时是当前笔记。 */
  target: { path: string; isDir: boolean } | null;
  toast: Toast | null;
  /** 目录内容变了，列表要重读。 */
  treeRev: number;

  init: () => Promise<void>;
  openBook: (book: Book) => Promise<void>;
  newBook: (name: string) => Promise<void>;
  push: (screen: Screen) => void;
  back: () => void;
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
  addFolder: (dir: string, name: string) => Promise<void>;
}

const LAST_BOOK_KEY = "idea-note-mobile:last-book";
const AUTOSAVE_MS = 800;
let saveTimer: number | undefined;
let toastTimer: number | undefined;
let saving: Promise<boolean> = Promise.resolve(true);
let ignorePop = false;

const screenPath = (s: Screen) => (s.kind === "search" ? null : s.path);
const inside = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);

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
  // 手机上不启动 python、node 等进程；enabled 关掉后，代码块不显示运行按钮，
  // 电脑保存的结果照常显示。
  codeRunConfig: { ...defaultCodeRunConfig(), enabled: false },
  vaultRotationBusy: false,
  runPanelOpen: false,
  toggleRunPanel: () => {},
  // 与电脑版的默认目录一致，两端插入的图片放在同一处。
  imageLocation: "project",
  imageDir: "assets/images",
  attachmentLocation: "project",
  attachmentDir: "assets/files",
  prompt: null,

  ready: false,
  books: [],
  stack: [],
  sheet: null,
  target: null,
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
    if (book) await get().openBook(book);
    set({ ready: true });
  },

  openBook: async (book) => {
    if (!(await leaveNote())) return;
    // 换笔记本就上锁，密钥不跨笔记本保留。
    if (get().workspacePath && get().workspacePath !== book.path) await useVaultStore.getState().lock();
    // 只记名字：应用更新后，iOS 上的绝对路径会变。
    localStorage.setItem(LAST_BOOK_KEY, book.name);
    set((s) => ({
      workspacePath: book.path,
      stack: [{ kind: "dir", path: book.path }],
      sheet: null, target: null, activeFilePath: null, content: "", treeRev: s.treeRev + 1,
    }));
    await useVaultStore.getState().refresh(book.path);
  },

  newBook: async (name) => {
    const book = await createBook(name);
    set({ books: await listBooks() });
    await get().openBook(book);
  },

  push: (screen) => {
    history.pushState(null, "");
    set((s) => ({ stack: [...s.stack, screen], sheet: null, target: null }));
  },
  // 界面上的返回和系统的返回手势走同一条路：都由 popstate 处理。
  back: () => history.back(),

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
    const body = relinkCaptureImages(text.trim(), append ? dirname(path) : path);
    if (!body) return;
    if (append) {
      const old = (await readFile(path)).trimEnd();
      await writeFile(path, `${old}${old && "\n\n"}${body}\n`);
    } else {
      await writeFile(await createUnique(path, fileNameFrom(body)), `${body}\n`);
    }
    set((s) => ({ sheet: null, treeRev: s.treeRev + 1 }));
    get().showToast(append ? `已追加到「${title(path)}」` : `已存到「${placeName(path)}」`, "success");
  },

  renameTarget: async (name) => {
    const from = targetPath();
    const isDir = get().target?.isDir ?? false;
    const next = name.trim();
    if (!from) return;
    if (!next || next.startsWith(".") || /[\\/:]/.test(next)) throw new Error("名字不能为空，不能以点开头，也不能包含 / \\ :");
    // 界面上不显示 .md，改名后要保留它；名字里本来就可能有点（“1.2 版”）。
    const ext = isDir ? "" : (/\.[^.]+$/.exec(basename(from))?.[0] ?? "");
    const full = isDir || next.toLowerCase().endsWith(ext.toLowerCase()) ? next : next + ext;
    if (full === basename(from)) return;
    if (!(await get().save())) return;
    const to = await renamePath(from, full);
    relocate(from, to);
  },

  moveTarget: async (dir) => {
    const from = targetPath();
    if (!from) return;
    if (dirname(from) === dir) return get().closeSheet();
    if (!(await get().save())) return;
    relocate(from, await movePath(from, dir));
    get().showToast(`已移到「${basename(dir)}」`, "success");
  },

  removeTarget: async () => {
    const path = targetPath();
    if (!path) return;
    window.clearTimeout(saveTimer);
    // 先断开编辑器，免得自动保存把删掉的文件又写回来。
    const { activeFilePath: open, isDirty, stack } = get();
    if (open && inside(open, path)) set({ activeFilePath: null, isDirty: false });
    await saving;
    try {
      await deletePath(path);
    } catch (e) {
      set({ activeFilePath: open, isDirty });
      throw e;
    }
    if (open && inside(open, path)) useVaultStore.getState().forgetFile(open);
    const at = stack.findIndex((x) => { const p = screenPath(x); return p !== null && inside(p, path); });
    set((s) => ({ sheet: null, target: null, treeRev: s.treeRev + 1 }));
    if (at > 0) {
      // 页面已经在这里换好，浏览器历史只需跟着后退，不再当成一次“返回”。
      ignorePop = true;
      history.go(at - stack.length);
      await showTop(stack.slice(0, at));
    }
    get().showToast(`已删除「${title(path)}」`, "success");
  },

  addFolder: async (dir, name) => {
    await createFolder(dir, name.trim());
    set((s) => ({ treeRev: s.treeRev + 1 }));
  },
}));

const loaded = (path: string, content: string, docKey: number) => ({
  activeFilePath: path,
  content,
  isDirty: false,
  docKey: docKey + 1,
  activeFormats: emptyFormats,
  // 空笔记直接进入编辑，其余先阅读。
  mdViewMode: (content.trim() || !isMarkdownFile(path) ? "readonly" : "live") as MdViewMode,
});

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
  const map = (p: string) => (inside(p, from) ? to + p.slice(from.length) : p);
  useAppStore.setState((s) => {
    const activeFilePath = s.activeFilePath && map(s.activeFilePath);
    return {
      activeFilePath,
      docKey: activeFilePath === s.activeFilePath ? s.docKey : s.docKey + 1,
      stack: s.stack.map((x) => (x.kind === "search" ? x : { ...x, path: map(x.path) })),
      sheet: null, target: null, treeRev: s.treeRev + 1,
    };
  });
}

/** 系统返回手势、Android 返回键和界面上的返回按钮都会到这里。
 *  依次：关面板 → 结束编辑 → 退回上一页。 */
async function onBack() {
  if (ignorePop) return void (ignorePop = false);
  const s = useAppStore.getState();
  const stay = () => history.pushState(null, "");
  const vault = useVaultStore.getState();
  if (vault.unlockRequest) {
    stay();
    // 首次设置口令时会显示恢复码，不能误关。
    if (vault.unlockRequest.mode !== "init") vault.closeUnlockRequest(false);
    return;
  }
  if (s.prompt) return stay(), s.closePrompt();
  if (s.sheet) return stay(), s.closeSheet();
  const top = s.stack[s.stack.length - 1];
  if (top?.kind === "note" && s.mdViewMode !== "readonly") return stay(), void s.setMode("readonly");
  if (s.stack.length <= 1) return;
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
    void useAppStore.getState().save().then((ok) => {
      if (ok) return useVaultStore.getState().lock();
    });
  });
}
