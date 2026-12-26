import { useEffect, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { openSearchPanel } from "@codemirror/search";
import { selectAll } from "@codemirror/commands";
import {
  BookOpen, Check, ClipboardPaste, CodeXml, Copy, Folder, FolderInput, Image, Lock, Notebook, Pencil, Plus,
  Replace, Scissors, Search, SquareCheckBig, TextSelect, Trash2, Type,
} from "lucide-react";
import { getActiveView } from "../../lib/codemirror/activeView";
import { copyEditorSelectionSafe } from "../../lib/codemirror/resourceClipboard";
import { openSearchWithReplace } from "../../lib/codemirror/searchPanel";
import { copyText } from "../../lib/clipboard";
import { pasteEditorClipboard, pickCaptureImage } from "../../lib/attachments";
import { encryptInlineSelection, encryptSelection, lockNow } from "../../lib/crypto/commands";
import { basename, bookOverview, dirname, isMarkdownFile, listFolders, type Folder as FolderRow } from "../../lib/fs";
import { extractOutline } from "../../lib/outline";
import { countWords } from "../../lib/plainText";
import { placeName, targetPath, title, useAppStore } from "../../store/useAppStore";
import { useVaultStore } from "../../store/useVaultStore";

export function Sheets() {
  const sheet = useAppStore((s) => s.sheet);
  const close = useAppStore((s) => s.closeSheet);
  if (!sheet) return null;
  const Body = { books: Books, newBook: NewBook, capture: Capture, outline: Outline, more: More, move: Move, remove: Remove, selection: Selection }[sheet];
  return (
    <>
      <div className="scrim" onClick={close} />
      <div key={sheet} className="sheet" role="dialog" aria-modal="true">
        <div className="grip" />
        <Body />
      </div>
    </>
  );
}

function Item({ icon, label, hint, danger, disabled, on, onClick }: {
  icon?: React.ReactNode; label: string; hint?: string; danger?: boolean; disabled?: boolean; on?: boolean; onClick: () => void;
}) {
  return (
    <button
      className={`item ${danger ? "danger" : ""}`}
      disabled={disabled}
      // 不抢走编辑器的焦点和选区。
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {icon}
      <span className="item-label one">{label}</span>
      {hint && <span className="item-hint">{hint}</span>}
      {on && <Check size={20} className="c-accent" />}
    </button>
  );
}

const fail = (what: string) => (e: unknown) =>
  useAppStore.getState().showToast(`${what}：${e instanceof Error ? e.message : String(e)}`, "error");

function Books() {
  const books = useAppStore((s) => s.books);
  const current = useAppStore((s) => s.workspacePath);
  const { openBook, openSheet, closeSheet } = useAppStore.getState();
  return (
    <>
      <h2>笔记本</h2>
      <div className="sheet-list">
        {books.map((b) => {
          const on = b.path === current;
          return (
            <button key={b.path} className={`book ${on ? "on" : ""}`} aria-pressed={on} onClick={() => (on ? closeSheet() : void openBook(b).catch(fail("打不开笔记本")))}>
              <Notebook size={24} strokeWidth={1.7} className="c-folder" />
              <span className="row-main"><span className="one book-name">{b.name}</span><span className="one book-place">只存在这台手机上</span></span>
            </button>
          );
        })}
        <div className="sheet-line" />
        <Item icon={<Plus size={22} className="c-accent" />} label="新建空笔记本" onClick={() => openSheet("newBook")} />
      </div>
    </>
  );
}

function NewBook() {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await useAppStore.getState().newBook(name);
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  };
  return (
    <form className="sheet-form" onSubmit={(e) => void submit(e)}>
      <h2>新建空笔记本</h2>
      <label className="field-label">名字<input ref={input} className="field" value={name} onChange={(e) => { setName(e.target.value); setError(""); }} /></label>
      {error ? <p className="form-error">{error}</p> : <p className="form-hint">存在这台手机上，每个笔记本是一个单独的文件夹。</p>}
      <button className="primary" disabled={!name.trim() || busy}>新建</button>
    </form>
  );
}

const DRAFT_KEY = "idea-note-mobile:capture-draft";

