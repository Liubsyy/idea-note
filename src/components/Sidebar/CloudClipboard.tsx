import { tr } from "../../i18n/core";
import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Clipboard } from "../../../share-service/clipboard/Clipboard";
import { loadShareConfig, serviceUrl, watchShareConfig } from "../../lib/share/client";
import { fetch } from "../../lib/ai/http";
import { copyText } from "../../lib/clipboard";
import { writeBinaryFile } from "../../lib/fs";
import { getActiveView } from "../../lib/codemirror/activeView";

async function connect() {
  const { url, key } = await loadShareConfig();
  if (!url || !key) throw Error(tr("请先在设置中配置分享服务"));
  return { url: serviceUrl(url) + "/api/v1/clipboard", key: key.trim() };
}

export function CloudClipboard() {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const stop = watchShareConfig(() => setRevision(n => n + 1));
    return () => { void stop.then(fn => fn()); };
  }, []);
  return <Clipboard tr={tr} key={revision} device="desktop" connect={connect}
    transport={(url, init) => fetch(url, { ...init, maxRedirections: 0 })}
    copy={copyText}
    insert={text => {
      const view = getActiveView();
      if (!view || view.state.readOnly) throw Error(tr("请先打开可编辑的笔记"));
      view.dispatch(view.state.replaceSelection(text));
      view.focus();
    }}
    save={async (name, bytes) => {
      const dir = await open({ directory: true, multiple: false, title: tr("选择保存目录") });
      return dir ? tr("已保存到") + " " + await writeBinaryFile(dir, name, Array.from(bytes)) : "";
    }} />;
}
