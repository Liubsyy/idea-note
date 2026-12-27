// 编辑时贴在键盘上方的格式栏。命令、参数和表格里的限制与电脑版 Toolbar.tsx 相同，
// 都走同一个 runEditorCommand / md，写出来的 Markdown 也就相同。

import { useEffect, useState } from "react";
import {
  AlignCenter, AlignLeft, AlignRight, ArrowLeft, ArrowRight, Ban, BetweenHorizontalEnd, BetweenHorizontalStart,
  BetweenVerticalEnd, BetweenVerticalStart, Bold, Code, Ellipsis, ExternalLink, Heading, Highlighter, Image, IndentDecrease, IndentIncrease, Italic, Link, List,
  ListChecks, ListOrdered, Pipette, Plus, Quote, Redo2, Search, StickyNote, Strikethrough, TableColumnsSplit, TableRowsSplit, Undo2,
} from "lucide-react";
import { openSearchPanel } from "@codemirror/search";
import { EditorView } from "@codemirror/view";
import { getActiveView } from "../../lib/codemirror/activeView";
import { runEditorCommand } from "../../lib/codemirror/keybindings";
import { linkTargetAt, openLinkTargetSafe } from "../../lib/codemirror/linkClick";
import { loadLastMarkdownColors, MERMAID_TYPES, saveLastMarkdownColors } from "../../lib/codemirror/markdownActions";
import { md } from "../../lib/codemirror/markdownCommands";
import {
  activeTableCell, hasActiveTableCell, prepareActiveTableCellSelection, restoreActiveTableCell, runTableAction, type TableAction,
} from "../../lib/codemirror/tablePreview";
import { insertSecretBlock } from "../../lib/crypto/commands";
import { highlightColorCss, parseHighlightColor, type HighlightColor } from "../../lib/highlightBlock";
import { useAppStore } from "../../store/useAppStore";
import { CodeComponentModal } from "../Editor/CodeComponentModal";
import { ColorPicker } from "../Editor/ColorPicker";

/** 单元格里只能放行内格式，块级命令会破坏整张表（与电脑版名单相同）。 */
const TABLE_CELL_COMMANDS = new Set([
  "undo", "redo", "markdownBold", "markdownItalic", "markdownStrike", "markdownInlineCode",
  "markdownTextColor", "markdownBgColor", "markdownClearColor", "markdownLink", "markdownImage",
]);

const TEXT_COLORS = [
  "#000000", "#404040", "#737373", "#a3a3a3", "#d4d4d4", "#e5e5e5", "#f5f5f5", "#ffffff",
  "#9f1239", "#9a3412", "#854d0e", "#166534", "#155e75", "#1e40af", "#5b21b6", "#9d174d",
  "#e11d48", "#ea580c", "#ca8a04", "#16a34a", "#0891b2", "#2563eb", "#7c3aed", "#db2777",
  "#fb7185", "#fb923c", "#facc15", "#4ade80", "#22d3ee", "#60a5fa", "#a78bfa", "#f472b6",
];
const BG_COLORS = [
  "#ffffff", "#f5f5f5", "#e5e5e5", "#d4d4d4", "#a3a3a3", "#737373", "#404040", "#000000",
  "#fee2e2", "#ffedd5", "#fef9c3", "#dcfce7", "#cffafe", "#dbeafe", "#ede9fe", "#fce7f3",
  "#fecaca", "#fed7aa", "#fef08a", "#bbf7d0", "#a5f3fc", "#bfdbfe", "#ddd6fe", "#fbcfe8",
  "#fca5a5", "#fdba74", "#fde047", "#86efac", "#67e8f9", "#93c5fd", "#c4b5fd", "#f9a8d4",
];
const HIGHLIGHTS: { color: HighlightColor; label: string; swatch: string }[] = [
  { color: "blue", label: "蓝色", swatch: "#3b82f6" },
  { color: "yellow", label: "黄色", swatch: "#eab308" },
  { color: "green", label: "绿色", swatch: "#22c55e" },
  { color: "red", label: "红色", swatch: "#ef4444" },
  { color: "purple", label: "紫色", swatch: "#a855f7" },
];