function Capture() {
  const start = useAppStore((s) => s.target?.path ?? s.workspacePath ?? "");
  const root = useAppStore((s) => s.workspacePath ?? "");
  const [text, setText] = useState(() => localStorage.getItem(DRAFT_KEY) ?? "");
  const [to, setTo] = useState({ path: start, append: false });
  const [folders, setFolders] = useState<FolderRow[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    area.current?.focus();
    listFolders(root).then(setFolders, fail("读取文件夹失败"));
    bookOverview(root).then((o) => setRecent(o.recent.slice(0, 2).map((r) => r.path)), fail("读取笔记失败"));
  }, [root]);

  // 误关面板或应用被系统结束，写了一半的内容都还在。
  const change = (value: string) => {
    setText(value);
    if (value) localStorage.setItem(DRAFT_KEY, value);
    else localStorage.removeItem(DRAFT_KEY);
  };
  // 选图时面板一直开着，但文字可能又改过，所以取输入框里现在的内容。
  const add = (piece: string) => {
    const now = area.current?.value ?? text;
    change(now + (now && !now.endsWith("\n") ? "\n" : "") + piece);
    requestAnimationFrame(() => {
      const el = area.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      el.scrollTop = el.scrollHeight;
    });
  };
  const addImage = () => void pickCaptureImage().then((link) => link && add(`![](<${link}>)\n`), fail("插入图片失败"));
  const save = async () => {
    if (busy) return;
    if (!text.trim()) return useAppStore.getState().showToast("先写点什么");
    setBusy(true);
    try {
      await useAppStore.getState().capture(text, to.path, to.append);
      localStorage.removeItem(DRAFT_KEY);
    } catch (e) {
      fail("保存失败")(e);
      setBusy(false);
    }
  };
  // 当前目录排在最前，然后是根目录和其他目录，最后是最近改过的两篇笔记。
  const places = [
    ...[...new Set([start, root, ...folders.map((f) => f.path)])].map((path) => ({ path, append: false, label: `存到 ${placeName(path)}` })),
    ...recent.map((path) => ({ path, append: true, label: `追加到「${title(path)}」` })),
  ];
  return (
    <div className="capture">
      <textarea ref={area} value={text} onChange={(e) => change(e.target.value)} rows={6} placeholder="想到什么写什么，第一行会当作标题" aria-label="记一条" />
      <div className="places">
        {places.map((p) => {
          const on = p.path === to.path;
          return <button key={p.path} className={on ? "on" : ""} aria-pressed={on} onClick={() => setTo(p)}>{p.label}</button>;
        })}
      </div>
      <div className="capture-foot">
        <button className="tap" aria-label="加一条任务" onClick={() => add("- [ ] ")}><SquareCheckBig size={22} strokeWidth={1.9} /></button>
        <button className="tap" aria-label="插入图片" onClick={addImage}><Image size={22} strokeWidth={1.9} /></button>
        <span className="row-main" />
        <button className="primary small" aria-disabled={!text.trim() || busy} onClick={() => void save()}>保存</button>
      </div>
    </div>
  );
}

function FolderList({ root, current, exclude, onPick }: { root: string; current: string; exclude?: string; onPick: (path: string) => void }) {
  const [folders, setFolders] = useState<FolderRow[]>([]);
  useEffect(() => { listFolders(root).then(setFolders, fail("读取文件夹失败")); }, [root]);
  const rows = [{ name: basename(root), path: root, depth: -1 }, ...folders]
    .filter((f) => !exclude || (f.path !== exclude && !f.path.startsWith(`${exclude}/`)));
  return (
    <div className="sheet-list">
      {rows.map((f) => (
        <div key={f.path} style={{ paddingLeft: (f.depth + 1) * 20 }}>
          <Item icon={f.depth < 0 ? <BookOpen size={21} className="c-folder" /> : <Folder size={21} className="c-folder" />} label={f.name} on={f.path === current} onClick={() => onPick(f.path)} />
        </div>
      ))}
    </div>
  );
}

function Outline() {
  const content = useAppStore((s) => s.content);
  const close = useAppStore((s) => s.closeSheet);
  const items = extractOutline(content);
  const jump = (line: number) => {
    close();
    const view = getActiveView();
    if (!view) return;
    const pos = view.state.doc.line(Math.min(line + 1, view.state.doc.lines)).from;
    // 只滚动，不移动光标，和电脑版大纲一样。
    view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "start" }) });
  };
  return (
    <>
      <h2>大纲</h2>
      {items.length === 0 && <p className="empty small">这篇笔记还没有标题。</p>}
      <div className="sheet-list">
        {items.map((i) => (
          <button key={i.line} className={`outline-row l${i.level}`} style={{ paddingLeft: 24 + (i.level - 1) * 18 }} onClick={() => jump(i.line)}>
            <span className="one">{i.text}</span>
          </button>
        ))}
      </div>
    </>
  );
}

