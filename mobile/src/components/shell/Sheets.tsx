import { useEffect, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { openSearchPanel } from "@codemirror/search";
import { selectAll } from "@codemirror/commands";
import {
  BookOpen, Check, ClipboardPaste, CloudDownload, CodeXml, Copy, Ellipsis, Folder, FolderInput, Image, ListChecks, Lock, Pencil, Plus,
  Replace, Scissors, Search, Share2, SquareCheckBig, TextSelect, Trash2, Type,
} from "lucide-react";
import { getActiveView } from "../../lib/codemirror/activeView";
import { copyEditorSelectionSafe } from "../../lib/codemirror/resourceClipboard";
import { openSearchWithReplace } from "../../lib/codemirror/searchPanel";
import { copyText } from "../../lib/clipboard";
import { pasteEditorClipboard, pickCaptureImage } from "../../lib/attachments";
import { encryptInlineSelection, encryptSelection, lockNow } from "../../lib/crypto/commands";
import { basename, bookOverview, dirname, isMarkdownFile, listFolders, type Book, type Folder as FolderRow } from "../../lib/fs";
import { FILE_TYPES, fullFileName, typedExtension } from "../../lib/newFile";
import { shortUrl } from "../../lib/git";
import { removeRisk, sameName, type RemoveRisk } from "../../lib/removeBook";
import { extractOutline } from "../../lib/outline";
import { countWords } from "../../lib/plainText";
import { BookBadge } from "./BookBadge";
import { ChatModel, Chats } from "./ChatSheets";
import { AttachmentDir, ImageDir } from "./FileDirSheet";
import { RunOutput } from "./RunOutput";
import { ShareSheet } from "./ShareSheet";
import { inside, placeName, targetPath, title, useAppStore } from "../../store/useAppStore";
import { openRemote } from "../../store/useAccountStore";
import { useBookSync, useSyncStore } from "../../store/useSyncStore";
import { useVaultStore } from "../../store/useVaultStore";

export function Sheets() {
  const sheet = useAppStore((s) => s.sheet);
  const close = useAppStore((s) => s.closeSheet);
  // 长按列表里的一项弹出的菜单在屏幕中间；笔记页右上角“…”的仍从底部出来。
  const middle = useAppStore((s) => {
    const top = s.stack[s.stack.length - 1];
    return s.sheet === "more" && !!s.target && !(top && "path" in top && top.path === s.target.path);
  });
  // levels 是文件夹页顶部的下拉列表，由 DirScreen 显示。
  if (!sheet || sheet === "levels") return null;
  const Body = { books: Books, newBook: NewBook, bookMore: BookMore, removeBook: RemoveBook, capture: Create, outline: Outline, more: More, move: Move, remove: Remove, selection: Selection, run: RunOutput, share: ShareSheet, chats: Chats, chatModel: ChatModel, imageDir: ImageDir, attachmentDir: AttachmentDir }[sheet];
  return (
    <>
      <div className="scrim" onClick={close} />
      <div key={sheet} className={`sheet ${middle ? "middle" : ""}`} role="dialog" aria-modal="true">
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
            <div key={b.path} className={`book-row ${on ? "on" : ""}`}>
              <button className="book" aria-pressed={on} onClick={() => (on ? closeSheet() : void openBook(b).catch(fail("打不开笔记本")))}>
                <BookBadge name={b.name} />
                <span className="row-main"><span className="one book-name">{b.name}</span><span className="one book-place">{bookPlace(b)}</span></span>
              </button>
              <button className="tap c-soft" aria-label={`「${b.name}」的更多操作`} onClick={() => openSheet("bookMore", { path: b.path, isDir: true })}><Ellipsis size={22} /></button>
            </div>
          );
        })}
        <div className="sheet-line" />
        <Item icon={<CloudDownload size={22} className="c-accent" />} label="克隆远程仓库" onClick={() => openRemote("clone")} />
        <Item icon={<Plus size={22} className="c-accent" />} label="新建空笔记本" onClick={() => openSheet("newBook")} />
      </div>
    </>
  );
}

const bookPlace = (book: Book) => (book.remote ? shortUrl(book.remote) : "只存在这台手机上");

const useTargetBook = () => useAppStore((s) => s.books.find((b) => b.path === s.target?.path));

