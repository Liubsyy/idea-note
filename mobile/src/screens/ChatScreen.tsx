import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, FilePenLine, FilePlus2, FileText, History, Search, Sparkles, Square, SquarePen, Trash2, Undo2, X } from "lucide-react";
import { Markdown } from "../components/Panels/Markdown";
import { TopBar } from "../components/shell/TopBar";
import { THINKING } from "../lib/ai/config";
import { firstModelSelection, resolveModelSelection } from "../lib/ai/modelSelection";
import { title, useAppStore } from "../store/useAppStore";
import { canUndo, useChatStore, type Chat, type ChatItem, type ToolItem } from "../store/useChatStore";
import { useSettingsStore } from "../store/useSettingsStore";

/** note 是从哪篇笔记打开的，绝对路径。 */
export function openChat(note: string | null) {
  const { workspacePath, showToast } = useAppStore.getState();
  void useChatStore.getState().open(note && workspacePath ? note.slice(workspacePath.length + 1) : null).catch((e) => showToast(`打不开助手：${String(e)}`, "error"));
}

const ABOUT_NOTE = ["总结这篇笔记", "把里面的待办整理出来", "检查错别字和不通顺的句子"];
const ABOUT_BOOK = ["最近记过哪些待办？", "帮我新建一篇会议记录模板", "找一找和旅行有关的笔记"];

/** 选中的模型和思考级别，如“v4-flash，思考：中”。还没有模型时是 null。 */
function useModelLine(): string | null {
  const models = useChatStore((s) => s.models) ?? [];
  const { aiModel, thinking } = useSettingsStore();
  const model = resolveModelSelection(models, aiModel) ?? resolveModelSelection(models, firstModelSelection(models));
  return model && `${model.model}，思考：${THINKING.find(([value]) => value === thinking)?.[1]}`;
}

export function ChatScreen() {
  const chat = useChatStore((s) => s.chats.find((c) => c.id === s.current));
  const running = useChatStore((s) => !!s.current && s.running.includes(s.current));
  const line = useModelLine();
  const { openSheet, push } = useAppStore.getState();
  const list = useRef<HTMLDivElement>(null);
  /** 停在最下面时，新内容出来就跟着滚；往上翻看时不动。 */
  const follow = useRef(true);
  useLayoutEffect(() => { follow.current = true; }, [chat?.id]);
  useLayoutEffect(() => { if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight; }, [chat?.items, running]);
  useEffect(() => {
    // 键盘弹出后可见的部分变矮，最后几行仍要露出来。
    const el = list.current;
    if (!el) return;
    const watch = new ResizeObserver(() => { if (follow.current) el.scrollTop = el.scrollHeight; });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  if (!chat) return <div className="screen" />;
  const last = chat.items[chat.items.length - 1];
  // 模型还没有开始写，或者工具做完了正在接着想。
  const thinking = running && !(last?.kind === "assistant" || (last?.kind === "tool" && (last.status === "pending" || last.status === "running")));

  return (
    <div className="screen">
      <TopBar label={<h1 className="one note-title">笔记助手</h1>} center>
        <button className="tap c-soft" aria-label="以前的对话" onClick={() => openSheet("chats")}><History size={21} /></button>
        <button className="tap c-soft" aria-label="新对话" disabled={!chat.items.length} onClick={() => useChatStore.getState().start(chat.note)}><SquarePen size={21} /></button>
      </TopBar>
      <div className="chat-list" ref={list} onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      }}>
        {!chat.items.length && (line === null ? (
          <div className="chat-start">
            <Sparkles size={30} strokeWidth={1.6} className="c-accent" />
            <p>先添加一个模型。用你自己的模型服务和密钥，和电脑版填一样的内容。</p>
            <button className="primary" onClick={() => push({ kind: "models" })}>添加模型</button>
          </div>
        ) : (
          <div className="chat-ideas">
            {(chat.note ? ABOUT_NOTE : ABOUT_BOOK).map((text) => <button key={text} onClick={() => void useChatStore.getState().send(text)}>{text}</button>)}
          </div>
        ))}
        {chat.items.map((item, i) => <Item key={item.id} item={item} last={i === chat.items.length - 1 && !running} />)}
        {thinking && <p className="chat-wait" role="status"><span className="ai-dot" /><span className="ai-dot" /><span className="ai-dot" /><span className="sr">正在想</span></p>}
      </div>
      {line !== null && <Composer chat={chat} running={running} line={line} />}
    </div>
  );
}

const Item = memo(function Item({ item, last }: { item: ChatItem; last: boolean }) {
  if (item.kind === "tool") return <Tool item={item} />;
  if (item.kind === "user") return <p className="chat-me">{item.text}</p>;
  if (item.kind === "assistant") return <div className="chat-text"><Markdown text={item.text} /></div>;
  return (
    <div className="chat-error" role="alert">
      <p>{item.text}</p>
      {last && <button onClick={() => void useChatStore.getState().retry()}>重试</button>}
    </div>
  );
});

const ICONS = { read: FileText, edit: FilePenLine, create: FilePlus2, delete: Trash2, search: Search, guide: FileText };

