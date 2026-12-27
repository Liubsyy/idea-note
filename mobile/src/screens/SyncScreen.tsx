import { ChevronRight, CircleCheck, ExternalLink, FileText, GitBranch, RefreshCw } from "lucide-react";
import { TopBar } from "../components/shell/TopBar";
import { basename, dirname } from "../lib/fs";
import { shortUrl, type Change } from "../lib/git";
import { githubChooseRepos, PLATFORM_NAMES } from "../lib/accounts";
import { title, useAppStore } from "../store/useAppStore";
import { openAccount, openRemote, useAccountStore, useLogin } from "../store/useAccountStore";
import { syncLine, useBookSync, useSyncStore } from "../store/useSyncStore";
import { when } from "./DirScreen";

/** .ideanote 里是加密口令、分享记录，用户不认识这些文件名。 */
const internal = (path: string) => path.startsWith(".");

function Row({ change, book }: { change: Change; book: string }) {
  const { path, gone, conflict, added, removed } = change;
  const open = gone || internal(path) ? undefined : () => void useAppStore.getState().openEntry({ path: `${book}/${path}`, is_dir: false });
  return (
    <button className="group-row" disabled={!open} onClick={open}>
      {conflict ? <GitBranch size={21} className="c-note" /> : <FileText size={21} className="c-note" />}
      <span className="row-main">
        <span className="one">{internal(path) ? "笔记本数据" : title(path)}</span>
        <span className="one group-note">{internal(path) ? basename(path) : path.includes("/") ? dirname(path) : "根目录"}</span>
      </span>
      {conflict ? <ChevronRight size={18} className="c-muted" /> : gone ? <span className="c-bad">已删除</span> : (
        <span className="group-diff"><span className="c-ok">+{added}</span><span className="c-bad">−{removed}</span></span>
      )}
    </button>
  );
}

export function SyncScreen() {
  const book = useAppStore((s) => s.workspacePath) ?? "";
  const push = useAppStore((s) => s.push);
  const state = useBookSync(book);
  const { sync } = useSyncStore.getState();
  const { status, phase } = state;
  const platform = status?.platform;
  const login = useLogin(platform);
  const conflicts = status?.changes.filter((c) => c.conflict) ?? [];
  const others = status?.changes.filter((c) => !c.conflict) ?? [];
  const line = syncLine(state, when);

  return (
    <div className="screen">
      <div className="scroll">
        <TopBar />
        <h1 className="page-title">同步</h1>
        {status && !status.remote && <p className="page-note">「{basename(book)}」只存在这台手机上。关联一个远程仓库后，可以和电脑版互相同步。</p>}
        {status?.remote && (
          <>
            <p className="page-note one">{shortUrl(status.remote)}</p>
            <p className={`page-note tone-${line.tone}`} role="status">{line.text}</p>
            {conflicts.length > 0 && (
              <>
                <h2 className="group-title tone-warn">有冲突，等你决定</h2>
                <div className="group-box">{conflicts.map((c) => <Row key={c.path} change={c} book={book} />)}</div>
              </>
            )}
            {others.length > 0 && (
              <>
                <h2 className="group-title">这台手机上的修改</h2>
                <div className="group-box">
                  {others.map((c) => <Row key={c.path} change={c} book={book} />)}
                  {status.total > status.changes.length && <p className="group-more">还有 {status.total - status.changes.length} 个文件</p>}
                </div>
              </>
            )}
            {status.total === 0 && !status.unpushed && <div className="all-synced"><CircleCheck size={34} strokeWidth={1.6} className="c-ok" />手机上的修改都已推送</div>}
            <h2 className="group-title">账号</h2>
            <div className="group-box">
              {platform ? (
                <>
                  <div className="group-row">
                    <span className="row-main">{PLATFORM_NAMES[platform]} 账号<span className="one group-note">{login ?? "没有登录，暂时不能同步"}</span></span>
                    {login
                      ? <button className="row-action" onClick={() => void useAccountStore.getState().signOut(platform)}>退出</button>
                      : <button className="row-action c-accent" onClick={() => openAccount(platform, "login")}>登录</button>}
                  </div>
                  {platform === "github" && <button className="group-row" onClick={() => void githubChooseRepos().catch((e) => useAppStore.getState().showToast(String(e), "error"))}>
                    <span className="row-main">授权的仓库<span className="one group-note">在 GitHub 上选择 Idea Note 能访问哪些</span></span>
                    <ExternalLink size={18} className="c-muted" />
                  </button>}
                </>
              ) : (
                <button className="group-row" onClick={() => push({ kind: "remote", purpose: "login" })}>
                  <span className="row-main">访问令牌<span className="one group-note">{status.username ? `用户名 ${status.username}` : "没有填写，只能读取公开仓库"}</span></span>
                  <ChevronRight size={18} className="c-muted" />
                </button>
              )}
            </div>
          </>
        )}
      </div>
      <div className="dock">
        {status?.remote
          ? <button className="primary dock-main" disabled={!!phase} onClick={() => void sync(book)}><RefreshCw size={19} className={phase ? "spin" : ""} />{phase || "立即同步"}</button>
          : <button className="primary dock-main" disabled={!status} onClick={() => openRemote("attach")}>关联远程仓库</button>}
      </div>
    </div>
  );
}
