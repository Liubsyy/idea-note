// 同步的过程和状态。只在用户点了之后才同步，平时只查本机有哪些修改，不联网。
// 每个笔记本各记各的，切换笔记本不影响正在进行的同步。

import { create } from "zustand";
import { gitCommit, gitFetch, gitPush, gitStatus, syncMessage, type GitStatus } from "../lib/git";
import { mergeBook, useAppStore } from "./useAppStore";
import { useAccountStore } from "./useAccountStore";

export interface BookSync {
  status: GitStatus | null;
  /** 正在做的事；空闲时是空的。 */
  phase: string;
  /** 上次同步失败的原因。 */
  error: string;
}

interface SyncState {
  books: Record<string, BookSync>;
  refresh: (book: string) => Promise<GitStatus | null>;
  sync: (book: string) => Promise<void>;
}

const idle: BookSync = { status: null, phase: "", error: "" };
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

const running = new Map<string, Promise<void>>();

export const useSyncStore = create<SyncState>((set, get) => {
  const patch = (book: string, part: Partial<BookSync>) =>
    set((s) => ({ books: { ...s.books, [book]: { ...(s.books[book] ?? idle), ...part } } }));

  const run = async (book: string) => {
    const say = (message: string, kind?: "success" | "error") => {
      if (useAppStore.getState().workspacePath === book) useAppStore.getState().showToast(message, kind);
    };
    patch(book, { phase: "正在提交本机修改", error: "" });
    try {
      if (useAppStore.getState().workspacePath === book && !(await useAppStore.getState().save()))
        throw new Error("当前笔记没能存盘");
      await gitCommit(book, syncMessage());
      // 推送时发现别的设备刚推送过，就重新拉取再来一次。
      for (let round = 1; ; round++) {
        patch(book, { phase: "正在拉取并合并" });
        await gitFetch(book);
        if ((await mergeBook(book, syncMessage())) === "deferred") {
          say("远端也改了正在编辑的笔记，编辑完再同步一次");
          break;
        }
        patch(book, { phase: "正在推送" });
        const pushed = await gitPush(book);
        if (pushed === "rejected") {
          if (round < 3) continue;
          throw new Error("其他设备正在同步，稍后再试");
        }
        const status = await get().refresh(book);
        if (status?.conflicts) say(`${status.conflicts} 篇有冲突，选完后才会推送`);
        // 合并时可能刚提示过“某篇已在其他设备上删除”，不要盖掉。
        else if (!useAppStore.getState().toast) say("同步成功", "success");
        break;
      }
    } catch (e) {
      patch(book, { error: reason(e) });
      say(reason(e), "error");
      // 登录可能已经失效，同步页要换成“登录”。
      void useAccountStore.getState().load();
    } finally {
      patch(book, { phase: "" });
      await get().refresh(book);
    }
  };

  return {
    books: {},
    refresh: async (book) => {
      try {
        const status = await gitStatus(book);
        patch(book, { status });
        return status;
      } catch (e) {
        patch(book, { error: reason(e) });
        return null;
      }
    },
    sync: (book) => {
      const now = running.get(book);
      if (now) return now;
      const job = run(book).finally(() => running.delete(book));
      running.set(book, job);
      return job;
    },
  };
});

export const useBookSync = (book: string | null): BookSync =>
  useSyncStore((s) => (book && s.books[book]) || idle);

/** 首页和同步页的一句话状态。 */
export function syncLine({ status, phase, error }: BookSync, when: (ms: number) => string): { text: string; tone: string } {
  if (!status) return { text: "", tone: "" };
  if (!status.remote) return { text: "只存在这台手机上", tone: "" };
  if (phase) return { text: phase, tone: "accent" };
  if (status.conflicts) return { text: `${status.conflicts} 篇有冲突待处理`, tone: "warn" };
  if (error) return { text: `没有同步：${error}`, tone: "warn" };
  if (status.total) return { text: `${status.total} 处修改待同步`, tone: "accent" };
  if (status.unpushed) return { text: "有修改待同步", tone: "accent" };
  return { text: status.last_sync ? `已同步，${when(status.last_sync)}` : "已同步", tone: "ok" };
}

/** 打开笔记本、回到应用、笔记变了时，更新“有几处修改待同步”。 */
export function listenForChanges() {
  let timer: number | undefined;
  const refresh = (book: string) => void useSyncStore.getState().refresh(book);
  useAppStore.subscribe((s, before) => {
    if (s.books !== before.books) forgetMissing(s.books.map((b) => b.path));
    const book = s.workspacePath;
    if (!book) return;
    if (book !== before.workspacePath) return refresh(book);
    if (s.treeRev !== before.treeRev) {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => refresh(book), 300);
    }
  });
  document.addEventListener("visibilitychange", () => {
    const book = useAppStore.getState().workspacePath;
    if (book && document.visibilityState === "visible") refresh(book);
  });
}

/** 删掉的笔记本不留状态，免得以后在同一个位置克隆时看到旧的。 */
function forgetMissing(paths: string[]) {
  const { books } = useSyncStore.getState();
  const kept = Object.entries(books).filter(([path]) => paths.includes(path));
  if (kept.length < Object.keys(books).length) useSyncStore.setState({ books: Object.fromEntries(kept) });
}
