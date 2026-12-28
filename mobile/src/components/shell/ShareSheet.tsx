import { useEffect, useState } from "react";
import { ChevronDown, ChevronsUpDown, Copy, ExternalLink, Lock } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { copyText } from "../../lib/clipboard";
import { isLive, prepareFolder, prepareShare, shareLink, type FolderEntry, type PreparedShare, type RemoteShare } from "../../lib/share/client";
import { expiryOf, sizeText } from "../../lib/share/service";
import { readLatest, targetPath, title as noteTitle, useAppStore } from "../../store/useAppStore";
import { shareOf, useShareStore, type ShareKind } from "../../store/useShareStore";

const say = (e: unknown) => (e instanceof Error ? e.message : String(e));
const toast = (message: string, kind?: "success" | "error") => useAppStore.getState().showToast(message, kind);

const WARNINGS = { outside: "在笔记本外面", hidden: "是隐藏文件" };
const EXPIRY: [number, string][] = [[0, "永久"], [1, "1 天"], [7, "7 天"], [30, "30 天"]];

export function expiryText(share: RemoteShare): string {
  if (!share.expiresAt) return "永久有效";
  const d = new Date(share.expiresAt);
  return `${d.getFullYear() === new Date().getFullYear() ? "" : `${d.getFullYear()}年`}${d.getMonth() + 1}月${d.getDate()}日${share.expiresAt > Date.now() ? "到期" : "已到期"}`;
}

export function ShareSheet() {
  // 可能是正打开的笔记，也可能是文件列表里选的笔记或文件夹。
  const [path] = useState(targetPath);
  const [kind] = useState<ShareKind>(() => (useAppStore.getState().target?.isDir ? "folder" : "note"));
  const open = useAppStore((s) => s.activeFilePath === path);
  const editing = useAppStore((s) => s.content);
  const [saved, setSaved] = useState<string | null>(null);
  const content = kind === "folder" ? "" : open ? editing : saved;
  const state = useShareStore();
  const { service, shares, busy } = state;
  const [error, setError] = useState("");
  useEffect(() => { void useShareStore.getState().load().catch((e) => setError(say(e))); }, []);
  useEffect(() => {
    if (path && !open && kind === "note") void readLatest(path).then(setSaved, (e) => setError(say(e)));
  }, [path, open, kind]);
  if (!path) return null;
  const share = shareOf(state, path, kind);
  const working = busy.includes(path);
  const ready = service?.url && service.key;

  if (service && !ready) {
    return (
      <div className="sheet-form">
        <h2>分享「{noteTitle(path)}」</h2>
        <p className="c-soft">发布后得到一个只读链接，拿到链接的人都能看，不用装应用。</p>
        <p className="c-soft">要先填写你的分享服务，和电脑版用同一个。</p>
        <button className="primary" onClick={() => useAppStore.getState().push({ kind: "shares" })}>填写分享服务</button>
      </div>
    );
  }
  return (
    <div className="sheet-form share-sheet">
      <h2>分享「{noteTitle(path)}」</h2>
      {working ? <p className="c-soft" role="status">正在发布，可以先关掉这里…</p>
        : !shares ? (error ? <><p className="form-error" role="alert">{error}</p><button className="plain" onClick={() => useAppStore.getState().push({ kind: "shares" })}>检查分享服务</button></> : <p className="c-soft" role="status">正在读取…</p>)
        : content === null ? (error ? <p className="form-error" role="alert">{error}</p> : <p className="c-soft" role="status">正在读取…</p>)
        : <Publish key={share?.id ?? "new"} path={path} kind={kind} content={content} share={share && isLive(share) ? share : null} hidden={share?.status === "hidden"} />}
    </div>
  );
}

