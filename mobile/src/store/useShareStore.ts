// 分享服务和分享记录。发布时关掉面板也会继续，结果用提示告诉用户。

import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { checkService, listShares, publishShare, revokeShare, type PreparedShare, type RemoteShare, type Service } from "../lib/share/client";
import { checkedKey, serviceUrl } from "../lib/share/service";
import { useAppStore } from "./useAppStore";
import { useSyncStore } from "./useSyncStore";

export type ShareKind = "note" | "folder";
type Binding = { id: string; service: string; kind?: ShareKind };

interface ShareState {
  /** 还没读出来时是 null；没有配置时 url 或 key 是空的。 */
  service: Service | null;
  /** 当前笔记本：相对路径 → 分享。 */
  bindings: Record<string, Binding>;
  /** 服务器上我发布的全部分享，新的在前。没有取到时是 null。 */
  shares: RemoteShare[] | null;
  /** 正在发布或取消的笔记、分享。 */
  busy: string[];
  /** 重新读取设置、记录，再向服务器取列表。 */
  load: () => Promise<void>;
  save: (service: Service) => Promise<void>;
  publish: (path: string, kind: ShareKind, prepared: PreparedShare, title: string, expiresAt: number | null, approved: ReadonlySet<string>) => Promise<void>;
  revoke: (share: RemoteShare) => Promise<void>;
}

/** 笔记本自己记作 "."，和电脑版相同。 */
const within = (book: string, path: string) => path.slice(book.length + 1) || ".";

export const useShareStore = create<ShareState>((set, get) => {
  const during = async (name: string, run: () => Promise<void>) => {
    set((s) => ({ busy: [...s.busy, name] }));
    try {
      await run();
    } finally {
      set((s) => ({ busy: s.busy.filter((b) => b !== name) }));
    }
  };
  const read = async () => {
    const book = useAppStore.getState().workspacePath;
    const { url, key, shares } = await invoke<{ url: string; key: string; shares: Record<string, Binding> }>("share_load", { book });
    set({ service: { url, key }, bindings: shares });
    return { url, key };
  };
  const list = async (service: Service) => {
    const shares = await listShares(service);
    set({ shares: shares.sort((a, b) => b.updatedAt - a.updatedAt) });
  };

  return {
    service: null, bindings: {}, shares: null, busy: [],

    load: async () => {
      const service = await read();
      if (service.url && service.key) await list(service);
      else set({ shares: null });
    },

    save: async ({ url, key }) => {
      const service = url.trim() || key.trim() ? { url: serviceUrl(url), key: checkedKey(key) } : { url: "", key: "" };
      // 填错了当场就知道，不会等到发布时才发现。
      if (service.url) await checkService(service);
      await invoke("share_save", service);
      set({ service, shares: null });
      if (service.url) await list(service);
    },

    publish: (path, kind, prepared, title, expiresAt, approved) => during(path, async () => {
      const book = useAppStore.getState().workspacePath;
      const { service } = get();
      if (!book || !service) return;
      const before = shareOf(get(), path, kind);
      const share = await publishShare(service, prepared, title, expiresAt, before?.status === "active" ? before : null, approved);
      await invoke("share_bind", { book, path, id: share.id, service: serviceUrl(service.url), kind });
      void useSyncStore.getState().refresh(book);
      set((s) => ({
        bindings: useAppStore.getState().workspacePath === book ? { ...s.bindings, [within(book, path)]: { id: share.id, service: serviceUrl(service.url), kind } } : s.bindings,
      }));
      await list(service);
    }),

    revoke: (share) => during(share.id, async () => {
      const { service } = get();
      if (!service) return;
      await revokeShare(service, share.id);
      await list(service);
    }),
  };
});

/** 这篇笔记或文件夹现在对应的分享。换过服务的不算。 */
export function shareOf({ bindings, shares, service }: Pick<ShareState, "bindings" | "shares" | "service">, path: string, kind: ShareKind): RemoteShare | null {
  const book = useAppStore.getState().workspacePath ?? "";
  const binding = bindings[within(book, path)];
  if (!binding || (binding.kind ?? "note") !== kind || !service?.url || binding.service !== service.url) return null;
  return shares?.find((s) => s.id === binding.id) ?? null;
}
