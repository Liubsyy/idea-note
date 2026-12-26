import { Ellipsis, List, LockOpen, Pencil, Search } from "lucide-react";
import { openSearchPanel } from "@codemirror/search";
import { CodeMirrorEditor } from "../components/Editor/CodeMirrorEditor";
import { EditorBar } from "../components/shell/EditorBar";
import { TopBar } from "../components/shell/TopBar";
import { getActiveView } from "../lib/codemirror/activeView";
import { lockNow } from "../lib/crypto/commands";
import { dirname, isMarkdownFile } from "../lib/fs";
import { placeName, useAppStore } from "../store/useAppStore";
import { useVaultStore } from "../store/useVaultStore";

export function NoteScreen() {
  const path = useAppStore((s) => s.activeFilePath);
  const docKey = useAppStore((s) => s.docKey);
  const mode = useAppStore((s) => s.mdViewMode);
  const { openSheet, setMode } = useAppStore.getState();
  const unlocked = useVaultStore((s) => !!s.status?.initialized && !s.status.locked);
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
      <TopBar label={placeName(dirname(path))} center>
        {unlocked && (
          <button className="lock-btn" onClick={() => void lockNow(getActiveView() ?? undefined)}><LockOpen size={16} />上锁</button>
        )}
        {editing
          ? <button className="done" onClick={() => void setMode("readonly")}>完成</button>
          : <button className="tap c-soft" aria-label="更多操作" onClick={() => openSheet("more", { path, isDir: false })}><Ellipsis size={22} /></button>}
      </TopBar>
      <div className="editor-host"><CodeMirrorEditor key={docKey} /></div>
      {editing ? <EditorBar /> : (
        <div className="dock">
          <div className="dock-group">
            {isMarkdownFile(path) && <button onClick={() => openSheet("outline")}><List size={20} />大纲</button>}
            <button onClick={find}><Search size={20} />查找</button>
          </div>
          <button className="fab" aria-label="编辑笔记" onClick={() => void edit()}><Pencil size={22} /></button>
        </div>
      )}
    </div>
  );
}
