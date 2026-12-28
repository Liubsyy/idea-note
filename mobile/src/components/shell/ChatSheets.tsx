import { Check, Trash2 } from "lucide-react";
import { THINKING } from "../../lib/ai/config";
import { firstModelSelection, modelIdsOf, modelSelectionKey, resolveModelSelection } from "../../lib/ai/modelSelection";
import { when } from "../../screens/DirScreen";
import { title, useAppStore } from "../../store/useAppStore";
import { useChatStore } from "../../store/useChatStore";
import { useSettingsStore } from "../../store/useSettingsStore";

/** 这个笔记本里以前的对话。 */
export function Chats() {
  const book = useAppStore((s) => s.books.find((b) => b.path === s.workspacePath)?.name);
  const { chats, current, running } = useChatStore();
  const { show, remove } = useChatStore.getState();
  const mine = chats.filter((c) => c.book === book && c.items.length).sort((a, b) => b.at - a.at);
  return (
    <>
      <h2>以前的对话</h2>
      {!mine.length && <p className="empty small">还没有对话。</p>}
      <div className="sheet-list">
        {mine.map((c) => (
          <div key={c.id} className={`book-row ${c.id === current ? "on" : ""}`}>
            <button className="book" aria-pressed={c.id === current} onClick={() => { show(c.id); useAppStore.getState().closeSheet(); }}>
              <span className="row-main">
                <span className="one book-name">{c.title}</span>
                <span className="one book-place">{running.includes(c.id) ? "正在回答" : when(c.at)}{c.note && `，${title(c.note)}`}</span>
              </span>
            </button>
            <button className="tap c-soft" aria-label={`删除对话「${c.title}」`} onClick={() => remove(c.id)}><Trash2 size={19} /></button>
          </div>
        ))}
      </div>
    </>
  );
}

/** 选模型和思考级别。 */
export function ChatModel() {
  const models = useChatStore((s) => s.models) ?? [];
  const { aiModel, thinking, update } = useSettingsStore();
  const selected = resolveModelSelection(models, aiModel) ?? resolveModelSelection(models, firstModelSelection(models));
  const { push } = useAppStore.getState();
  return (
    <>
      <h2>模型</h2>
      <div className="sheet-list">
        {models.flatMap((m) => modelIdsOf(m).map((id) => {
          const on = selected?.id === m.id && selected.model === id;
          return (
            <button key={`${m.id} ${id}`} className="item" aria-pressed={on} onClick={() => update({ aiModel: modelSelectionKey(m.id, id) })}>
              <span className="item-label one">{id}<span className="one book-place">{m.label}</span></span>
              {on && <Check size={20} className="c-accent" />}
            </button>
          );
        }))}
      </div>
      <div className="sheet-line" />
      <div className="sheet-form">
        <span className="bar-label">思考</span>
        <div className="chips" role="radiogroup" aria-label="思考级别">
          {THINKING.map(([value, label]) => <button key={value} role="radio" aria-checked={thinking === value} className={thinking === value ? "on" : ""} onClick={() => update({ thinking: value })}>{label}</button>)}
        </div>
        <button className="plain" onClick={() => push({ kind: "models" })}>管理模型</button>
      </div>
    </>
  );
}