const TABLE_ACTIONS: { action: TableAction; label: string; icon: typeof Bold }[] = [
  { action: "prev", label: "上一格", icon: ArrowLeft },
  { action: "next", label: "下一格", icon: ArrowRight },
  { action: "rowAbove", label: "上加行", icon: BetweenHorizontalStart },
  { action: "rowBelow", label: "下加行", icon: BetweenHorizontalEnd },
  { action: "colLeft", label: "左加列", icon: BetweenVerticalStart },
  { action: "colRight", label: "右加列", icon: BetweenVerticalEnd },
  { action: "deleteRow", label: "删除行", icon: TableRowsSplit },
  { action: "deleteCol", label: "删除列", icon: TableColumnsSplit },
  { action: "alignLeft", label: "左对齐", icon: AlignLeft },
  { action: "alignCenter", label: "居中", icon: AlignCenter },
  { action: "alignRight", label: "右对齐", icon: AlignRight },
];

type Panel = "heading" | "text" | "bg" | "highlight" | "insert";

const toast = (message: string) => useAppStore.getState().showToast(message, "error");

/** 还没点过正文就按了按钮：光标在屏幕外，内容会插到看不见的地方。先把它放到
 *  屏幕上看得见的第一行。 */
function bringCaretIntoView(v: EditorView) {
  if (v.hasFocus || hasActiveTableCell(v) || !v.state.selection.main.empty) return;
  const box = v.scrollDOM.getBoundingClientRect();
  const caret = v.coordsAtPos(v.state.selection.main.head);
  if (caret && caret.top >= box.top && caret.bottom <= box.bottom) return;
  const pos = v.posAtCoords({ x: box.left + box.width / 2, y: box.top + 24 }, false);
  v.dispatch({ selection: { anchor: v.state.doc.lineAt(pos).to } });
}

function run(fn: (v: EditorView) => void) {
  const v = getActiveView();
  if (!v || v.state.readOnly) return;
  bringCaretIntoView(v);
  const inTable = hasActiveTableCell(v);
  const cell = prepareActiveTableCellSelection(v);
  if (inTable && !cell) return toast("请只选择一个表格单元格");
  fn(v);
  if (cell) restoreActiveTableCell(v, cell);
}

function runCommand(id: string) {
  const v = getActiveView();
  if (!v) return;
  bringCaretIntoView(v);
  const inTable = hasActiveTableCell(v);
  if (inTable && !TABLE_CELL_COMMANDS.has(id)) return toast("表格单元格仅支持行内格式");
  const cell = prepareActiveTableCellSelection(v);
  if (inTable && !cell) return toast("请只选择一个表格单元格");
  const handled = runEditorCommand(id, v);
  if (cell && handled) restoreActiveTableCell(v, cell);
}

/** 只能用在表格外面的命令。 */
function runBlock(fn: (v: EditorView) => void) {
  const v = getActiveView();
  if (!v || v.state.readOnly) return;
  if (hasActiveTableCell(v)) return toast("表格单元格仅支持行内格式");
  bringCaretIntoView(v);
  fn(v);
}

function Btn({ label, active, disabled, wide, onClick, children }: {
  label: string; active?: boolean; disabled?: boolean; wide?: boolean; onClick: () => void; children: React.ReactNode;
}) {
  return (
    <button aria-label={label} aria-pressed={active} disabled={disabled} className={`bar-btn ${active ? "on" : ""} ${wide ? "wide" : ""}`} onClick={onClick}>
      {children}
    </button>
  );
}

function Swatches({ colors, current, onPick }: { colors: string[]; current: string | null; onPick: (c: string) => void }) {
  return (
    <div className="swatches">
      {colors.map((c) => (
        <button key={c} aria-label={c} className={current?.toLowerCase() === c ? "on" : ""} style={{ background: c }} onClick={() => onPick(c)} />
      ))}
    </div>
  );
}

/** 不是 Markdown 的文件没有格式可设，只留通用的几个。 */
export function PlainBar() {
  const find = () => { const v = getActiveView(); if (v) openSearchPanel(v); };
  return (
    <div className="editor-bar" onMouseDown={(e) => e.preventDefault()}>
      <div className="bar-row">
        <Btn label="撤销" onClick={() => runCommand("undo")}><Undo2 size={20} /></Btn>
        <Btn label="重做" onClick={() => runCommand("redo")}><Redo2 size={20} /></Btn>
        <Btn label="减少缩进" onClick={() => runCommand("indentLess")}><IndentDecrease size={20} /></Btn>
        <Btn label="增加缩进" onClick={() => runCommand("indentMore")}><IndentIncrease size={20} /></Btn>
        <Btn label="查找" onClick={find}><Search size={20} /></Btn>
        <Btn label="更多编辑操作" onClick={() => useAppStore.getState().openSheet("selection")}><Ellipsis size={20} /></Btn>
      </div>
    </div>
  );
}