function More() {
  const content = useAppStore((s) => s.content);
  const target = useAppStore((s) => s.target);
  const { openSheet, closeSheet, openPrompt, renameTarget, setMode } = useAppStore.getState();
  const path = targetPath();
  if (!path) return null;
  const isDir = !!target?.isDir;
  const name = isDir ? basename(path) : title(path);
  const rename = () => {
    // 面板先关，对象要留到提交时用。
    useAppStore.setState({ sheet: null });
    openPrompt({ title: isDir ? "重命名文件夹" : "重命名笔记", defaultValue: name, onSubmit: (value) => {
      useAppStore.setState({ target });
      return renameTarget(value);
    } });
  };
  return (
    <>
      <div className="sheet-head">
        <h2 className="one">{name}</h2>
        <p className="one">{isDir ? placeName(dirname(path)) : `${placeName(dirname(path))}，${countWords(content)} 字`}</p>
      </div>
      <Item icon={<Pencil size={21} />} label="重命名" onClick={rename} />
      <Item icon={<FolderInput size={21} />} label="移到其他目录" onClick={() => openSheet("move")} />
      {!isDir && isMarkdownFile(path) && <Item icon={<CodeXml size={21} />} label="编辑 Markdown 源码" onClick={() => { closeSheet(); void setMode("source"); }} />}
      <Item icon={<Trash2 size={21} />} label={isDir ? "删除文件夹" : "删除笔记"} danger onClick={() => openSheet("remove")} />
    </>
  );
}

function Move() {
  const target = useAppStore((s) => s.target);
  const root = useAppStore((s) => s.workspacePath ?? "");
  const path = targetPath();
  if (!path) return null;
  return (
    <>
      <h2>移到</h2>
      <FolderList root={root} current={dirname(path)} exclude={target?.isDir ? path : undefined}
        onPick={(dir) => void useAppStore.getState().moveTarget(dir).catch(fail("移动失败"))} />
    </>
  );
}

function Remove() {
  const target = useAppStore((s) => s.target);
  const { closeSheet, removeTarget } = useAppStore.getState();
  const [busy, setBusy] = useState(false);
  const path = targetPath();
  if (!path) return null;
  const remove = () => {
    setBusy(true);
    void removeTarget().catch((e) => { setBusy(false); fail("删除失败")(e); });
  };
  return (
    <div className="sheet-form">
      <h2>删除「{title(path)}」？</h2>
      <p className="c-soft">{target?.isDir ? "文件夹里的所有笔记和文件会一起从这台手机上删除，不能撤销。" : "这篇笔记会从这台手机上删除，不能撤销。"}</p>
      <button className="primary bad" disabled={busy} onClick={remove}>删除</button>
      <button className="plain" onClick={closeSheet}>取消</button>
    </div>
  );
}

/** 电脑版右键菜单里的命令。 */
function Selection() {
  const close = useAppStore((s) => s.closeSheet);
  const unlocked = useVaultStore((s) => !!s.status?.initialized && !s.status.locked);
  const view = getActiveView();
  if (!view) return null;
  const range = view.state.selection.main;
  const has = !range.empty;
  const writable = !view.state.readOnly;
  const oneLine = has && view.state.doc.lineAt(range.from).number === view.state.doc.lineAt(range.to).number;
  const run = (fn: (v: EditorView) => void) => () => { close(); fn(view); };
  return (
    <div className="sheet-list">
      {writable && <Item icon={<Scissors size={21} />} label="剪切" disabled={!has} onClick={run((v) => {
        void copyText(v.state.selection.ranges.filter((r) => !r.empty).map((r) => v.state.sliceDoc(r.from, r.to)).join("\n"));
        v.dispatch(v.state.replaceSelection(""), { scrollIntoView: true });
        v.focus();
      })} />}
      <Item icon={<Copy size={21} />} label="复制" disabled={!has} onClick={run((v) => copyEditorSelectionSafe(v))} />
      <Item icon={<Type size={21} />} label="仅复制文本" disabled={!has} onClick={run((v) => copyEditorSelectionSafe(v, true))} />
      {writable && <Item icon={<ClipboardPaste size={21} />} label="粘贴" onClick={run((v) => void pasteEditorClipboard(v).catch(fail("粘贴失败")))} />}
      <Item icon={<TextSelect size={21} />} label="全选" onClick={run((v) => { selectAll(v); v.focus(); })} />
      <Item icon={<Search size={21} />} label="查找" onClick={run((v) => void openSearchPanel(v))} />
      {writable && <>
        <Item icon={<Replace size={21} />} label="替换" onClick={run((v) => void openSearchWithReplace(v))} />
        <Item icon={<Lock size={21} />} label="整块加密" disabled={!has} onClick={run((v) => void encryptSelection(v))} />
        <Item icon={<Lock size={21} />} label="行内加密" disabled={!oneLine} onClick={run((v) => void encryptInlineSelection(v))} />
      </>}
      <Item icon={<Lock size={21} />} label="立即上锁" disabled={!unlocked} onClick={run((v) => void lockNow(v))} />
    </div>
  );
}