function Publish({ path, kind, content, share, hidden }: { path: string; kind: ShareKind; content: string; share: RemoteShare | null; hidden: boolean }) {
  const root = useAppStore((s) => s.workspacePath) ?? "";
  const service = useShareStore((s) => s.service)!;
  const [prepared, setPrepared] = useState<PreparedShare | null>(null);
  const [name, setName] = useState(share?.title ?? noteTitle(path));
  const [days, setDays] = useState(share ? -1 : 0);
  const [approved, setApproved] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState("");
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let live = true;
    (kind === "folder" ? prepareFolder(root, path) : prepareShare(root, path, content)).then((p) => live && setPrepared(p), (e) => live && setError(say(e)));
    return () => { live = false; };
  }, [root, path, kind, content]);

  const publish = async () => {
    if (!prepared) return;
    setError("");
    try {
      await useShareStore.getState().publish(path, kind, prepared, name.trim(), expiryOf(days, Date.now(), share?.expiresAt ?? null), approved);
      toast(share ? "分享的内容已更新" : `已发布「${name.trim()}」`, "success");
    } catch (e) {
      // 面板可能已经关了，所以用提示。
      toast(`没有发布：${say(e)}`, "error");
    }
  };
  const revoke = () => {
    if (!share) return;
    void useShareStore.getState().revoke(share).then(() => toast("已取消分享，链接打不开了", "success"), (e) => setError(say(e)));
  };
  const pending = prepared?.files.filter((f) => f.warnings.length && !approved.has(f.path)) ?? [];
  const link = share && shareLink(service, share.id);

  if (asking) {
    return (
      <>
        <p className="c-soft">取消后，已经发出去的链接马上打不开，也不能恢复。再次分享会得到新的链接。</p>
        <button className="primary bad" onClick={revoke}>取消分享</button>
        <button className="plain" onClick={() => setAsking(false)}>先不取消</button>
      </>
    );
  }
  return (
    <>
      {link ? (
        <div className="share-link">
          <span className="row-main"><span className="one">{link}</span><span className="group-note">{expiryText(share)}</span></span>
          <button className="tap c-accent" aria-label="打开链接" onClick={() => void openUrl(link)}><ExternalLink size={20} /></button>
          <button className="share-copy" onClick={() => { void copyText(link); toast("链接已复制", "success"); }}><Copy size={17} />复制</button>
        </div>
      ) : <p className="c-soft">{kind === "folder" ? `发布后得到一个只读链接，拿到链接的人能看到${path === root ? "整个笔记本" : "这个文件夹"}里的所有笔记和文件。` : "发布后得到一个只读链接，拿到链接的人都能看，不用装应用。"}</p>}
      {hidden && <p className="form-error">之前的分享被管理员下架了，请联系管理员。再次发布会得到新的链接。</p>}
      {prepared?.secrets && <p className="share-secret"><Lock size={17} />{kind === "folder" ? "里面" : "这篇"}有加密内容。对方只会看到“加密内容未公开”，看不到原文。</p>}
      <label className="field-label">标题<input className="field" maxLength={300} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="share-days">
        <span className="row-main">有效期</span>
        <span className="pick">
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {share && <option value={-1}>保持不变</option>}
            {EXPIRY.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <ChevronsUpDown size={15} />
        </span>
      </label>
      {prepared && <Summary prepared={prepared} />}
      {prepared?.files.filter((f) => f.warnings.length).map((f) => (
        <label key={f.source} className="check-line share-check">
          <input type="checkbox" checked={approved.has(f.path)} onChange={(e) => {
            const next = new Set(approved);
            if (e.target.checked) next.add(f.path); else next.delete(f.path);
            setApproved(next);
          }} />
          <span>公开 {f.path}<br />它{f.warnings.map((w) => WARNINGS[w]).join("，也")}，先确认里面没有密钥之类的内容。</span>
        </label>
      ))}
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="primary" disabled={prepared?.content !== content || !name.trim() || pending.length > 0} onClick={() => void publish()}>{share ? "更新内容" : "发布链接"}</button>
      {share && <button className="plain c-bad" onClick={() => setAsking(true)}>取消分享</button>}
    </>
  );
}

/** 分享文件夹时会公开哪些。 */
function FolderSummary({ prepared, entries }: { prepared: PreparedShare; entries: FolderEntry[] }) {
  const { files, folder, removedComments } = prepared;
  const notes = entries.filter((e) => e.kind === "markdown");
  const outside = files.filter((f) => f.source.includes("\0"));
  const size = sizeText(files.reduce((sum, f) => sum + f.size, 0));
  const { broken, scan } = folder!;
  return (
    <>
      <details className="share-summary">
        <summary>会公开：{[notes.length && `${notes.length} 篇笔记`, files.length && `${files.length} 个文件（${size}）`].filter(Boolean).join("、")}<ChevronDown size={16} /></summary>
        {entries.map((e) => e.kind !== "directory" && <p key={e.path} className="one">{e.path}</p>)}
        {outside.map((f) => <p key={f.source} className="one">{f.name}（笔记里用到，放在别处）</p>)}
        <p>对方能查看和复制笔记的 Markdown 源码。以后里面有改动、增加或删除，要回来点“更新内容”。</p>
        {removedComments > 0 && <p>去掉了 {removedComments} 处 HTML 注释，对方看不到。</p>}
      </details>
      {scan.excluded.length > 0 && (
        <details className="share-summary">
          <summary>不公开：{scan.excluded.length} 个隐藏文件或链接<ChevronDown size={16} /></summary>
          {scan.excluded.map((p) => <p key={p} className="one">{p}</p>)}
        </details>
      )}
      {broken.length > 0 && (
        <details className="share-summary">
          <summary>有 {broken.length} 处引用对方打不开<ChevronDown size={16} /></summary>
          <p>它们指向的文件不存在，或者不在这次分享里。</p>
          {broken.map((p) => <p key={p} className="one">{p}</p>)}
        </details>
      )}
    </>
  );
}

/** 除了看得见的正文，还有哪些会公开。 */
function Summary({ prepared }: { prepared: PreparedShare }) {
  const { files, removedComments, document } = prepared;
  if (document.format === 2) return <FolderSummary prepared={prepared} entries={document.entries} />;
  const parts = [
    files.length && `${files.length} 个附件（${sizeText(files.reduce((sum, f) => sum + f.size, 0))}）`,
    Object.keys(document.inputs).length && "填过的参数",
    document.results.length && `${document.results.length} 个运行结果`,
  ].filter(Boolean);
  return (
    <details className="share-summary">
      <summary>会公开：正文的 Markdown 源码{parts.map((p) => `、${p}`)}<ChevronDown size={16} /></summary>
      <p>对方能查看和复制源码。代码块只显示结果，不会在对方那里运行。笔记以后改了，要回来点“更新内容”。</p>
      {removedComments > 0 && <p>去掉了 {removedComments} 处 HTML 注释，对方看不到。</p>}
      {files.map((f) => <p key={f.source} className="one">{f.name}，{sizeText(f.size)}</p>)}
    </details>
  );
}
