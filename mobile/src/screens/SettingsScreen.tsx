import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { ChevronRight, ChevronsUpDown, ExternalLink, Minus, Plus } from "lucide-react";
import { SignatureStatus } from "../components/shell/SignatureStatus";
import { TopBar } from "../components/shell/TopBar";
import { githubChooseRepos, PLATFORM_NAMES } from "../lib/accounts";
import { DEFAULT_DIRS, dirLabel, type FileDir } from "../lib/fileDirs";
import { basename } from "../lib/fs";
import { verifyOwner } from "../lib/appLock";
import { FONT_MAX, FONT_MIN, TTL_OPTIONS, ttlLabel, type Theme } from "../lib/settings";
import { BIOMETRY_NAMES, disableBiometry, useBiometry } from "../lib/biometry";
import { openAccount, useAccountStore } from "../store/useAccountStore";
import { useAppStore } from "../store/useAppStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { useSyncStore } from "../store/useSyncStore";
import { useVaultStore } from "../store/useVaultStore";

const THEMES: [Theme, string][] = [["system", "跟随系统"], ["light", "浅色"], ["dark", "深色"]];

export function SettingsScreen() {
  const { theme, fontSize, vaultTtl, confirmRun, askEdit, update } = useSettingsStore();
  const [version, setVersion] = useState("");
  const push = useAppStore((s) => s.push);
  useEffect(() => void getVersion().then(setVersion, () => {}), []);

  return (
    <div className="screen">
      <div className="scroll settings">
        <TopBar />
        <h1 className="page-title">设置</h1>

        <h2 className="group-title">外观</h2>
        <div className="group-box">
          <div className="themes" role="radiogroup" aria-label="深色模式">
            {THEMES.map(([value, label]) => (
              <button key={value} role="radio" aria-checked={theme === value} onClick={() => update({ theme: value })}>{label}</button>
            ))}
          </div>
          <div className="group-row">
            <span className="row-main">正文字号</span>
            <div className="stepper">
              <button className="tap" aria-label="缩小字号" disabled={fontSize <= FONT_MIN} onClick={() => update({ fontSize: fontSize - 1 })}><Minus size={18} /></button>
              <span role="status" aria-label={`字号 ${fontSize}`}>{fontSize}</span>
              <button className="tap" aria-label="放大字号" disabled={fontSize >= FONT_MAX} onClick={() => update({ fontSize: fontSize + 1 })}><Plus size={18} /></button>
            </div>
          </div>
          <p className="font-sample">笔记里的正文会这样显示</p>
        </div>

        <FileDirRows />

        <AppLockRow />

        <h2 className="group-title">加密内容</h2>
        <div className="group-box">
          <label className="group-row">
            <span className="row-main">解锁后自动上锁<span className="group-note">离开应用或锁屏，总会立刻上锁</span></span>
            <span className="pick">
              <select value={vaultTtl} onChange={(e) => update({ vaultTtl: Number(e.target.value) })}>
                {TTL_OPTIONS.map((m) => <option key={m} value={m}>{ttlLabel(m)}</option>)}
              </select>
              <ChevronsUpDown size={15} />
            </span>
          </label>
          <VaultRows />
        </div>

        <Accounts />

        <h2 className="group-title">笔记助手</h2>
        <div className="group-box">
          <button className="group-row" onClick={() => push({ kind: "models" })}>
            <span className="row-main">模型<span className="group-note">用你自己的模型服务和密钥</span></span><ChevronRight size={18} className="c-muted" />
          </button>
          <Toggle label="改笔记前先问我" note="关掉后直接写进笔记，仍然可以撤销。删除总会先问" on={askEdit} change={(on) => update({ askEdit: on })} />
        </div>

        <h2 className="group-title">分享</h2>
        <div className="group-box">
          <button className="group-row" onClick={() => push({ kind: "shares" })}>
            <span className="row-main">分享服务和我的分享</span><ChevronRight size={18} className="c-muted" />
          </button>
        </div>

        <h2 className="group-title">代码运行</h2>
        <div className="group-box">
          <Toggle label="运行代码前先询问" note="关掉后，自动运行的代码块也不再询问" on={confirmRun} change={(on) => update({ confirmRun: on })} />
        </div>

        <h2 className="group-title">关于</h2>
        <div className="group-box">
          <div className="group-row"><span className="row-main">版本</span><span className="c-muted">{version}</span></div>
          <SignatureStatus />
        </div>
      </div>
    </div>
  );
}

function Toggle({ label, note, on, change }: { label: string; note?: string; on: boolean; change: (on: boolean) => void }) {
  return (
    <label className="group-row">
      <span className="row-main">{label}{note && <span className="group-note">{note}</span>}</span>
      <input type="checkbox" role="switch" className="switch" checked={on} onChange={(e) => change(e.target.checked)} />
    </label>
  );
}

