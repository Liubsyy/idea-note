import { useEffect, useRef, useState } from "react";
import { TopBar } from "../components/shell/TopBar";
import { PLATFORM_NAMES } from "../lib/accounts";
import { basename } from "../lib/fs";
import { gitAttach, gitClone, gitSetLogin, shortUrl, type CloneProgress } from "../lib/git";
import { useAppStore } from "../store/useAppStore";
import { openAccount, useAccountStore } from "../store/useAccountStore";
import { useBookSync, useSyncStore } from "../store/useSyncStore";

type Purpose = "clone" | "attach" | "login";

const TEXT: Record<Purpose, { title: string; go: string; busy: string }> = {
  clone: { title: "克隆笔记本", go: "克隆并打开", busy: "正在克隆…" },
  attach: { title: "关联远程仓库", go: "关联", busy: "正在关联…" },
  login: { title: "更换访问令牌", go: "保存", busy: "正在检查…" },
};

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

export function progressText({ received, total, bytes }: CloneProgress): string {
  if (!total) return "正在连接…";
  return received < total ? `正在克隆 ${Math.floor((received / total) * 100)}%，${size(bytes)}` : "正在写入笔记…";
}

export function RemoteScreen({ purpose }: { purpose: Purpose }) {
  const book = useAppStore((s) => s.workspacePath) ?? "";
  const { status } = useBookSync(book);
  const [url, setUrl] = useState("");
  const [username, setUsername] = useState(purpose === "login" ? status?.username ?? "" : "");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<CloneProgress | null>(null);
  const [error, setError] = useState("");
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  /** 这个仓库所在的平台，可以改用官方登录。 */
  const platform = useAccountStore((s) => purpose === "login"
    ? s.accounts.find((a) => a.configured && status?.remote?.startsWith(`${a.web}/`))?.platform
    : undefined);
  const words = TEXT[purpose];
  const ready = purpose === "login" ? !!username.trim() && !!token.trim() : !!url.trim();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !ready) return;
    const app = useAppStore.getState();
    setBusy(true);
    setError("");
    setProgress(null);
    try {
      if (purpose === "clone") {
        const cloned = await gitClone(url, username, token, null, setProgress);
        await app.reloadBooks();
        // 等的时候已经去看别的了，就不打断。
        if (here.current) await app.openBook(cloned);
        app.showToast(`「${cloned.name}」克隆完成`, "success");
        return;
      }
      if (purpose === "attach") {
        if (!(await app.save())) return setBusy(false);
        await gitAttach(book, url, username, token, null);
        await app.reloadBooks();
      } else {
        await gitSetLogin(book, username, token, null);
      }
      if (here.current) app.leaveRemote();
      await useSyncStore.getState().sync(book);
    } catch (err) {
      if (!here.current) app.showToast(String(err), "error");
      setError(String(err));
      setBusy(false);
    }
  };

  const field = { autoCapitalize: "off", autoCorrect: "off", spellCheck: false, disabled: busy } as const;
  return (
    <div className="screen">
      <div className="scroll">
        <TopBar />
        <h1 className="page-title">{words.title}</h1>
        <form className="page-form" onSubmit={(e) => void submit(e)}>
          {purpose === "login"
            ? <p className="page-note one">{status?.remote && shortUrl(status.remote)}</p>
            : <label className="field-label">仓库地址（HTTPS）<input className="field" type="url" inputMode="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} {...field} /></label>}
          <label className="field-label">用户名<input className="field" autoComplete="off" placeholder="Git 平台的用户名" value={username} onChange={(e) => setUsername(e.target.value)} {...field} /></label>
          <label className="field-label">访问令牌<input className="field" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} {...field} /></label>
          {error ? <p className="form-error" role="alert">{error}</p> : (
            <p className="form-hint">
              在 Git 平台的设置里生成令牌，需要仓库内容的读写权限。令牌不会写进笔记本。
              {purpose === "clone" && "公开仓库只读取时可以不填。"}
              {purpose === "attach" && `「${basename(book)}」里的笔记会和仓库里已有的内容合并。`}
            </p>
          )}
          <button className="primary large" disabled={!ready || busy}>{busy ? (progress ? progressText(progress) : words.busy) : words.go}</button>
          {platform && <button type="button" className="secondary" disabled={busy} onClick={() => openAccount(platform, "login")}>改用 {PLATFORM_NAMES[platform]} 登录</button>}
        </form>
      </div>
    </div>
  );
}