export function EditorBar() {
  const active = useAppStore((s) => s.activeFormats);
  const content = useAppStore((s) => s.content);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [custom, setCustom] = useState(false);
  const [component, setComponent] = useState(false);
  const [last, setLast] = useState(loadLastMarkdownColors);
  const [, refresh] = useState(0);

  // 单元格有自己的输入框，进出单元格时编辑器状态不变，要看焦点。
  useEffect(() => {
    const update = () => requestAnimationFrame(() => refresh((n) => n + 1));
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    document.addEventListener("selectionchange", update);
    return () => {
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
      document.removeEventListener("selectionchange", update);
    };
  }, []);
  useEffect(() => refresh((n) => n + 1), [content]);

  const view = getActiveView();
  const cell = view ? activeTableCell(view) : null;
  const link = view && active.link && !cell ? linkTargetAt(view, view.state.selection.main.head) : null;

  const toggle = (next: Panel) => { setCustom(false); setPanel(panel === next ? null : next); };
  const done = (fn: () => void) => () => { setPanel(null); setCustom(false); fn(); };
  const applyColor = (kind: "text" | "bg", color: string) => {
    const next = { ...last, [kind]: color };
    setLast(next);
    saveLastMarkdownColors(next);
    run((v) => (kind === "text" ? md.textColor(v, color) : md.bgColor(v, color)));
  };
  const table = (action: TableAction) => () => {
    const v = getActiveView();
    if (v) runTableAction(v, action);
    refresh((n) => n + 1);
  };

  const colorPanel = (kind: "text" | "bg") => custom ? (
    <ColorPicker initial={(kind === "text" ? active.textColor : active.bgColor) ?? last[kind]} onBack={() => setCustom(false)}
      onSubmit={(c) => done(() => applyColor(kind, c))()} />
  ) : (
    <>
      <Swatches colors={kind === "text" ? TEXT_COLORS : BG_COLORS} current={kind === "text" ? active.textColor : active.bgColor} onPick={(c) => done(() => applyColor(kind, c))()} />
      <div className="chips">
        <button onClick={() => setCustom(true)}><Pipette size={17} />自定义…</button>
        <button onClick={done(() => runCommand("markdownClearColor"))}><Ban size={17} />清除颜色</button>
      </div>
    </>
  );

  return (
    <div
      className="editor-bar"
      // 按钮不拿走焦点，键盘不会收起，选区也不丢；取色框要能输入。
      onMouseDown={(e) => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault(); }}
    >
      {panel && (
        <div className="bar-panel">
          {panel === "heading" && (
            <div className="chips">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <button key={n} className={active.heading === n ? "on" : ""} onClick={done(() => runCommand(`markdownHeading${n}`))}>标题 {n}</button>
              ))}
              <button className={active.heading === 0 ? "on" : ""} onClick={done(() => runCommand("markdownParagraph"))}>正文</button>
            </div>
          )}
          {(panel === "text" || panel === "bg") && colorPanel(panel)}
          {panel === "highlight" && (custom ? (
            <ColorPicker initial={highlightColorCss(active.highlightColor ?? "blue")} onBack={() => setCustom(false)}
              onSubmit={(c) => { const color = parseHighlightColor(c); if (color) done(() => runBlock((v) => md.highlightBlockColor(v, color)))(); }} />
          ) : (
            <>
              <div className="chips">
                {HIGHLIGHTS.map((h) => (
                  <button key={h.color} className={active.highlightColor === h.color ? "on" : ""} onClick={done(() => runBlock((v) => md.highlightBlockColor(v, h.color)))}>
                    <i style={{ background: h.swatch }} />{h.label}
                  </button>
                ))}
                {active.highlightBlock && <button onClick={done(() => runCommand("markdownHighlightBlock"))}><Ban size={17} />取消高亮块</button>}
              </div>
              <Swatches colors={BG_COLORS} current={active.highlightColor} onPick={(c) => { const color = parseHighlightColor(c); if (color) done(() => runBlock((v) => md.highlightBlockColor(v, color)))(); }} />
              <div className="chips"><button onClick={() => setCustom(true)}><Pipette size={17} />自定义…</button></div>
            </>
          ))}
          {panel === "insert" && (
            <>
              <div className="chips">
                <button onClick={done(() => runCommand("markdownTable"))}>表格</button>
                <button onClick={done(() => runCommand("markdownMathBlock"))}>数学公式</button>
                <button onClick={done(() => runCommand("markdownCodeBlock"))}>代码块</button>
                <button onClick={done(() => runCommand("markdownDetailsBlock"))}>折叠块</button>
                <button onClick={done(() => runBlock((v) => void insertSecretBlock(v)))}>加密内容块</button>
                <button onClick={done(() => runBlock(() => setComponent(true)))}>可交互组件</button>
                <button onClick={done(() => runCommand("markdownHr"))}>分割线</button>
              </div>
              <div className="bar-label">Mermaid 图表</div>
              <div className="chips">
                {MERMAID_TYPES.map((t) => <button key={t.commandId} onClick={done(() => runCommand(t.commandId))}>{t.label}</button>)}
              </div>
            </>
          )}
        </div>
      )}
      {cell && (
        <div className="bar-row table-row">
          {TABLE_ACTIONS.map(({ action, label, icon: Icon }) => (
            <Btn key={action} label={label} wide onClick={table(action)}
              active={(action === "alignLeft" && cell.align === "left") || (action === "alignCenter" && cell.align === "center") || (action === "alignRight" && cell.align === "right")}
              disabled={(cell.header && (action === "rowAbove" || action === "deleteRow")) || (cell.cols <= 1 && action === "deleteCol")}>
              <Icon size={18} /><span>{label}</span>
            </Btn>
          ))}
        </div>
      )}
      {link && (
        <div className="bar-row link-row">
          <Btn label="打开链接" wide onClick={() => openLinkTargetSafe(link)}><ExternalLink size={18} /><span>打开链接</span></Btn>
        </div>
      )}
      <div className={`bar-row ${cell ? "in-cell" : ""}`}>
        {!cell && <Btn label="插入" active={panel === "insert"} onClick={() => toggle("insert")}><Plus size={21} /></Btn>}
        {!cell && <Btn label="标题" active={panel === "heading" || active.heading > 0} onClick={() => toggle("heading")}><Heading size={20} /></Btn>}
        <Btn label="加粗" active={active.bold} onClick={() => runCommand("markdownBold")}><Bold size={20} /></Btn>
        <Btn label="斜体" active={active.italic} onClick={() => runCommand("markdownItalic")}><Italic size={20} /></Btn>
        <Btn label="删除线" active={active.strike} onClick={() => runCommand("markdownStrike")}><Strikethrough size={20} /></Btn>
        <Btn label="行内代码" active={active.code} onClick={() => runCommand("markdownInlineCode")}><Code size={20} /></Btn>
        <Btn label="文字颜色" active={panel === "text" || !!active.textColor} onClick={() => toggle("text")}>
          <span className="color-glyph">A<i style={{ background: last.text }} /></span>
        </Btn>
        <Btn label="背景色" active={panel === "bg" || !!active.bgColor} onClick={() => toggle("bg")}>
          <span className="color-glyph"><Highlighter size={18} /><i style={{ background: last.bg }} /></span>
        </Btn>
        {!cell && <>
          <Btn label="无序列表" active={active.bulletList} onClick={() => runCommand("markdownBulletList")}><List size={20} /></Btn>
          <Btn label="有序列表" active={active.orderedList} onClick={() => runCommand("markdownOrderedList")}><ListOrdered size={20} /></Btn>
          <Btn label="任务列表" onClick={() => runCommand("markdownTaskList")}><ListChecks size={20} /></Btn>
          <Btn label="引用" active={active.blockquote} onClick={() => runCommand("markdownQuote")}><Quote size={20} /></Btn>
          <Btn label="高亮块" active={panel === "highlight" || active.highlightBlock} onClick={() => toggle("highlight")}><StickyNote size={20} /></Btn>
        </>}
        <Btn label="链接" active={active.link} onClick={() => runCommand("markdownLink")}><Link size={20} /></Btn>
        <Btn label={active.image ? "编辑图片" : "图片"} active={active.image} onClick={() => runCommand("markdownImage")}><Image size={20} /></Btn>
        <Btn label="撤销" onClick={() => runCommand("undo")}><Undo2 size={20} /></Btn>
        <Btn label="重做" onClick={() => runCommand("redo")}><Redo2 size={20} /></Btn>
        {!cell && <Btn label="更多编辑操作" onClick={() => useAppStore.getState().openSheet("selection")}><Ellipsis size={20} /></Btn>}
      </div>
      {component && (
        <CodeComponentModal onClose={() => setComponent(false)} onInsert={(snippet) => { setComponent(false); runBlock((v) => md.codeComponent(v, snippet)); }} />
      )}
    </div>
  );
}
