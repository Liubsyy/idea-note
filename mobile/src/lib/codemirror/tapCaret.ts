import type { EditorSelection } from "@codemirror/state";
import { ViewPlugin, type EditorView } from "@codemirror/view";

// 触摸点击时，CodeMirror 不自己算光标，而是等系统放好光标后的 selectionchange。
// 但编辑器刚获得焦点时，它会先重绘一次，把记着的旧光标（刚打开的笔记是开头）写回页面，
// iOS 上 selectionchange 来得更晚，于是第一次点正文光标总跳到旧位置。
// 抬手时系统已经放好光标，这里赶在重绘之前交给编辑器。
export const tapCaret = ViewPlugin.define(
  () => ({ before: null as EditorSelection | null }),
  {
    eventObservers: {
      touchstart(_event, view) {
        // 已有焦点时不会重绘，CodeMirror 自己能处理好。
        this.before = view.hasFocus ? null : view.state.selection;
      },
      mouseup(_event, view) {
        const { before } = this;
        this.before = null;
        // 选区已经变过，说明点的是卡片、资源这类自己处理点击的内容。
        if (!before || !view.hasFocus || view.state.selection !== before) return;
        const pos = nativeCaret(view);
        if (pos !== null && pos !== before.main.head)
          view.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" });
      },
    },
  },
);

/** 系统光标在文档里的位置；选中了一段或不在正文里时为 null。 */
function nativeCaret(view: EditorView): number | null {
  const selection = view.contentDOM.ownerDocument.getSelection();
  const node = selection?.focusNode;
  if (!selection?.isCollapsed || !node || !view.contentDOM.contains(node)) return null;
  return view.posAtDOM(node, selection.focusOffset);
}
