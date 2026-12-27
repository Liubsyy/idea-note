import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, ExternalLink, Search } from "lucide-react";
import { TopBar } from "../components/shell/TopBar";
import { copyText } from "../lib/clipboard";
import { basename } from "../lib/fs";
import { gitAttach, gitClone, gitSetLogin, using, type CloneProgress } from "../lib/git";
import { accountCreateRepo, accountRepos, githubChooseRepos, githubEnterCode, PLATFORM_NAMES, repoNameFrom, sameRepo, type Platform, type Repo } from "../lib/accounts";
import { useAppStore } from "../store/useAppStore";
import { useAccountStore, useLogin } from "../store/useAccountStore";
import { useSyncStore } from "../store/useSyncStore";
import { when } from "./DirScreen";
import { progressText } from "./RemoteScreen";

type Purpose = "clone" | "attach" | "login" | "account";

/** 在网页上登录，回来后选仓库；purpose 是 login 时继续同步当前笔记本，是 account 时回到设置。 */
export function AccountScreen({ platform, purpose }: { platform: Platform; purpose: Purpose }) {
  const login = useLogin(platform);
  const signing = useAccountStore((s) => s.signing === platform);
  // 离开这一页就不再等。
  useEffect(() => () => useAccountStore.getState().stopWaiting(), []);
  const device = useAccountStore((s) => !!s.accounts.find((a) => a.platform === platform)?.device);
  if (signing || !login) return device ? <EnterCode /> : <SignIn platform={platform} />;
  if (purpose === "account") return <SignedIn platform={platform} />;
  return purpose === "login" ? <UseAccount platform={platform} /> : <Repos key={login} platform={platform} purpose={purpose} login={login} />;
}