function BookMore() {
  const book = useTargetBook();
  const { phase } = useBookSync(book?.path ?? null);
  if (!book) return null;
  const rename = () => {
    const { openPrompt, renameBook } = useAppStore.getState();
    useAppStore.setState({ sheet: null, target: null });
    openPrompt({
      title: "重命名笔记本", subtitle: book.remote ? "只改手机上的名字，远程仓库不变" : undefined, icon: "folder",
      placeholder: "笔记本的名字", confirmLabel: "保存", defaultValue: book.name, onSubmit: (name) => renameBook(book, name),
    });
  };
  return (
    <>
      <div className="sheet-head">
        <h2 className="one">{book.name}</h2>
        <p className="one">{bookPlace(book)}</p>
      </div>
      <Item icon={<Pencil size={21} />} label="重命名" hint={phase && "同步完再改"} disabled={!!phase} onClick={rename} />
      <Item icon={<Trash2 size={21} />} label="从手机上删除" danger onClick={() => useAppStore.getState().openSheet("removeBook")} />
    </>
  );
}

/** 删除笔记本。有没有别的副本，决定怎么提醒。 */
function RemoveBook() {
  const book = useTargetBook();
  const path = book?.path ?? "";
  const { phase, error } = useBookSync(path);
  /** 还在检查时是 null。 */
  const [risk, setRisk] = useState<RemoveRisk | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  // 同步结束后重新检查。
  useEffect(() => {
    if (!path || phase) return;
    let live = true;
    void useSyncStore.getState().refresh(path).then((status) => live && setRisk(removeRisk(status)));
    return () => { live = false; };
  }, [path, phase]);
  if (!book) return null;
  const remove = () => {
    setBusy(true);
    void useAppStore.getState().removeBook(book).catch((e) => { setBusy(false); fail("删除失败")(e); });
  };
  const place = book.remote && shortUrl(book.remote);
  const sure = risk?.kind === "only" ? sameName(typed, book.name) : !!risk;
  return (
    <div className="sheet-form">
      <h2>从手机上删除「{book.name}」？</h2>
      {phase ? <p className="c-soft" role="status">{phase}…</p>
        : !risk ? <p className="c-soft" role="status">正在检查有没有没同步的修改…</p>
        : risk.kind === "synced" ? <p className="c-soft">只删除手机上的这一份。{place} 上还有，以后可以重新克隆。</p>
        : risk.kind === "unsynced" ? (
          <>
            <p className="c-soft">有 {risk.total} 处修改还没同步，删除后找不回来：{risk.names.join("、")}{risk.total > risk.names.length && " 等"}。</p>
            {error && <p className="form-error" role="alert">没有同步：{error}</p>}
          </>
        ) : (
          <>
            <p className="c-soft">{book.remote ? "没能确认其他地方还有这些笔记。" : "这些笔记只存在这台手机上。"}删除后找不回来。</p>
            <label className="field-label">输入笔记本的名字来确认
              <input className="field" placeholder={book.name} autoCapitalize="off" autoCorrect="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
            </label>
          </>
        )}
      {risk?.kind === "unsynced" && <button className="primary" disabled={busy || !!phase} onClick={() => void useSyncStore.getState().sync(path)}>先同步</button>}
      <button className="primary bad" disabled={busy || !!phase || !sure} onClick={remove}>{risk?.kind === "unsynced" ? "不同步，直接删除" : "删除"}</button>
      <button className="plain" onClick={useAppStore.getState().closeSheet}>取消</button>
    </div>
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
      {error ? <p className="form-error">{error}</p> : <p className="form-hint">先存在这台手机上，之后可以在同步页关联远程仓库。</p>}
      <button className="primary" disabled={!name.trim() || busy}>新建</button>
    </form>
  );
}

const DRAFT_KEY = "idea-note-mobile:capture-draft";

type Kind = "note" | "file" | "folder";
const KINDS: [Kind, string][] = [["note", "笔记"], ["file", "文件"], ["folder", "文件夹"]];

/** 右下角加号的面板。默认就是写笔记，其他两种切换过去。 */
function Create() {
  const [kind, setKind] = useState<Kind>("note");
  return (
    <>
      <div className="themes kinds" role="radiogroup" aria-label="新建什么">
        {KINDS.map(([value, label]) => (
          // 不先收起键盘，换过去后由新的输入框接着用。
          <button key={value} role="radio" aria-checked={kind === value} onMouseDown={(e) => e.preventDefault()} onClick={() => setKind(value)}>{label}</button>
        ))}
      </div>
      {kind === "note" ? <Capture /> : <NewEntry key={kind} folder={kind === "folder"} />}
    </>
  );
}

