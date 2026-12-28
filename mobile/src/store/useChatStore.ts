// 和笔记助手的对话。工具调用的循环在 lib/ai/client.ts（和电脑版相同），
// 这里负责执行工具、让用户确认改动，以及保存对话。

import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { abortable } from "../lib/ai/cancellation";
import { runChat } from "../lib/ai/client";
import { componentGuide, isGuideTopic } from "../lib/ai/componentGuide";
import { loadModels, saveModels } from "../lib/ai/config";
import { firstModelSelection, resolveModelSelection } from "../lib/ai/modelSelection";
import { computeLineDiff, editedText, notePath, type DiffView } from "../lib/ai/noteEdit";
import { systemPrompt, TOOL_DEFS } from "../lib/ai/tools";
import type { AiModel, ChatMsg, ToolCall } from "../lib/ai/types";
import { createFolder, fileStat, pathIsDir, searchNotes } from "../lib/fs";
import { addNote, editNote, inside, readLatest, removeEntry, useAppStore } from "./useAppStore";
import { useSettingsStore } from "./useSettingsStore";

/** pending：等用户决定；stopped：还没做完就停了。 */
export type ToolStatus = "running" | "pending" | "done" | "refused" | "undone" | "stopped" | "failed";
export interface ToolItem {
  id: string;
  kind: "tool";
  tool: "read" | "edit" | "create" | "delete" | "search" | "guide";
  status: ToolStatus;
  /** 笔记的相对路径，或者搜索的词。 */
  about: string;
  diff?: DiffView;
  /** 搜到几条。 */
  hits?: number;
  error?: string;
}
export type ChatItem = { id: string; kind: "user" | "assistant" | "error"; text: string } | ToolItem;

export interface Chat {
  id: string;
  /** 笔记本的名字。对话只在自己的笔记本里显示。 */
  book: string;
  title: string;
  at: number;
  /** 附带的笔记，相对笔记本的路径。 */
  note: string | null;
  items: ChatItem[];
  /** 发给模型的完整内容。 */
  history: ChatMsg[];
}

interface ChatState {
  models: AiModel[] | null;
  chats: Chat[];
  current: string | null;
  /** 正在回答的对话。 */
  running: string[];
  /** 打开助手页。note 是从哪篇笔记进来的；这篇之前聊过就接着聊。 */
  open: (note: string | null) => Promise<void>;
  start: (note: string | null) => void;
  show: (id: string) => void;
  remove: (id: string) => void;
  dropNote: () => void;
  send: (text: string) => Promise<void>;
  retry: () => Promise<void>;
  stop: (id: string) => void;
  decide: (item: string, yes: boolean) => void;
  undo: (item: string) => Promise<void>;
  setModels: (models: AiModel[]) => Promise<void>;
  bookRenamed: (from: string, to: string) => void;
  bookRemoved: (name: string) => void;
  /** 当前笔记本里的笔记或文件夹改了位置，都是相对路径。 */
  noteMoved: (from: string, to: string) => void;
}

const KEEP = 50;
const say = (e: unknown) => (e instanceof Error ? e.message : String(e));
const toast = (e: unknown) => useAppStore.getState().showToast(say(e), "error");
const bookName = () => { const { books, workspacePath } = useAppStore.getState(); return books.find((b) => b.path === workspacePath)?.name ?? ""; };

/** 等用户点“写入”或“不改”。 */
const waiting = new Map<string, (yes: boolean) => void>();
/** 改之前和之后的内容，撤销用。只在内存里，应用重开后不能再撤销。 */
const undoable = new Map<string, { before: string; after: string }>();
const aborts = new Map<string, AbortController>();
export const canUndo = (item: string) => undoable.has(item);

/** 服务器返回的错误换成看得懂的话，保留原来的说明。 */
function explain(e: unknown): string {
  const text = say(e);
  const [, code, body] = /^HTTP (\d+): ([\s\S]*)$/.exec(text) ?? [];
  if (!code) return text;
  let detail = body;
  try {
    const { error, message } = JSON.parse(body);
    detail = error?.message ?? (typeof error === "string" ? error : message) ?? body;
  } catch { /* 不是 JSON，原样显示 */ }
  const why: Record<string, string> = { 401: "密钥不对", 403: "没有权限", 404: "找不到这个模型，检查接口地址和模型编号", 429: "请求太频繁，或者额度用完了" };
  return `${why[code] ?? `模型服务出错了（${code}）`}\n${detail.slice(0, 300)}`.trim();
}

