import { useMemo } from "react";
import { Bot, Ellipsis, List, LockOpen, Pencil, Search } from "lucide-react";
import { openSearchPanel } from "@codemirror/search";
import { CodeMirrorEditor } from "../components/Editor/CodeMirrorEditor";
import { EditorBar, PlainBar } from "../components/shell/EditorBar";
import { TopBar } from "../components/shell/TopBar";
import { getActiveView } from "../lib/codemirror/activeView";
import { lockNow } from "../lib/crypto/commands";
import { hasConflicts } from "../lib/conflicts";
import { isMarkdownFile } from "../lib/fs";
import { toTop } from "../lib/toTop";
import { openChat } from "./ChatScreen";
import { title, useAppStore } from "../store/useAppStore";
import { useVaultStore } from "../store/useVaultStore";
import { ConflictView } from "./ConflictView";

export function NoteScreen() {
  const path = useAppStore((s) => s.activeFilePath);
  const docKey = useAppStore((s) => s.docKey);
  const mode = useAppStore((s) => s.mdViewMode);
  const { openSheet, setMode } = useAppStore.getState();
  const unlocked = useVaultStore((s) => !!s.status?.initialized && !s.status.locked);
  const content = useAppStore((s) => s.content);
  const conflicted = useMemo(() => hasConflicts(content), [content]);
  if (!path) return <div className="screen paper" />;
  const editing = mode !== "readonly";

  const edit = async () => {
    await setMode("live");
    // 不移动光标：正文保持渲染，点到哪里才在哪里展开源码、弹出键盘。
  };
  const find = () => {
    const view = getActiveView();
    if (view) openSearchPanel(view);
  };

  return (
    <div className={`screen paper ${editing ? "is-editing" : "is-reading"}`}>
      <TopBar label={<h1 className="one note-title" onClick={toTop}>{title(path)}</h1>} center>
        {unlocked && (
          <button className="lock-btn" onClick={() => void lockNow(getActiveView() ?? undefined)}><LockOpen size={16} />上锁</button>
        )}
        {editing
          ? <button className="done" onClick={() => void setMode("readonly")}>完成</button>
          : <button className="tap c-soft" aria-label="更多操作" onClick={() => openSheet("more", { path, isDir: false })}><Ellipsis size={22} /></button>}
      </TopBar>
      {/* 冲突可能落在表格、代码块中间，编辑器会把标记当成它们的内容，所以单独显示。 */}
      {conflicted && mode === "readonly" ? <ConflictView /> : <div className="editor-host"><CodeMirrorEditor key={docKey} /></div>}
      {conflicted && !editing ? null : editing ? (isMarkdownFile(path) ? <EditorBar /> : <PlainBar />) : (
        <div className="dock">
          <div className="dock-group">
            {isMarkdownFile(path) && <button onClick={() => openSheet("outline")}><List size={20} />大纲</button>}
            <button onClick={() => openChat(path)}><Bot size={20} />助手</button>
            <button onClick={find}><Search size={20} />查找</button>
          </div>
          <button className="fab" aria-label="编辑笔记" onClick={() => void edit()}><Pencil size={22} /></button>
        </div>
      )}
    </div>
  );
}
