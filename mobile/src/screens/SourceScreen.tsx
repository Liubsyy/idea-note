import { ChevronRight } from "lucide-react";
import { TopBar } from "../components/shell/TopBar";
import { PLATFORM_NAMES, type Platform } from "../lib/accounts";
import { useAppStore } from "../store/useAppStore";
import { openAccount, useAccountStore } from "../store/useAccountStore";

const NOTES: Record<Platform, string> = {
  github: "打开官方页面登录，可以只授权一个仓库",
  gitee: "打开官方页面登录，会授权账号的全部仓库",
};

/** 先选仓库在哪里：官方登录的平台，或者手填地址。 */
export function SourceScreen({ purpose }: { purpose: "clone" | "attach" }) {
  const accounts = useAccountStore((s) => s.accounts);
  return (
    <div className="screen">
      <div className="scroll">
        <TopBar />
        <h1 className="page-title">{purpose === "clone" ? "克隆笔记本" : "关联远程仓库"}</h1>
        <div className="group-box choices">
          {accounts.filter((a) => a.configured).map(({ platform, login }) => (
            <button key={platform} className="group-row" onClick={() => openAccount(platform, purpose)}>
              <span className="row-main">
                <span className="one choice-name">{login ? PLATFORM_NAMES[platform] : `用 ${PLATFORM_NAMES[platform]} 登录`}</span>
                <span className="one group-note">{login ? `已登录 ${login}` : NOTES[platform]}</span>
              </span>
              <ChevronRight size={18} className="c-muted" />
            </button>
          ))}
        </div>
        <div className="group-box choices">
          <button className="group-row" onClick={() => useAppStore.getState().push({ kind: "remote", purpose })}>
            <span className="row-main">
              <span className="one choice-name">其他 Git 仓库</span>
              <span className="one group-note">自建仓库等，填地址和访问令牌</span>
            </span>
            <ChevronRight size={18} className="c-muted" />
          </button>
        </div>
      </div>
    </div>
  );
}
