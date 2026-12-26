import { tr } from "../../i18n/core.ts";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { copyImageToClipboard, copyText } from "../clipboard";
import { useAppStore } from "../../store/useAppStore";
import { imageAt } from "./imageAt";
import { isResourceLink, resourceSourceField } from "./resourcePreview";

export type ClipboardResource = { kind: "image" | "file"; url: string };

/** Only an entire rendered object uses binary copying. Prose, code, partial
 * selections and explicitly revealed source retain normal text copying. */
export function selectedClipboardResource(state: EditorState): ClipboardResource | null {
  const source = state.field(resourceSourceField, false);
  if (source === undefined || state.selection.ranges.length !== 1) return null;
  const range = state.selection.main;
  if (range.empty || source?.from === range.from) return null;
  const tree = ensureSyntaxTree(state, range.to, 50) ?? syntaxTree(state);
  const image = imageAt(state, range.from + 1);
  if (image?.from === range.from && image.to === range.to)
    return { kind: "image", url: image.url };
  let node = tree.resolveInner(range.from + 1, 1);
  while (node.parent && node.name !== "Link" && node.name !== "Image") node = node.parent;
  if (node.from !== range.from || node.to !== range.to) return null;
  if (node.name !== "Link" && node.name !== "Image") return null;
  const destination = node.getChildren("URL").find((url) =>
    url.prevSibling?.name === "LinkMark" &&
    state.sliceDoc(url.prevSibling.from, url.prevSibling.to) === "(",
  );
  if (!destination) return null;
  const url = state.sliceDoc(destination.from, destination.to);
  return node.name === "Image" ? { kind: "image", url }
    : isResourceLink(url) ? { kind: "file", url } : null;
}

export async function copyEditorSelection(view: EditorView, textOnly = false): Promise<void> {
  const resource = textOnly ? null : selectedClipboardResource(view.state);
  // 手机没有“复制文件”，文件链接按文字复制。
  if (!resource || resource.kind === "file") {
    await copyText(view.state.selection.ranges.filter((r) => !r.empty)
      .map((r) => view.state.sliceDoc(r.from, r.to)).join("\n"));
  } else {
    await copyImageToClipboard(resource.url);
  }
}

export function copyEditorSelectionSafe(view: EditorView, textOnly = false): void {
  void copyEditorSelection(view, textOnly).catch((error) =>
    useAppStore.getState().showToast(tr("复制失败：{{0}}", { 0: String(error) }), "error"),
  );
}

/** Keep Ctrl/Cmd+C and the context menu's Copy action consistent. */
export const resourceClipboard = EditorView.domEventHandlers({
  copy(event, view) {
    if (!selectedClipboardResource(view.state)) return false;
    event.preventDefault();
    copyEditorSelectionSafe(view);
    return true;
  },
});