/** 上次没做完的，重开应用后不会再继续。 */
function restore(value: unknown): Chat[] {
  const c = value as Partial<Chat> | null;
  if (typeof c?.id !== "string" || typeof c.book !== "string" || !Array.isArray(c.items) || !Array.isArray(c.history)) return [];
  const items = c.items.map((i) => (i.kind === "tool" && (i.status === "running" || i.status === "pending") ? { ...i, status: "stopped" as const } : i));
  return [{ id: c.id, book: c.book, title: c.title ?? "", at: c.at ?? 0, note: c.note ?? null, items, history: c.history }];
}

export const useChatStore = create<ChatState>((set, get) => {
  const find = (id: string) => get().chats.find((c) => c.id === id);
  const patch = (id: string, change: (chat: Chat) => Partial<Chat>) =>
    set((s) => ({ chats: s.chats.map((c) => (c.id === id ? { ...c, ...change(c) } : c)) }));
  const persist = (id: string) => {
    const chat = find(id);
    if (chat?.items.length) void invoke("chat_save", { id, chat }).catch(toast);
  };
  const add = (id: string, item: ChatItem) => patch(id, (c) => ({ items: [...c.items, item] }));
  const update = (id: string, item: string, part: Partial<ToolItem>) => {
    patch(id, (c) => ({ items: c.items.map((i) => (i.id === item && i.kind === "tool" ? { ...i, ...part } : i)) }));
    persist(id);
  };
  const forget = (gone: (chat: Chat) => boolean) => {
    const ids = get().chats.filter(gone).map((c) => c.id);
    for (const id of ids) {
      get().stop(id);
      void invoke("chat_delete", { id }).catch(toast);
    }
    set((s) => ({ chats: s.chats.filter((c) => !ids.includes(c.id)), current: s.current && ids.includes(s.current) ? null : s.current }));
  };

  /** 执行一个工具，返回给模型看的结果。 */
  const runTool = async (chatId: string, call: ToolCall, signal: AbortSignal): Promise<string> => {
    const chat = find(chatId)!;
    const root = useAppStore.getState().books.find((b) => b.name === chat.book)?.path;
    if (!root) return "错误：笔记本已经不在了";
    const { name, args } = call;
    const word = (key: string) => (typeof args[key] === "string" ? (args[key] as string).trim() : "");
    const kind = ({ read_note: "read", edit_note: "edit", write_note: "edit", create_note: "create", delete_note: "delete", search_notes: "search", component_guide: "guide" } as const)[name];
    if (!kind) return `错误：没有 ${name} 这个工具`;

    const id = crypto.randomUUID();
    const about = kind === "search" ? word("query") : kind === "create" ? [word("dir"), word("name")].filter(Boolean).join("/") : word("path") || chat.note || "";
    add(chatId, { id, kind: "tool", tool: kind, status: "running", about });
    const ask = async (part: Partial<ToolItem> = {}) => {
      update(chatId, id, { ...part, status: "pending" });
      try {
        return await abortable(signal, () => new Promise<boolean>((resolve) => waiting.set(id, resolve)));
      } finally {
        waiting.delete(id);
      }
    };
    const relative = (path: string) => path.slice(root.length + 1);
    const refused = () => (update(chatId, id, { status: "refused" }), "用户没有同意，什么都没改。");

    try {
      if (kind === "guide") {
        const topic = word("topic");
        update(chatId, id, { status: "done" });
        return componentGuide(isGuideTopic(topic) ? topic : "overview");
      }
      if (kind === "search") {
        if (!about) throw new Error("search_notes 需要 query");
        const hits = await searchNotes(root, about, signal);
        update(chatId, id, { status: "done", hits: hits.length });
        return JSON.stringify({ query: about, hits: hits.map((h) => ({ path: relative(h.path), line: h.line, snippet: h.snippet })) });
      }
      if (kind === "create") {
        const dir = word("dir") ? notePath(root, word("dir")) : root;
        if (!(await fileStat(dir))) await createFolder(root, relative(dir));
        const path = await addNote(dir, word("name"), typeof args.content === "string" ? args.content : "");
        update(chatId, id, { status: "done", about: relative(path) });
        return `已新建：${relative(path)}`;
      }

      if (!about) throw new Error("用户没有附带笔记，请给出 path");
      const path = notePath(root, about);
      if (path === root) throw new Error("不能对整个笔记本这样做");
      if (!(await fileStat(path))) throw new Error(`找不到「${about}」，先用 search_notes 确认路径`);
      update(chatId, id, { about: relative(path) });
      if (kind === "delete") {
        // 删除不能撤销，设成“直接改”也要问。
        if (!(await ask())) return refused();
        await removeEntry(path);
        update(chatId, id, { status: "done" });
        return `用户已同意，删除了 ${relative(path)}`;
      }
      if (await pathIsDir(path)) throw new Error(`「${about}」是文件夹`);
      const before = await readLatest(path);
      if (kind === "read") {
        update(chatId, id, { status: "done" });
        return JSON.stringify({ path: relative(path), content: before });
      }
      const after = editedText(name, args, before);
      const diff = computeLineDiff(before, after);
      if (useSettingsStore.getState().askEdit ? !(await ask({ diff })) : signal.aborted) return refused();
      await editNote(path, before, after);
      undoable.set(id, { before, after });
      update(chatId, id, { status: "done", diff });
      return "已写进笔记。";
    } catch (e) {
      if (signal.aborted) throw e;
      update(chatId, id, { status: "failed", error: say(e) });
      return `错误：${say(e)}`;
    }
  };

  /** 从现在的内容开始，让模型回答一轮。 */
  const answer = async (id: string) => {
    const chat = find(id);
    if (!chat || get().running.includes(id)) return;
    const { aiModel, thinking } = useSettingsStore.getState();
    const models = get().models ?? [];
    const model = resolveModelSelection(models, aiModel) ?? resolveModelSelection(models, firstModelSelection(models));
    if (!model) return void useAppStore.getState().push({ kind: "models" });
    const abort = new AbortController();
    aborts.set(id, abort);
    set((s) => ({ running: [...s.running, id] }));
    const history = [...chat.history];
    /** 正在一段段写出来的回答；调用工具后另起一段。 */
    let writing: string | null = null;
    try {
      await runChat(model, history, TOOL_DEFS, systemPrompt(chat.book, chat.note), { thinkingLevel: thinking, signal: abort.signal }, {
        onTextDelta: (text) => {
          if (!writing) {
            writing = crypto.randomUUID();
            add(id, { id: writing, kind: "assistant", text: "" });
          }
          patch(id, (c) => ({ items: c.items.map((i) => (i.id === writing && i.kind === "assistant" ? { ...i, text: i.text + text } : i)) }));
        },
        onTextDone: () => { writing = null; persist(id); },
        onToolCall: (call) => { writing = null; return runTool(id, call, abort.signal); },
      });
    } catch (e) {
      if (!abort.signal.aborted) add(id, { id: crypto.randomUUID(), kind: "error", text: explain(e) });
    }
    aborts.delete(id);
    set((s) => ({ running: s.running.filter((r) => r !== id) }));
    patch(id, () => ({ history, at: Date.now() }));
    persist(id);
  };

  let reading: Promise<void> | null = null;
  const hydrate = () => reading ??= (async () => {
    const [saved, models] = await Promise.all([invoke<unknown[]>("chats_load"), loadModels()]);
    const chats = saved.flatMap(restore).sort((a, b) => b.at - a.at);
    set({ models, chats: chats.slice(0, KEEP) });
    for (const { id } of chats.slice(KEEP)) void invoke("chat_delete", { id }).catch(() => {});
  })().catch((e) => { reading = null; throw e; });

  return {
    models: null, chats: [], current: null, running: [],

    open: async (note) => {
      await hydrate();
      const book = bookName();
      const last = get().chats.filter((c) => c.book === book && c.note === note).sort((a, b) => b.at - a.at)[0];
      if (last) set({ current: last.id });
      else get().start(note);
      await useAppStore.getState().openChat();
    },
    start: (note) => {
      const chat: Chat = { id: crypto.randomUUID(), book: bookName(), title: "", at: Date.now(), note, items: [], history: [] };
      // 没说过话的不留。
      set((s) => ({ chats: [chat, ...s.chats.filter((c) => c.items.length)], current: chat.id }));
    },
    show: (id) => set({ current: id }),
    remove: (id) => {
      const { current } = get();
      forget((c) => c.id === id);
      if (current === id) get().start(null);
    },
    dropNote: () => { const { current } = get(); if (current) patch(current, () => ({ note: null })); },

    send: async (text) => {
      const { current, running } = get();
      const body = text.trim();
      if (!current || !body || running.includes(current)) return;
      patch(current, (c) => ({
        title: c.title || [...body.replace(/\s+/g, " ")].slice(0, 24).join(""), at: Date.now(),
        items: [...c.items, { id: crypto.randomUUID(), kind: "user", text: body }],
        history: [...c.history, { role: "user", content: body }],
      }));
      persist(current);
      const old = get().chats.filter((c) => !get().running.includes(c.id) && c.id !== current).sort((a, b) => b.at - a.at).slice(KEEP - 1);
      if (old.length) forget((c) => old.includes(c));
      await answer(current);
    },
    retry: async () => {
      const { current } = get();
      if (!current) return;
      patch(current, (c) => ({ items: c.items.filter((i, n) => !(n === c.items.length - 1 && i.kind === "error")) }));
      await answer(current);
    },
    stop: (id) => {
      aborts.get(id)?.abort();
      patch(id, (c) => ({ items: c.items.map((i) => (i.kind === "tool" && (i.status === "running" || i.status === "pending") ? { ...i, status: "stopped" } : i)) }));
    },
    decide: (item, yes) => waiting.get(item)?.(yes),
    undo: async (item) => {
      const edit = undoable.get(item);
      const chat = get().chats.find((c) => c.items.some((i) => i.id === item));
      const tool = chat?.items.find((i): i is ToolItem => i.id === item && i.kind === "tool");
      if (!edit || !chat || !tool) return;
      try {
        // about 会跟着笔记改名。
        await editNote(`${useAppStore.getState().workspacePath}/${tool.about}`, edit.after, edit.before);
        undoable.delete(item);
        update(chat.id, item, { status: "undone" });
      } catch (e) {
        toast(`没有撤销：${say(e)}`);
      }
    },
    setModels: async (models) => {
      await saveModels(models);
      set({ models });
    },
    bookRenamed: (from, to) => void hydrate().then(() => {
      const mine = get().chats.filter((c) => c.book === from).map((c) => c.id);
      set((s) => ({ chats: s.chats.map((c) => (mine.includes(c.id) ? { ...c, book: to } : c)) }));
      mine.forEach(persist);
    }, toast),
    noteMoved: (from, to) => void hydrate().then(() => {
      const book = bookName();
      const map = (path: string) => (inside(path, from) ? to + path.slice(from.length) : path);
      const moved: string[] = [];
      set((s) => ({
        chats: s.chats.map((c) => {
          const has = (path: string | null) => path !== null && inside(path, from);
          const mine = (i: ChatItem): i is ToolItem => i.kind === "tool" && i.tool !== "search" && has(i.about);
          if (c.book !== book || !(has(c.note) || c.items.some(mine))) return c;
          moved.push(c.id);
          return { ...c, note: c.note && map(c.note), items: c.items.map((i) => (mine(i) ? { ...i, about: map(i.about) } : i)) };
        }),
      }));
      moved.forEach(persist);
    }, toast),
    bookRemoved: (name) => void hydrate().then(() => forget((c) => c.book === name), toast),
  };
});

/** 换了笔记本，正在进行的回答就停下，不会改到看不见的笔记。 */
export const listenForBook = () => useAppStore.subscribe((s, before) => {
  if (s.workspacePath !== before.workspacePath) for (const id of useChatStore.getState().running) useChatStore.getState().stop(id);
});
