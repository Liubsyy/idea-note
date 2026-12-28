import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bot, Check, ChevronDown, ChevronRight, File, FileText, Folder, FolderInput, GitBranch, Image, Lock, Plus, RefreshCw, Search, Settings, Share2, Smartphone, Trash2 } from "lucide-react";
import { BookBadge } from "../components/shell/BookBadge";
import { TopBar } from "../components/shell/TopBar";
import { basename, bookOverview, browse, dirname, isImageFile, isMarkdownFile, type Entry, type Overview } from "../lib/fs";
import { useLongPress } from "../lib/longPress";
import { reorder } from "../lib/opened";
import { plainText } from "../lib/plainText";
import { openChat } from "./ChatScreen";
import { inside, title, useAppStore } from "../store/useAppStore";
import { syncLine, useBookSync } from "../store/useSyncStore";

// 返回上一级时回到原来的滚动位置。
const scrolls = new Map<string, number>();
// 再回到首页时先显示上次的“最近笔记”，列表不会跳。
const recents = new Map<string, Overview["recent"]>();
/** 要读完整个笔记本才知道最近笔记有哪些，太慢就先显示列表。 */
const RECENT_WAIT = 250;

export function when(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (days === 1) return "昨天";
  const date = `${d.getMonth() + 1}月${d.getDate()}日`;
  return d.getFullYear() === now.getFullYear() ? date : `${d.getFullYear()}年${date}`;
}

const byName = new Intl.Collator("zh", { numeric: true });
/** 文件夹在前，再按名字排。 */
const inOrder = (list: Entry[]) =>
  [...list].sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || byName.compare(a.name, b.name));

function EntryIcon({ entry }: { entry: Entry }) {
  if (entry.is_dir) return <Folder size={25} strokeWidth={1.9} className="c-folder" />;
  if (isMarkdownFile(entry.name)) return <FileText size={25} strokeWidth={1.7} className="c-note" />;
  if (isImageFile(entry.name)) return <Image size={25} strokeWidth={1.7} className="c-muted" />;
  return <File size={25} strokeWidth={1.7} className="c-muted" />;
}

/** 待办数和加密标记，列表和“最近笔记”共用。 */
export function NoteMarks({ todos, locked }: { todos: number; locked: boolean }) {
  return (
    <>
      {todos > 0 && <span>{todos} 件待办</span>}
      {locked && <span className="row-lock"><Lock size={13} />有加密内容</span>}
    </>
  );
}

/** 首页顶部横着的一排，点一下接着写。 */
function RecentNotes({ notes }: { notes: Overview["recent"] }) {
  const { openEntry, openSheet } = useAppStore.getState();
  const press = useLongPress((path: string) => openSheet("more", { path, isDir: false }));
  return (
    <>
      <h2 className="group">最近笔记</h2>
      <div className="recents">
        {notes.map((r) => (
          <button key={r.path} className="recent" {...press(r.path)} onClick={() => void openEntry({ path: r.path, is_dir: false })}>
            <span className="one recent-title">{title(r.path)}</span>
            <span className="one recent-line">{plainText(r.line) || (r.locked ? "加密内容" : "空白笔记")}</span>
            <span className="recent-foot">{when(r.at)}{r.todos > 0 && <span>{r.todos} 件待办</span>}{r.locked && <Lock size={12} aria-label="有加密内容" />}</span>
          </button>
        ))}
      </div>
      <h2 className="group group-all">全部</h2>
    </>
  );
}

/** 路径最多占两行，每行的高度见样式里的 .crumb。 */
const TWO_LINES = 2 * 36;

