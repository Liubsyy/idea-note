import { tr } from "../i18n/core";
import { invoke } from "@tauri-apps/api/core";
import { Clipboard } from "../../../share-service/clipboard/Clipboard";
import { TopBar } from "../components/shell/TopBar";
import { fetch } from "../lib/ai/http";
import { copyText } from "../lib/clipboard";
import { writeBinaryFile } from "../lib/fs";
import { checkedKey, serviceUrl } from "../lib/share/service";
import { useAppStore } from "../store/useAppStore";

async function connect() {
  const { url, key } = await invoke<{ url:string; key:string }>("share_load", { book: null });
  if (!url || !key) throw Error(tr("请先在设置中配置分享服务"));
  return { url: serviceUrl(url) + "/api/v1/clipboard", key: checkedKey(key) };
}

export function ClipboardScreen({ path }: { path:string }) {
  const push = useAppStore(s => s.push);
  return <div className="screen">
    <TopBar><button className="tap c-accent" onClick={() => push({ kind: "shares" })}>配置</button></TopBar>
    <Clipboard tr={tr} device="mobile" connect={connect} transport={fetch} copy={copyText}
      save={async (name, bytes) => {
        const { showToast } = useAppStore.getState();
        useAppStore.setState({ confirm: {
          title: "保存到当前笔记本目录？",
          message: name + " 保存后可能随 Git 同步。",
          confirmLabel: "保存",
          onConfirm: () => void writeBinaryFile(path, name, Array.from(bytes)).then(
            () => showToast("已保存 " + name, "success"),
            e => showToast(String(e), "error"),
          ),
        } });
        return "";
      }} />
  </div>;
}