/** 打开应用时的验证，和下面加密内容的解锁各管各的。这台手机用不了面容和指纹时不显示。 */
function AppLockRow() {
  const { appLock, update } = useSettingsStore();
  const bio = useBiometry();
  const [busy, setBusy] = useState(false);
  if (!bio && !appLock) return null;
  // 打开和关闭都先验证一次：打开时确认能用，关闭时确认是本人。
  const change = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    const { showToast } = useAppStore.getState();
    try {
      const result = await verifyOwner(on ? "打开应用锁" : "关闭应用锁");
      if (result === "ok" || (result === "unavailable" && !on)) update({ appLock: on });
      else if (result === "unavailable") showToast("要先给手机设置锁屏密码", "error");
    } catch (e) {
      showToast(String(e), "error");
    }
    setBusy(false);
  };
  return (
    <>
      <h2 className="group-title">应用锁</h2>
      <div className="group-box">
        <Toggle label={`打开应用时需要${bio ? BIOMETRY_NAMES[bio] : "验证"}`} on={appLock} change={(on) => void change(on)} />
      </div>
    </>
  );
}

/** 每个笔记本分开设置，这里改的是当前笔记本的。 */
function FileDirRows() {
  const book = basename(useAppStore((s) => s.workspacePath) ?? "");
  const dirs = useSettingsStore((s) => s.fileDirs[book]) ?? DEFAULT_DIRS;
  const { openSheet } = useAppStore.getState();
  if (!book) return null;
  const row = (label: string, dir: FileDir, sheet: "imageDir" | "attachmentDir") => (
    <button className="group-row" onClick={() => openSheet(sheet)}>
      <span className="row-main">{label}<span className="one group-note">{dirLabel(dir)}</span></span><ChevronRight size={18} className="c-muted" />
    </button>
  );
  return (
    <>
      <h2 className="group-title">图片和附件</h2>
      <div className="group-box">
        {row("图片存到", dirs.image, "imageDir")}
        {row("附件存到", dirs.attachment, "attachmentDir")}
        <p className="group-more">只对「{book}」生效，电脑版要另外设置。</p>
      </div>
    </>
  );
}

/** 口令跟着笔记本走，这里改的是当前笔记本的。 */
function VaultRows() {
  const book = useAppStore((s) => s.workspacePath) ?? "";
  const status = useVaultStore((s) => (s.workspace === book ? s.status : null));
  const { bioKeys, update } = useSettingsStore();
  const bio = useBiometry();
  useEffect(() => void useVaultStore.getState().refresh(book), [book]);
  if (!status) return null;
  const name = `「${basename(book)}」`;
  if (!status.initialized) return <p className="group-more">{name}还没有设置口令，第一次加密内容时会让你设置。</p>;
  if (status.rotationPending) return <p className="group-more">{name}正在更换密钥，先在电脑版完成，再回来修改口令。</p>;
  const open = async (mode: "password" | "recovery" | "biometry", done: string) => {
    if (!(await useVaultStore.getState().request(book, mode))) return;
    useAppStore.getState().showToast(done, "success");
    // 口令文件变了，要和笔记一起同步。
    void useSyncStore.getState().refresh(book);
  };
  const key = status.keyMark ?? "";
  const bioName = bio && BIOMETRY_NAMES[bio];
  const setBio = (on: boolean) => {
    if (on) return void open("biometry", `已打开${bioName}解锁`);
    update({ bioKeys: bioKeys.filter((k) => k !== key) });
    void disableBiometry(key).catch((e) => useAppStore.getState().showToast(String(e), "error"));
  };
  return (
    <>
      {bioName && <Toggle label={`用${bioName}解锁`} note={`${name}在这台手机上可以不输口令`} on={bioKeys.includes(key)} change={setBio} />}
      <button className="group-row" onClick={() => void open("password", "口令已修改")}>
        <span className="row-main">修改口令<span className="one group-note">{name}的加密口令</span></span><ChevronRight size={18} className="c-muted" />
      </button>
      <button className="group-row" onClick={() => void open("recovery", "恢复码已更换")}>
        <span className="row-main">重新生成恢复码<span className="group-note">恢复码丢了时使用，旧的会失效</span></span><ChevronRight size={18} className="c-muted" />
      </button>
    </>
  );
}

function Accounts() {
  const accounts = useAccountStore((s) => s.accounts);
  if (!accounts.length) return null;
  const chooseRepos = () => void githubChooseRepos().catch((e) => useAppStore.getState().showToast(String(e), "error"));
  return (
    <>
      <h2 className="group-title">账号</h2>
      <div className="group-box">
        {accounts.map(({ platform, configured, login }) => (
          <div key={platform} className="group-row">
            <span className="row-main">{PLATFORM_NAMES[platform]}<span className="one group-note">{login ?? (configured ? "没有登录" : "这个版本还不能登录，可以用访问令牌")}</span></span>
            {login
              ? <button className="row-action" onClick={() => void useAccountStore.getState().signOut(platform)}>退出</button>
              : configured && <button className="row-action c-accent" onClick={() => openAccount(platform, "account")}>登录</button>}
          </div>
        ))}
        {accounts.some((a) => a.platform === "github" && a.login) && (
          <button className="group-row" onClick={chooseRepos}>
            <span className="row-main">授权的仓库<span className="one group-note">在 GitHub 上选择 Idea Note 能访问哪些</span></span>
            <ExternalLink size={18} className="c-muted" />
          </button>
        )}
      </div>
    </>
  );
}