/** 标题上方的路径，点哪一层就回到哪一层。两行放不下时省略中间几层，点“…”列出全部。 */
function Crumbs({ path, root }: { path: string; root: string }) {
  const open = useAppStore((s) => s.sheet === "levels");
  const { openSheet, closeSheet, backTo } = useAppStore.getState();
  const nav = useRef<HTMLElement>(null);
  const [top, setTop] = useState(0);
  /** 省略了几层。总是留着笔记本和上一级。 */
  const [hidden, setHidden] = useState(0);
  const dirs: string[] = [];
  for (let dir = path; inside(dir, root); dir = dirname(dir)) dirs.unshift(dir);
  const above = dirs.slice(0, -1);
  useLayoutEffect(() => {
    if (hidden < above.length - 2 && (nav.current?.clientHeight ?? 0) > TWO_LINES) setHidden(hidden + 1);
  }, [hidden, above.length]);
  useEffect(() => {
    // 转屏后宽度变了，重新排。
    const again = () => setHidden(0);
    window.addEventListener("resize", again);
    return () => window.removeEventListener("resize", again);
  }, []);
  const show = () => {
    const app = document.querySelector(".app")?.getBoundingClientRect().top ?? 0;
    setTop((nav.current?.getBoundingClientRect().bottom ?? 0) - app);
    openSheet("levels");
  };
  return (
    <>
      <nav ref={nav} className="crumbs" aria-label="所在位置">
        {above.map((dir, i) => {
          if (i > 1 && i <= hidden) return null;
          const more = i === 1 && hidden > 0;
          return (
            <span key={dir} className="crumb">
              {more
                ? <button aria-label={`还有 ${hidden} 层文件夹`} aria-haspopup="menu" aria-expanded={open} onClick={show}>…</button>
                : <button onClick={() => backTo(dir)}>{i === 0 && <BookBadge name={basename(dir)} />}<span className="one">{basename(dir)}</span></button>}
              {i < above.length - 1 && <ChevronRight size={16} strokeWidth={2} className="c-muted" />}
            </span>
          );
        })}
      </nav>
      {open && createPortal(
        <>
          <div className="scrim clear" onClick={closeSheet} />
          <div className="levels" role="menu" aria-label="跳到上级文件夹" style={{ top }}>
            {dirs.map((dir, i) => {
              const here = dir === path;
              return (
                <button key={dir} role="menuitem" aria-current={here || undefined} style={{ paddingLeft: 16 + Math.min(i, 5) * 14 }} onClick={() => (here ? closeSheet() : backTo(dir))}>
                  {i === 0 ? <BookBadge name={basename(dir)} /> : <Folder size={21} strokeWidth={1.9} className="c-folder" />}
                  <span className="one">{basename(dir)}</span>
                  {here && <Check size={18} className="c-accent" />}
                </button>
              );
            })}
          </div>
        </>,
        document.querySelector(".app") ?? document.body,
      )}
    </>
  );
}