function SignIn({ platform }: { platform: Platform }) {
  const name = PLATFORM_NAMES[platform];
  const web = useAccountStore((s) => s.accounts.find((a) => a.platform === platform)?.web ?? "");
  const error = useAccountStore((s) => s.error);
  const signIn = useAccountStore((s) => s.signIn);
  return (
    <div className="screen">
      <TopBar />
      <div className="signin">
        <ExternalLink size={40} strokeWidth={1.6} className="c-accent" />
        <h1>在浏览器里登录 {name}</h1>
        {error ? <p className="form-error" role="alert">{error}</p> : <p>已打开 {web.replace(/^https?:\/\//, "")} 的官方页面。登录并同意授权后，会自动回到这里。</p>}
        {platform === "gitee" && <p>Gitee 不能只授权一个仓库，同意后 Idea Note 能读写这个账号的全部仓库。要换账号，先在浏览器里退出 Gitee。</p>}
      </div>
      <div className="signin-go"><button className="secondary" onClick={() => void signIn(platform)}>重新打开 {name}</button></div>
    </div>
  );
}

/** 不经过登录服务的 GitHub 登录：显示验证码，用户到网页上输入并同意，这里等结果。 */
function EnterCode() {
  const code = useAccountStore((s) => s.code);
  const error = useAccountStore((s) => s.error);
  const signIn = useAccountStore((s) => s.signIn);
  const [opened, setOpened] = useState(false);
  useEffect(() => setOpened(false), [code]);
  const go = async () => {
    if (!code) return;
    try {
      await copyText(code);
      await githubEnterCode();
      setOpened(true);
    } catch (e) {
      useAppStore.getState().showToast(String(e), "error");
    }
  };
  return (
    <div className="screen">
      <TopBar />
      <div className="signin">
        <h1>登录 GitHub</h1>
        {error ? <p className="form-error" role="alert">{error}</p>
          : !code ? <p role="status">正在获取验证码…</p>
          : <>
              <p className="signin-code" aria-label={`验证码 ${code.split("").join(" ")}`}>{code}</p>
              <p>在 GitHub 的网页上粘贴这个验证码，同意授权后再切回这里。</p>
              {opened && <p role="status">验证码已复制，正在等你授权…</p>}
            </>}
      </div>
      <div className="signin-go">
        {error
          ? <button className="primary" onClick={() => void signIn("github")}>重新获取验证码</button>
          : <button className="primary" disabled={!code} onClick={() => void go()}>复制验证码并打开 GitHub</button>}
      </div>
    </div>
  );
}

/** 从设置里来，登录好就回去。 */
function SignedIn({ platform }: { platform: Platform }) {
  useEffect(() => {
    const { leaveRemote, showToast } = useAppStore.getState();
    leaveRemote();
    showToast(`已登录 ${PLATFORM_NAMES[platform]}`, "success");
  }, [platform]);
  return <div className="screen"><TopBar /></div>;
}

/** 当前笔记本改用刚登录的账号，然后同步。 */
function UseAccount({ platform }: { platform: Platform }) {
  const [error, setError] = useState("");
  const run = useCallback(async () => {
    const { workspacePath: book, leaveRemote } = useAppStore.getState();
    if (!book) return;
    setError("");
    try {
      await gitSetLogin(book, ...using(platform));
      leaveRemote();
      await useSyncStore.getState().sync(book);
    } catch (e) {
      setError(String(e));
      void useAccountStore.getState().load();
    }
  }, [platform]);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run();
  }, [run]);
  return (
    <div className="screen">
      <TopBar />
      <div className="signin">{error ? <p className="form-error" role="alert">{error}</p> : <p>正在检查仓库权限…</p>}</div>
      {error && (
        <div className="signin-go">
          <button className="primary" onClick={() => void run()}>重试</button>
          {platform === "github" && <button className="secondary" onClick={() => void githubChooseRepos().catch((e) => setError(String(e)))}>选择授权的仓库</button>}
        </div>
      )}
    </div>
  );
}

function Repos({ platform, purpose, login }: { platform: Platform; purpose: "clone" | "attach"; login: string }) {
  const book = useAppStore((s) => s.workspacePath) ?? "";
  const books = useAppStore((s) => s.books);
  /** undefined：还在读取；null：还没有在 GitHub 上授权任何仓库。 */
  const [repos, setRepos] = useState<Repo[] | null>();
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  /** 正在克隆或关联的仓库地址，以及进行到哪一步。 */
  const [busy, setBusy] = useState<{ url: string; text: string } | null>(null);
  const here = useRef(true);

  const load = useCallback(async () => {
    try {
      const list = await accountRepos(platform);
      setRepos(list);
      setError("");
    } catch (e) {
      setError(String(e));
      // 登录失效时，后端已经清掉账号，这里会回到登录。
      void useAccountStore.getState().load();
    }
  }, [platform]);
  useEffect(() => {
    here.current = true;
    void load();
    // 在网页上改完授权、建好仓库回来，重新读列表。
    const back = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", back);
    return () => {
      here.current = false;
      document.removeEventListener("visibilitychange", back);
    };
  }, [load]);

  const attempt = async (url: string, text: string, run: () => Promise<void>) => {
    if (busy) return;
    setBusy({ url, text });
    setError("");
    try {
      await run();
    } catch (e) {
      if (here.current) setError(String(e));
      else useAppStore.getState().showToast(String(e), "error");
      void useAccountStore.getState().load();
    } finally {
      setBusy(null);
    }
  };

  const clone = (repo: Repo) => attempt(repo.url, "正在连接…", async () => {
    const app = useAppStore.getState();
    const progress = (p: CloneProgress) => setBusy({ url: repo.url, text: progressText(p) });
    const cloned = await gitClone(repo.url, ...using(platform), progress);
    await app.reloadBooks();
    // 等的时候已经去看别的了，就不打断。
    if (here.current) await app.openBook(cloned);
    app.showToast(`「${cloned.name}」克隆完成`, "success");
  });

  const link = async (url: string) => {
    const app = useAppStore.getState();
    if (!(await app.save())) return;
    await gitAttach(book, url, ...using(platform));
    await app.reloadBooks();
    if (here.current) app.leaveRemote();
    void useSyncStore.getState().sync(book);
  };

  const choose = (repo: Repo) => {
    const app = useAppStore.getState();
    const existing = books.find((b) => b.remote && sameRepo(b.remote, repo.url));
    if (purpose === "attach") {
      if (existing) return app.showToast(`这个仓库已经是笔记本「${existing.name}」了`);
      if (!repo.writable) return app.showToast("你只能读取这个仓库，不能把笔记推送上去");
      return void attempt(repo.url, "正在关联…", () => link(repo.url));
    }
    if (!existing) return void clone(repo);
    void app.openBook(existing).then(() => app.showToast(`「${existing.name}」已经在手机上了`), (e) => app.showToast(String(e), "error"));
  };

  const create = () => useAppStore.getState().openPrompt({
    title: "新建私有仓库",
    subtitle: `在你的 ${PLATFORM_NAMES[platform]} 账号里`,
    placeholder: "仓库的名字",
    confirmLabel: "新建",
    defaultValue: repoNameFrom(basename(book)),
    onSubmit: (name) => {
      if (!name.trim()) return;
      void attempt("new", "正在新建…", async () => {
        const repo = await accountCreateRepo(platform, name);
        setBusy({ url: "new", text: "正在关联…" });
        // 关联失败时，建好的仓库会出现在列表里，可以再选它。
        await link(repo.url).catch(async (e) => { await load(); throw e; });
      });
    },
  });

  const authorize = () => void githubChooseRepos().catch((e) => setError(String(e)));
  const shown = repos?.filter((r) => `${r.name}\n${r.full_name}`.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const about = (r: Repo) => [
    r.private ? "私有" : "公开",
    !r.writable && "只读",
    r.pushed_at && `${when(Date.parse(r.pushed_at))} 更新`,
  ].filter(Boolean).join("，");

  return (
    <div className="screen">
      <div className="scroll">
        <TopBar />
        <h1 className="page-title">选择仓库</h1>
        <div className="account">
          <span className="one">{PLATFORM_NAMES[platform]} 账号 {login}</span>
          <button disabled={!!busy} onClick={() => void useAccountStore.getState().signOut(platform)}>退出</button>
          {/* Gitee 总是用浏览器里已经登录的账号，这里换不了。 */}
          {platform === "github" && <button disabled={!!busy} onClick={() => void useAccountStore.getState().signIn(platform)}>换账号</button>}
        </div>
        {error && <p className="form-error page-note" role="alert">{error}</p>}
        {repos === undefined && !error && <p className="page-note" role="status">正在读取仓库…</p>}
        {repos === undefined && error && <div className="group-box choices"><button className="group-row" onClick={() => void load()}><span className="row-main">重试</span></button></div>}
        {repos === null && (
          <div className="authorize">
            <p>还差一步：在 GitHub 上选择 Idea Note 能访问哪些仓库。只选放笔记的仓库就行，以后可以改。</p>
            <button className="primary" onClick={authorize}>去 GitHub 选择</button>
          </div>
        )}
        {repos && (
          <>
            <label className="field repo-search"><Search size={19} /><input aria-label="搜索仓库" placeholder="搜索仓库" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={query} onChange={(e) => setQuery(e.target.value)} /></label>
            {purpose === "attach" && (
              <div className="group-box choices">
                <button className="group-row" disabled={!!busy} onClick={create}>
                  <span className="row-main"><span className="one choice-name">新建私有仓库</span><span className="one group-note">建好后把「{basename(book)}」推送上去</span></span>
                  {busy?.url === "new" ? <span className="c-accent">{busy.text}</span> : <ChevronRight size={18} className="c-muted" />}
                </button>
              </div>
            )}
            <div className="group-box choices">
              {shown.map((r) => (
                <button key={r.full_name} className="group-row" disabled={!!busy} onClick={() => choose(r)}>
                  <span className="row-main">
                    <span className="one choice-name">{r.full_name.startsWith(`${login}/`) ? r.name : r.full_name}</span>
                    <span className="one group-note">{about(r)}</span>
                  </span>
                  {busy?.url === r.url ? <span className="c-accent">{busy.text}</span>
                    : books.some((b) => b.remote && sameRepo(b.remote, r.url)) && <span className="c-muted">已在手机上</span>}
                  <ChevronRight size={18} className="c-muted" />
                </button>
              ))}
              {shown.length === 0 && <p className="group-empty">{query ? "没有找到这个仓库" : "还没有可以用的仓库"}</p>}
            </div>
            {platform === "github" && <div className="group-box choices">
              <button className="group-row" onClick={authorize}>
                <span className="row-main"><span className="one">没有想要的仓库？</span><span className="one group-note">在 GitHub 上把它授权给 Idea Note</span></span>
                <ExternalLink size={18} className="c-muted" />
              </button>
            </div>}
          </>
        )}
      </div>
    </div>
  );
}
