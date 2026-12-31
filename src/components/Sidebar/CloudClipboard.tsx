import { tr } from "../../i18n/core";
import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Clipboard } from "../../../share-service/clipboard/Clipboard";
import { loadShareConfig, serviceUrl, watchShareConfig } from "../../lib/share/client";
import { fetch } from "../../lib/ai/http";
import { copyText } from "../../lib/clipboard";
import { writeBinaryFile } from "../../lib/fs";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Pin, X } from "lucide-react";
import { useLanguage } from "../../i18n/react";
import {
  clipboardPinned, setClipboardPin, CLIPBOARD_REOPEN, insertFromClipboard,
} from "../../lib/clipboardWindow";

async function connect() {
  const { url, key } = await loadShareConfig();
  if (!url || !key) throw Error(tr("请先在设置中配置分享服务"));
  return { url: serviceUrl(url) + "/api/v1/clipboard", key: key.trim() };
}

export function CloudClipboard() {
  useLanguage();
  const [revision, setRevision] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const [pinned, setPinned] = useState(clipboardPinned);
  const pinLabel = pinned ? tr("取消固定") : tr("固定浮窗");

  useEffect(() => {
    const win = getCurrentWebviewWindow();
    const stop = watchShareConfig(() => setRevision(n => n + 1));
    const focusInput = () => document.querySelector("textarea")?.focus();
    focusInput();
    const reopen = win.listen(CLIPBOARD_REOPEN, () => {
      setRefreshKey(n => n + 1);
      focusInput();
    });
    return () => {
      void stop.then(fn => fn());
      void reopen.then(fn => fn());
    };
  }, []);

  return <div className="flex h-full flex-col overflow-hidden border border-[var(--border)] p-1"
    onKeyDown={event => {
      if (!pinned && event.key === "Escape" && !event.nativeEvent.isComposing) {
        void getCurrentWebviewWindow().hide();
      }
    }}>
    <Clipboard tr={tr} key={revision} refreshKey={refreshKey} device="desktop" connect={connect}
      windowActions={<>
        <button title={pinLabel} aria-label={pinLabel} aria-pressed={pinned}
          onClick={() => {
            void setClipboardPin(!pinned).then(() => setPinned(!pinned))
              .catch(error => window.alert(String(error)));
          }}>
          <Pin size={16} fill={pinned ? "currentColor" : "none"} />
        </button>
        <button aria-label={tr("关闭")} onClick={() => void getCurrentWebviewWindow().hide()}>
          <X size={16} />
        </button>
      </>}
      transport={(url, init) => fetch(url, { ...init, maxRedirections: 0 })}
      copy={copyText}
      insert={insertFromClipboard}
      save={async (name, bytes) => {
        const dir = await open({ directory: true, multiple: false, title: tr("选择保存目录") });
        return dir ? tr("已保存到") + " " + await writeBinaryFile(dir, name, Array.from(bytes)) : "";
      }} />
  </div>;
}