export function DirScreen({ path, home }: { path: string; home: boolean }) {
  const { openSheet, openEntry, push, showToast } = useAppStore.getState();
  const treeRev = useAppStore((s) => s.treeRev);
  const workspacePath = useAppStore((s) => s.workspacePath) ?? "";
  const sync = useBookSync(workspacePath);
  const line = syncLine(sync, when);
  // 文件系统和 Git 对同一个名字可能用不同的 Unicode 写法。
  const conflicts = (sync.status?.changes ?? []).filter((c) => c.conflict).map((c) => `${workspacePath}/${c.path}`.normalize());
  const conflicted = (e: Entry) => conflicts.some((c) => (e.is_dir ? c.startsWith(`${e.path.normalize()}/`) : c === e.path.normalize()));
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [recent, setRecent] = useState(() => (home ? reorder(recents.get(path) ?? [], path) : []));
  const listRef = useRef<HTMLDivElement>(null);
  const picked = useAppStore((s) => s.picked);
  const pick = (list: string[] | null) => useAppStore.setState({ picked: list });
  const toggle = (path: string) => useAppStore.setState(({ picked: now }) => ({
    picked: now && (now.includes(path) ? now.filter((p) => p !== path) : [...now, path]),
  }));
  const press = useLongPress((e: Entry) => { if (!picked) openSheet("more", { path: e.path, isDir: e.is_dir }); });
  // 离开这一页就结束多选。
  useEffect(() => () => useAppStore.setState({ picked: null }), []);

  useEffect(() => {
    let live = true;
    const overview = !home ? null : bookOverview(path).then((o) => {
      recents.set(path, o.recent);
      if (live) setRecent(o.recent);
    }, () => {});
    const settled = overview && !recents.has(path) ? Promise.race([overview, new Promise((r) => window.setTimeout(r, RECENT_WAIT))]) : null;
    browse(path).then(async (list) => { await settled; return list; }).then(
      (list) => {
        if (!live) return;
        setEntries(inOrder(list));
        // 同步时别处删掉的，不再算选中。
        const now = useAppStore.getState().picked;
        const left = now?.filter((p) => list.some((e) => e.path === p));
        if (now && left && left.length < now.length) useAppStore.setState({ picked: left });
      },
      (e) => { if (live) { setEntries([]); showToast(String(e), "error"); } },
    );
    return () => { live = false; };
  }, [path, home, treeRev, showToast]);

  const loaded = entries !== null;
  useEffect(() => {
    if (loaded && listRef.current) listRef.current.scrollTop = scrolls.get(path) ?? 0;
  }, [loaded, path]);

  return (
    <div className={`screen ${picked ? "picking" : ""}`}>
      {picked && (
        <div className={`pick-bar ${home ? "tall" : ""}`}>
          <button onClick={() => pick(null)}>取消</button>
          <span className="one row-main" role="status">已选 {picked.length} 项</span>
          <button onClick={() => pick(picked.length === entries?.length ? [] : (entries ?? []).map((e) => e.path))}>{picked.length === entries?.length ? "全不选" : "全选"}</button>
        </div>
      )}
      <div className="scroll" ref={listRef} onScroll={(e) => scrolls.set(path, e.currentTarget.scrollTop)}>
        {home ? (
          <>
            <div className="home-head">
              <button className="home-badge" tabIndex={-1} aria-hidden="true" onClick={() => openSheet("books")}><BookBadge name={basename(path)} /></button>
              <div className="home-names">
                <h1>
                  <button aria-haspopup="dialog" aria-label={`切换笔记本，当前是 ${basename(path)}`} onClick={() => openSheet("books")}>
                    <span className="one">{basename(path)}</span><ChevronDown size={20} strokeWidth={2.2} className="c-soft" />
                  </button>
                </h1>
                <button className={`home-status tone-${line.tone}`} onClick={() => push({ kind: "sync" })}>
                  {sync.status?.remote ? <RefreshCw size={13} className={sync.phase ? "spin" : ""} /> : <Smartphone size={13} />}
                  <span className="one">{line.text}</span>
                </button>
              </div>
              <button className="tap c-soft" aria-label="笔记助手" onClick={() => openChat(null)}><Bot size={23} strokeWidth={1.9} /></button>
              <button className="tap c-soft" aria-label="分享这个笔记本" onClick={() => openSheet("share", { path, isDir: true })}><Share2 size={21} strokeWidth={1.9} /></button>
              <button className="tap c-soft" aria-label="设置" onClick={() => push({ kind: "settings" })}><Settings size={22} strokeWidth={1.9} /></button>
            </div>
            {entries && recent.length > 0 && <RecentNotes notes={recent} />}
          </>
        ) : (
          <>
            <TopBar>
              <button className="tap c-soft" aria-label="笔记助手" onClick={() => openChat(null)}><Bot size={23} strokeWidth={1.9} /></button>
              <button className="tap c-soft" aria-label="分享这个文件夹" onClick={() => openSheet("share", { path, isDir: true })}><Share2 size={21} strokeWidth={1.9} /></button>
              <button className="tap c-soft" aria-label="设置" onClick={() => push({ kind: "settings" })}><Settings size={22} strokeWidth={1.9} /></button>
            </TopBar>
            <Crumbs path={path} root={workspacePath} />
            <h1 className="page-title">{basename(path)}</h1>
          </>
        )}
        {entries?.length === 0 && <p className="empty">{home ? "还没有笔记。" : "这里还没有笔记。"}<br />点右下角的加号，记下第一条。</p>}
        {entries?.map((e) => {
          const on = !!picked?.includes(e.path);
          return (
          <button key={e.path} className="row" {...press(e)} {...(picked && { role: "checkbox", "aria-checked": on })}
            onClick={() => (picked ? toggle(e.path) : void openEntry(e))}>
            {picked && <span className={`pick-dot ${on ? "on" : ""}`}>{on && <Check size={16} strokeWidth={3} />}</span>}
            <EntryIcon entry={e} />
            <span className="row-main">
              <span className="one row-name">{e.name}</span>
              {(e.todos > 0 || e.locked) && <span className="row-sub"><NoteMarks {...e} /></span>}
            </span>
            {conflicted(e) && <span className="row-conflict"><GitBranch size={14} />有冲突</span>}
            <span className="row-right">{e.is_dir ? `${e.items} 项` : when(e.mtime)}</span>
            {e.is_dir && !picked && <ChevronRight size={18} strokeWidth={1.9} className="c-muted row-go" />}
          </button>
          );
        })}
      </div>
      {picked ? (
        <div className="dock">
          <div className="dock-group">
            <button disabled={!picked.length} onClick={() => openSheet("move")}><FolderInput size={20} />移动</button>
            <button className="c-bad" disabled={!picked.length} onClick={() => openSheet("remove")}><Trash2 size={20} />删除</button>
          </div>
        </div>
      ) : <div className="dock">
        <button className="dock-search" onClick={() => push({ kind: "search" })}><Search size={20} strokeWidth={1.9} />搜索笔记</button>
        <button className="fab" aria-label="新建" onClick={() => openSheet("capture", { path, isDir: true })}><Plus size={25} strokeWidth={1.9} /></button>
      </div>}
    </div>
  );
}