function toolLine({ tool, status, about, hits }: ToolItem): string {
  const name = `「${title(about)}」`;
  if (status === "stopped") return "已停止";
  if (tool === "guide") return "查了组件的写法";
  if (tool === "search") return status === "running" ? `正在搜索“${about}”…` : status === "done" ? `搜索“${about}”，找到 ${hits} 处` : `没能搜索“${about}”`;
  if (tool === "read") return status === "running" ? "正在读笔记…" : status === "done" ? `读了${name}` : "没能读取笔记";
  if (tool === "create") return status === "running" ? "正在新建…" : status === "done" ? `新建了${name}` : "没能新建笔记";
  if (tool === "delete") return { pending: `要删除${name}`, done: `已删除${name}`, refused: `没有删除${name}`, running: "正在删除…" }[status as string] ?? `没能删除${name}`;
  return { pending: `要修改${name}`, done: `已写入${name}`, refused: `没有修改${name}`, undone: `已撤销对${name}的修改`, running: "正在修改…" }[status as string] ?? `没能修改${name}`;
}

function Tool({ item }: { item: ToolItem }) {
  const { tool, status, about, diff, error } = item;
  const { decide, undo } = useChatStore.getState();
  const Icon = ICONS[tool];
  const book = useAppStore((s) => s.workspacePath);
  const view = () => void useAppStore.getState().openFile(`${book}/${about}`);
  const pending = status === "pending";
  const openable = status === "done" && ["read", "edit", "create"].includes(tool);
  if (!diff && !pending) {
    return (
      <div className={`chat-tool ${status === "failed" ? "failed" : ""}`}>
        <button disabled={!openable} onClick={view}><Icon size={16} /><span className="one">{toolLine(item)}</span></button>
        {error && <p>{error}</p>}
      </div>
    );
  }
  return (
    <div className="chat-card">
      <div className="chat-card-head"><Icon size={17} /><span className="one row-main">{toolLine(item)}</span>
        {diff && <span className="group-diff"><span className="c-ok">+{diff.added}</span><span className="c-bad">−{diff.removed}</span></span>}
      </div>
      {tool === "delete" && <p className="chat-card-note">{about}<br />删除后不能撤销。</p>}
      {diff && status !== "refused" && status !== "undone" && <Diff rows={diff.rows} />}
      {error && <p className="chat-card-note c-bad">{error}</p>}
      {pending && (
        <div className="chat-ask">
          <button onClick={() => decide(item.id, false)}>{tool === "delete" ? "不删" : "不改"}</button>
          <button className={tool === "delete" ? "bad" : "go"} onClick={() => decide(item.id, true)}>{tool === "delete" ? "删除" : "写入笔记"}</button>
        </div>
      )}
      {status === "done" && (
        <div className="chat-done">
          {canUndo(item.id) && <button onClick={() => void undo(item.id)}><Undo2 size={16} />撤销</button>}
          <button onClick={view}><FileText size={16} />查看笔记</button>
        </div>
      )}
    </div>
  );
}

/** 一次最多显示这么多行，再长的在手机上也看不过来。 */
const DIFF_ROWS = 200;
function Diff({ rows }: { rows: NonNullable<ToolItem["diff"]>["rows"] }) {
  return (
    <div className="chat-diff">
      {rows.slice(0, DIFF_ROWS).map((r, i) => <p key={i} className={r.type}><span className="sr">{r.type === "add" ? "增加" : "删除"}</span>{r.text || "\u00a0"}</p>)}
      {rows.length > DIFF_ROWS && <p>还有 {rows.length - DIFF_ROWS} 行</p>}
    </div>
  );
}

/** 没发出去的话，切到别的页面再回来还在。 */
const drafts = new Map<string, string>();

function Composer({ chat, running, line }: { chat: Chat; running: boolean; line: string }) {
  const [text, setText] = useState(() => drafts.get(chat.id) ?? "");
  const askEdit = useSettingsStore((s) => s.askEdit);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setText(drafts.get(chat.id) ?? ""), [chat.id]);
  useLayoutEffect(() => {
    // 跟着内容变高，最多约五行。
    const el = area.current;
    if (!el) return;
    el.style.height = "0";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [text]);
  const change = (value: string) => { drafts.set(chat.id, value); setText(value); };
  const send = () => {
    if (!text.trim() || running) return;
    const body = text;
    change("");
    void useChatStore.getState().send(body);
  };
  return (
    <div className="composer">
      <div className="composer-box">
        {chat.note && (
          <div className="composer-note">
            <FileText size={16} className="c-note" /><span className="one row-main">{title(chat.note)}</span>
            <button className="tap" aria-label="不带这篇笔记" onClick={() => useChatStore.getState().dropNote()}><X size={17} /></button>
          </div>
        )}
        <div className="composer-row">
          <textarea ref={area} rows={1} value={text} placeholder="问问你的笔记" aria-label="给助手发消息" onChange={(e) => change(e.target.value)}
            // 外接键盘按 ⌘ 或 Ctrl 加回车发送；单按回车是换行。
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
          {running
            ? <button className="composer-send" aria-label="停止" onClick={() => useChatStore.getState().stop(chat.id)}><Square size={15} fill="currentColor" /></button>
            : <button className="composer-send" aria-label="发送" disabled={!text.trim()} onMouseDown={(e) => e.preventDefault()} onClick={send}><ArrowUp size={21} /></button>}
        </div>
      </div>
      <div className="composer-foot">
        <button className="c-accent" aria-pressed={askEdit} onClick={() => useSettingsStore.getState().update({ askEdit: !askEdit })}>{askEdit ? "改笔记前先问我" : "直接改笔记"}</button>
        <button className="one" onClick={() => useAppStore.getState().openSheet("chatModel")}>{line}</button>
      </div>
    </div>
  );
}
