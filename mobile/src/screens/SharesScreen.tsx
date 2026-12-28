import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { TopBar } from "../components/shell/TopBar";
import { expiryText } from "../components/shell/ShareSheet";
import { copyText } from "../lib/clipboard";
import { isLive, shareLink, type RemoteShare, type Service } from "../lib/share/client";
import { serviceUrl } from "../lib/share/service";
import { useAppStore } from "../store/useAppStore";
import { useShareStore } from "../store/useShareStore";

const say = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 分享服务的设置，和发布过的全部分享。 */
export function SharesScreen() {
  const { service, shares } = useShareStore();
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  useEffect(() => { void useShareStore.getState().load().catch((e) => setError(say(e))); }, []);
  const ready = !!service?.url && !!service.key;
  const live = shares?.filter(isLive) ?? [];
  return (
    <div className="screen">
      <div className="scroll settings">
        <TopBar />
        <h1 className="page-title">分享</h1>
        {service && (editing || !ready) ? <ServiceForm service={service} done={() => { setEditing(false); setError(""); }} /> : service && (
          <>
            <h2 className="group-title">分享服务</h2>
            <div className="group-box">
              <div className="group-row">
                <span className="row-main"><span className="one">{service.url.replace(/^https?:\/\//, "")}</span></span>
                <button className="row-action c-accent" onClick={() => setEditing(true)}>修改</button>
              </div>
            </div>
            {error && <p className="page-note tone-warn share-error" role="alert">{error}</p>}
            <h2 className="group-title">正在分享</h2>
            {!shares && !error && <p className="none" role="status">正在读取…</p>}
            {shares && !live.length && <p className="none">还没有分享。长按一篇笔记或一个文件夹，点“分享”。</p>}
            {live.length > 0 && <div className="group-box">{live.map((s) => <Row key={s.id} share={s} service={service} />)}</div>}
          </>
        )}
      </div>
    </div>
  );
}

function Row({ share, service }: { share: RemoteShare; service: Service }) {
  const busy = useShareStore((s) => s.busy.includes(share.id));
  const { showToast } = useAppStore.getState();
  const link = shareLink(service, share.id);
  const revoke = () => useAppStore.setState({
    confirm: {
      title: `取消分享「${share.title}」？`, message: "已经发出去的链接马上打不开，也不能恢复。", confirmLabel: "取消分享",
      onConfirm: () => void useShareStore.getState().revoke(share).then(() => showToast("已取消分享", "success"), (e) => showToast(say(e), "error")),
    },
  });
  return (
    <div className="share-row">
      <span className="one share-name">{share.title}</span>
      <span className="group-note">{share.kind === "folder" && "文件夹，"}{expiryText(share)}</span>
      <div className="share-acts">
        <button onClick={() => { void copyText(link); showToast("链接已复制", "success"); }}>复制链接</button>
        <button onClick={() => void openUrl(link)}>打开</button>
        <button className="c-bad" disabled={busy} onClick={revoke}>{busy ? "正在取消" : "取消分享"}</button>
      </div>
    </div>
  );
}

function ServiceForm({ service, done }: { service: Service; done: () => void }) {
  const [url, setUrl] = useState(service.url);
  const [key, setKey] = useState(service.key);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      serviceUrl(url);
      await useShareStore.getState().save({ url, key });
      useAppStore.getState().showToast("已连上分享服务", "success");
      done();
    } catch (err) {
      setError(say(err));
      setBusy(false);
    }
  };
  const clear = () => void useShareStore.getState().save({ url: "", key: "" }).then(done, (e) => setError(say(e)));
  return (
    <form className="page-form" onSubmit={(e) => void submit(e)}>
      <p className="page-note">笔记发布到你自己的分享服务上，和电脑版填一样的内容。密钥由服务的管理员给，只存在这台手机的系统钥匙串里。</p>
      <label className="field-label">服务地址
        <input className="field" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="https://share.example.com" value={url} onChange={(e) => { setUrl(e.target.value); setError(""); }} />
      </label>
      <label className="field-label">发布密钥
        <input className="field" type="password" autoComplete="off" placeholder="inshare_…" value={key} onChange={(e) => { setKey(e.target.value); setError(""); }} />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="primary" disabled={busy || !url.trim() || !key.trim()}>{busy ? "正在连接" : "保存"}</button>
      {service.url && <button type="button" className="plain" onClick={done}>取消</button>}
      {service.url && <button type="button" className="plain c-bad" onClick={clear}>不再使用这个服务</button>}
    </form>
  );
}
