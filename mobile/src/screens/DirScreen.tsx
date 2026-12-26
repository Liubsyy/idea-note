import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Ellipsis, File, FileText, Folder, FolderPlus, Image, Lock, Plus, Search, Smartphone } from "lucide-react";
import { TopBar } from "../components/shell/TopBar";
import { basename, browse, dirname, isImageFile, isMarkdownFile, type Entry } from "../lib/fs";
import { placeName, useAppStore } from "../store/useAppStore";

// 返回上一级时回到原来的滚动位置。
const scrolls = new Map<string, number>();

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

/** 待办数和加密标记，列表和“最近改过”共用。 */
export function NoteMarks({ todos, locked }: { todos: number; locked: boolean }) {
  return (
    <>
      {todos > 0 && <span>{todos} 件待办</span>}
      {locked && <span className="row-lock"><Lock size={13} />有加密内容</span>}
    </>
  );
}

export function DirScreen({ path, home }: { path: string; home: boolean }) {
  const { openSheet, openEntry, push, openPrompt, addFolder, showToast } = useAppStore.getState();
  const treeRev = useAppStore((s) => s.treeRev);
  const workspacePath = useAppStore((s) => s.workspacePath) ?? "";
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    browse(path).then(
      (list) => live && setEntries(inOrder(list)),
      (e) => { if (live) { setEntries([]); showToast(String(e), "error"); } },
    );
    return () => { live = false; };
  }, [path, treeRev, showToast]);

  const loaded = entries !== null;
  useEffect(() => {
    if (loaded && listRef.current) listRef.current.scrollTop = scrolls.get(path) ?? 0;
  }, [loaded, path]);

  const newFolder = () =>
    openPrompt({ title: "新建文件夹", defaultValue: "", onSubmit: (name) => {
      if (!name.trim()) throw new Error("请填写名字");
      return addFolder(path, name);
    } });

  const parent = dirname(path);
  const above = [basename(workspacePath), ...(parent === workspacePath ? [] : placeName(parent).split("/"))].join(" / ");
  return (
    <div className="screen">
      <div className="scroll" ref={listRef} onScroll={(e) => scrolls.set(path, e.currentTarget.scrollTop)}>
        {home ? (
          <>
            <div className="home-head">
              <h1>
                <button aria-haspopup="dialog" aria-label={`切换笔记本，当前是 ${basename(path)}`} onClick={() => openSheet("books")}>
                  <span className="one">{basename(path)}</span><ChevronDown size={24} strokeWidth={2.2} className="c-soft" />
                </button>
              </h1>
              <button className="tap c-soft" aria-label="新建文件夹" onClick={newFolder}><FolderPlus size={23} strokeWidth={1.9} /></button>
            </div>
            <p className="home-status"><Smartphone size={15} />只存在这台手机上</p>
          </>
        ) : (
          <>
            <TopBar label={above}>
              <button className="tap c-soft" aria-label="新建文件夹" onClick={newFolder}><FolderPlus size={22} strokeWidth={1.9} /></button>
              <button className="tap c-soft" aria-label="文件夹操作" onClick={() => openSheet("more", { path, isDir: true })}><Ellipsis size={22} /></button>
            </TopBar>
            <h1 className="page-title">{basename(path)}</h1>
          </>
        )}
        {entries?.length === 0 && <p className="empty">{home ? "还没有笔记。" : "这里还没有笔记。"}<br />点右下角的加号，记下第一条。</p>}
        {entries?.map((e) => (
          <button key={e.path} className="row" onClick={() => void openEntry(e)}>
            <EntryIcon entry={e} />
            <span className="row-main">
              <span className="one row-name">{e.name}</span>
              {(e.todos > 0 || e.locked) && <span className="row-sub"><NoteMarks {...e} /></span>}
            </span>
            <span className="row-right">{e.is_dir ? `${e.items} 项` : when(e.mtime)}</span>
            {e.is_dir && <ChevronRight size={18} strokeWidth={1.9} className="c-muted row-go" />}
          </button>
        ))}
      </div>
      <div className="dock">
        <button className="dock-search" onClick={() => push({ kind: "search" })}><Search size={20} strokeWidth={1.9} />搜索笔记</button>
        <button className="fab" aria-label="记一条" onClick={() => openSheet("capture", { path, isDir: true })}><Plus size={25} strokeWidth={1.9} /></button>
      </div>
    </div>
  );
}
