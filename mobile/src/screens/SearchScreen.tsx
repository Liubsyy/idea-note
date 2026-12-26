import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { TopBar } from "../components/shell/TopBar";
import { basename, bookOverview, dirname, searchNotes, type Overview, type SearchHit } from "../lib/fs";
import { markTerms, plainText } from "../lib/plainText";
import { title, useAppStore } from "../store/useAppStore";
import { NoteMarks, when } from "./DirScreen";

// 打开结果再返回时，保留刚才的搜索词。换笔记本后清空。
let last = { book: "", query: "" };

function Marked({ text, query }: { text: string; query: string }) {
  return markTerms(text, query).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text));
}

export function SearchScreen() {
  const book = useAppStore((s) => s.workspacePath) ?? "";
  const { openEntry, showToast } = useAppStore.getState();
  const [query, setQuery] = useState(last.book === book ? last.query : "");
  // 结果和它对应的搜索词放在一起，标黄时不会用到还没搜完的新词。
  const [found, setFound] = useState<{ query: string; hits: SearchHit[] } | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { if (!query) input.current?.focus(); }, []);

  useEffect(() => {
    let live = true;
    bookOverview(book).then((o) => live && setOverview(o), (e) => showToast(String(e), "error"));
    return () => { live = false; };
  }, [book, showToast]);

  useEffect(() => {
    last = { book, query };
    const q = query.trim();
    if (!q) return setFound(null);
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      searchNotes(book, q, abort.signal).then((hits) => setFound({ query: q, hits }), (e) => {
        if (!abort.signal.aborted) showToast(`搜索失败：${String(e)}`, "error");
      });
    }, 200);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [query, book, showToast]);

  const files = new Map<string, SearchHit[]>();
  for (const hit of found?.hits ?? []) files.set(hit.path, [...(files.get(hit.path) ?? []), hit]);
  const total = [...files.values()].reduce((n, list) => n + list[0].total, 0);
  const place = (path: string) => (dirname(path) === book ? "根目录" : dirname(path).slice(book.length + 1));
  const open = (path: string) => void openEntry({ path, is_dir: false });

  return (
    <div className="screen">
      <div className="scroll">
        <TopBar />
        <h1 className="page-title">搜索</h1>
        {!query.trim() && overview && (
          <>
            {overview.recent.length > 0 && <h2 className="group">最近改过</h2>}
            {overview.recent.map((r) => (
              <button key={r.path} className="card-row" onClick={() => open(r.path)}>
                <span className="card-head"><span className="one card-title">{title(r.path)}</span><span className="card-side">{when(r.mtime)}</span></span>
                <span className="one card-line">{plainText(r.line) || "空白笔记"}</span>
                <span className="card-marks"><span className="one">{place(r.path)}</span><NoteMarks {...r} /></span>
              </button>
            ))}
            {overview.tags.length > 0 && (
              <>
                <h2 className="group tags-title">笔记里的标签</h2>
                <div className="tags">
                  {overview.tags.slice(0, 14).map((t) => (
                    <button key={t.name} onClick={() => setQuery(t.name)}>{t.name} <span>{t.count}</span></button>
                  ))}
                </div>
              </>
            )}
          </>
        )}
        {query.trim() && found && (files.size === 0
          ? <p className="none">没有找到。换个更短的词，或者检查是不是写在加密内容里，加密内容不参与搜索。</p>
          : <>
            <p className="count">{files.size} 篇笔记，{total} 处匹配</p>
            {[...files].map(([path, list]) => {
              const lines = list.filter((h) => h.snippet);
              return (
                <button key={path} className="card-row hits" onClick={() => open(path)}>
                  <span className="card-head"><span className="one card-title"><Marked text={title(path)} query={found.query} /></span><span className="one card-side">{place(path)}</span></span>
                  {lines.map((h) => <span key={h.line} className="one card-line"><Marked text={plainText(h.snippet!)} query={found.query} /></span>)}
                  {list[0].total > lines.length && <span className="card-more">还有 {list[0].total - lines.length} 处</span>}
                </button>
              );
            })}
          </>)}
      </div>
      <div className="dock">
        <div className="dock-search">
          <Search size={20} strokeWidth={1.9} className="c-soft" />
          <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`在 ${basename(book)} 里搜索`} aria-label="搜索笔记" enterKeyHint="search" autoCapitalize="off" autoCorrect="off" />
          {query && <button className="tap c-soft" aria-label="清除" onClick={() => { setQuery(""); input.current?.focus(); }}><X size={20} /></button>}
        </div>
      </div>
    </div>
  );
}