/** 新建文件或文件夹，建在当前打开的文件夹里。 */
function NewEntry({ folder }: { folder: boolean }) {
  const dir = useAppStore((s) => s.target?.path ?? s.workspacePath ?? "");
  const [name, setName] = useState("");
  const [type, setType] = useState(FILE_TYPES[0]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const typed = typedExtension(name);
  const placeholder = folder ? "文件夹的名字" : "文件的名字";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError("");
    const { addFile, addFolder, closeSheet, showToast } = useAppStore.getState();
    try {
      if (folder) {
        await addFolder(dir, name);
        closeSheet();
        showToast(`已新建「${name.trim()}」`, "success");
      } else {
        await addFile(dir, fullFileName(name, type));
        // 新文件是空的，直接把光标放进去，键盘接着用。
        requestAnimationFrame(() => getActiveView()?.focus());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusy(false);
  };
  return (
    <form className="sheet-form new-entry" onSubmit={(e) => void submit(e)}>
      <div className={`field name-field ${error ? "wrong" : ""}`} onClick={() => input.current?.focus()}>
        <input ref={input} value={name} onChange={(e) => { setName(e.target.value); setError(""); }} enterKeyHint="done"
          autoCapitalize="off" autoCorrect="off" spellCheck={false}
          placeholder={placeholder} aria-label={placeholder} />
        {/* 后缀紧跟在名字后面，用同样的字占出名字的宽度。 */}
        {!folder && !typed && <span className="name-ext" aria-hidden="true"><i>{name || placeholder}</i>.{type}</span>}
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!folder && (
        <>
          <div className="chips" role="group" aria-label="文件类型">
            {FILE_TYPES.map((t) => {
              const on = (typed || type) === t;
              return <button key={t} type="button" className={on ? "on" : ""} aria-pressed={on} onMouseDown={(e) => e.preventDefault()} onClick={() => {
                setType(t);
                setError("");
                // 名字里写过扩展名的，一起换掉。
                if (typed) setName(name.trim().slice(0, -typed.length - 1));
              }}>{t}</button>;
            })}
          </div>
          <span className="form-hint">其他类型直接写在名字里，如 a.toml</span>
        </>
      )}
      <div className="new-foot">
        <span className="one row-main c-soft">建在「{basename(dir)}」里</span>
        <button className="primary small" disabled={busy || !name.trim()} onMouseDown={(e) => e.preventDefault()}>{folder ? "新建" : "新建并打开"}</button>
      </div>
    </form>
  );
}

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
  const addImage = () => void pickCaptureImage(to.append ? dirname(to.path) : to.path).then((link) => link && add(`![](<${link}>)\n`), fail("插入图片失败"));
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
  // 当前目录排在最前，然后是根目录和其他目录，最后是最近打开或改过的两篇笔记。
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

function FolderList({ root, current, exclude, onPick }: { root: string; current: string; exclude: string[]; onPick: (path: string) => void }) {
  const [folders, setFolders] = useState<FolderRow[]>([]);
  useEffect(() => { listFolders(root).then(setFolders, fail("读取文件夹失败")); }, [root]);
  const rows = [{ name: basename(root), path: root, depth: -1 }, ...folders]
    .filter((f) => !exclude.some((path) => inside(f.path, path)));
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

const kindOf = (path: string, isDir: boolean) => (isDir ? "文件夹" : isMarkdownFile(path) ? "笔记" : "文件");

function More() {
  const content = useAppStore((s) => s.content);
  const open = useAppStore((s) => s.activeFilePath);
  const screen = useAppStore((s) => { const top = s.stack[s.stack.length - 1]; return top?.kind === "dir" ? top.path : null; });
  const target = useAppStore((s) => s.target);
  const { openSheet, closeSheet, openPrompt, renameTarget, setMode } = useAppStore.getState();
  const path = targetPath();
  if (!path) return null;
  const isDir = !!target?.isDir;
  const kind = kindOf(path, isDir);
  const name = isDir ? basename(path) : title(path);
  /** 从文件列表里长按打开的。 */
  const listed = !!target && dirname(path) === screen;
  const rename = () => {
    // 面板先关，对象要留到提交时用。
    useAppStore.setState({ sheet: null });
    openPrompt({
      title: `重命名${kind}`, subtitle: `在「${basename(dirname(path))}」里`, icon: isDir ? "folder" : "note",
      placeholder: `${kind}的名字`, confirmLabel: "保存", defaultValue: name, onSubmit: (value) => {
        useAppStore.setState({ target });
        return renameTarget(value);
      },
    });
  };
  return (
    <>
      <div className="sheet-head">
        <h2 className="one">{name}</h2>
        <p className="one">{placeName(dirname(path))}{path === open && `，${countWords(content)} 字`}</p>
      </div>
      <Item icon={<Pencil size={21} />} label="重命名" onClick={rename} />
      <Item icon={<FolderInput size={21} />} label="移到其他目录" onClick={() => openSheet("move")} />
      {(isDir || isMarkdownFile(path)) && <Item icon={<Share2 size={21} />} label="分享" onClick={() => openSheet("share")} />}
      {path === open && isMarkdownFile(path) && <Item icon={<CodeXml size={21} />} label="编辑 Markdown 源码" onClick={() => { closeSheet(); void setMode("source"); }} />}
      {listed && <Item icon={<ListChecks size={21} />} label="多选" onClick={() => useAppStore.setState({ sheet: null, target: null, picked: [path] })} />}
      <Item icon={<Trash2 size={21} />} label={`删除${kind}`} danger onClick={() => openSheet("remove")} />
    </>
  );
}

function Move() {
  const target = useAppStore((s) => s.target);
  // 处理时选中的会逐个减少，面板上的数字不跟着变。
  const [picked] = useState(() => useAppStore.getState().picked);
  const root = useAppStore((s) => s.workspacePath ?? "");
  const [busy, setBusy] = useState(false);
  if (picked) {
    if (!picked.length) return null;
    return (
      <>
        <h2>把 {picked.length} 项移到</h2>
        <FolderList root={root} current={dirname(picked[0])} exclude={picked} onPick={(dir) => {
          if (busy) return;
          setBusy(true);
          void useAppStore.getState().movePicked(dir).catch(fail("移动失败")).finally(() => setBusy(false));
        }} />
      </>
    );
  }
  const path = targetPath();
  if (!path) return null;
  return (
    <>
      <h2>移到</h2>
      <FolderList root={root} current={dirname(path)} exclude={target?.isDir ? [path] : []}
        onPick={(dir) => void useAppStore.getState().moveTarget(dir).catch(fail("移动失败"))} />
    </>
  );
}

function Remove() {
  const target = useAppStore((s) => s.target);
  // 处理时选中的会逐个减少，面板上的数字不跟着变。
  const [picked] = useState(() => useAppStore.getState().picked);
  const { closeSheet, removeTarget, removePicked } = useAppStore.getState();
  const [busy, setBusy] = useState(false);
  const path = picked ? picked[0] : targetPath();
  if (!path) return null;
  const isDir = !!target?.isDir;
  const remove = () => {
    setBusy(true);
    void (picked ? removePicked() : removeTarget()).catch((e) => { setBusy(false); fail("删除失败")(e); });
  };
  return (
    <div className="sheet-form">
      <h2>{picked ? `删除选中的 ${picked.length} 项？` : `删除「${title(path)}」？`}</h2>
      <p className="c-soft">{picked ? "会从这台手机上删除，文件夹连同里面的所有内容一起删，不能撤销。"
        : isDir ? "文件夹里的所有笔记和文件会一起从这台手机上删除，不能撤销。"
        : `这${isMarkdownFile(path) ? "篇笔记" : "个文件"}会从这台手机上删除，不能撤销。`}</p>
      <button className="primary bad" disabled={busy} onClick={remove}>删除</button>
      <button className="plain" onClick={closeSheet}>取消</button>
    </div>
  );
}

/** 电脑版右键菜单里的命令。 */
function Selection() {
  const close = useAppStore((s) => s.closeSheet);
  const unlocked = useVaultStore((s) => !!s.status?.initialized && !s.status.locked);
  const markdown = useAppStore((s) => !!s.activeFilePath && isMarkdownFile(s.activeFilePath));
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
        {/* 加密块是 Markdown 的写法，放进别的文件会弄坏内容。 */}
        {markdown && <><Item icon={<Lock size={21} />} label="整块加密" disabled={!has} onClick={run((v) => void encryptSelection(v))} />
        <Item icon={<Lock size={21} />} label="行内加密" disabled={!oneLine} onClick={run((v) => void encryptInlineSelection(v))} /></>}
      </>}
      <Item icon={<Lock size={21} />} label="立即上锁" disabled={!unlocked} onClick={run((v) => void lockNow(v))} />
    </div>
  );
}
