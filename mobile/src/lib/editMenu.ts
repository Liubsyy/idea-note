// 编辑时长按弹出剪切、复制、粘贴。阅读时长按，iOS 会自己选词并弹菜单；在能编辑的地方
// 它只移动光标，要再点一下才有菜单，所以松手后由这里选词、请系统弹出来
// （src-tauri/src/edit_menu.rs，菜单里有哪几项也在那里定）。

import { invoke } from "@tauri-apps/api/core";

const HOLD = 450;
/** 按住前手指移动超过这么远就是在滚动；按住后再移动是在挪光标。 */
const SLOP = 10;
/** 松手后系统还要把光标放好；选词后也要等系统知道选中了什么，菜单里才有剪切和复制。 */
const SETTLE = 60;
const SELECTED = 120;

const words = new Intl.Segmenter("zh", { granularity: "word" });

/** pos 所在的词；是空白、标点或者在末尾时为 null。 */
export function wordAt(text: string, pos: number): [from: number, to: number] | null {
  const word = words.segment(text).containing(pos);
  return word?.isWordLike ? [word.index, word.index + word.segment.length] : null;
}

type Point = { x: number; y: number };
type Field = HTMLTextAreaElement | HTMLInputElement;

/** 笔记里正在编辑的地方：正文，或者表格单元格的输入框。 */
function editable(target: EventTarget | null): HTMLElement | null {
  const el = target instanceof Element ? target.closest<HTMLElement>("[contenteditable], textarea, input") : null;
  if (!el?.closest(".cm-content")) return null;
  if (el instanceof HTMLTextAreaElement) return el.readOnly ? null : el;
  if (el instanceof HTMLInputElement) return el.type === "text" && !el.readOnly ? el : null;
  return el.isContentEditable ? el : null;
}

const isField = (el: HTMLElement): el is Field => el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;

/** 手指按着的那个词，返回的函数把它选中。已经选中一段时不用再选。 */
function pressedWord(el: HTMLElement, at: Point): (() => void) | null {
  if (isField(el)) {
    const { selectionStart: start, selectionEnd: end, value } = el;
    if (start === null || start !== end) return null;
    // 按在最后一个字的右半边时，光标在末尾。
    const word = wordAt(value, start) ?? (start === value.length ? wordAt(value, start - 1) : null);
    return word && (() => el.setSelectionRange(...word));
  }
  const selection = document.getSelection();
  if (!selection || (!selection.isCollapsed && el.contains(selection.focusNode))) return null;
  // 第一次点进来时光标还不在这里，所以按手指的位置找，不看光标。
  const caret = document.caretRangeFromPoint(at.x, at.y);
  const node = caret?.startContainer;
  if (!caret || !(node instanceof Text) || !el.contains(node)) return null;
  const pos = caret.startOffset;
  for (const word of [wordAt(node.data, pos), pos ? wordAt(node.data, pos - 1) : null]) {
    if (!word) continue;
    const range = document.createRange();
    range.setStart(node, word[0]);
    range.setEnd(node, word[1]);
    // 按在一行后面的空白处时，光标也会落到行末，这时不选词。
    if ([...range.getClientRects()].some((r) => at.x >= r.left && at.x <= r.right))
      return () => selection.setBaseAndExtent(node, word[0], node, word[1]);
  }
  return null;
}

const nothingSelected = (el: HTMLElement) =>
  isField(el) ? el.selectionStart === el.selectionEnd : document.getSelection()?.isCollapsed !== false;

/** 菜单的箭头指向哪里：选中文字上边的中间，没有选中时是手指的位置。 */
function anchor(el: HTMLElement, at: Point): Point {
  const box = el.getBoundingClientRect();
  if (isField(el)) return { x: at.x, y: Math.min(at.y, box.top + 4) };
  const selection = document.getSelection();
  const rect = selection?.rangeCount ? selection.getRangeAt(0).getClientRects()[0] : null;
  return rect ? { x: rect.left + rect.width / 2, y: rect.top } : at;
}

export function listenForEditMenu(): void {
  let el: HTMLElement | null = null;
  let start: Point = { x: 0, y: 0 };
  let since = 0;
  let moved = false;
  let timer = 0;
  const reset = () => { window.clearTimeout(timer); el = null; };
  const options = { capture: true, passive: true };
  const open = (target: HTMLElement, select: (() => void) | null, at: Point, tries = 3) => {
    if (!target.isConnected) return;
    // 焦点刚从别处切进来时，系统放光标会晚一些，把选好的词又取消，要再选一次。
    if (select && tries && nothingSelected(target)) {
      select();
      timer = window.setTimeout(() => open(target, select, at, tries - 1), SELECTED);
      return;
    }
    const point = anchor(target, at);
    const view = window.visualViewport;
    void invoke("show_edit_menu", { x: point.x - (view?.offsetLeft ?? 0), y: point.y - (view?.offsetTop ?? 0) }).catch(() => {});
  };

  document.addEventListener("touchstart", (e) => {
    reset();
    if (e.touches.length !== 1) return;
    el = editable(e.target);
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    since = Date.now();
    moved = false;
  }, options);
  document.addEventListener("touchmove", (e) => {
    const { clientX, clientY } = e.touches[0];
    if (!el || Math.hypot(clientX - start.x, clientY - start.y) <= SLOP) return;
    if (Date.now() - since < HOLD) el = null;
    else moved = true;
  }, options);
  document.addEventListener("touchcancel", reset, options);
  document.addEventListener("touchend", (e) => {
    const target = el;
    el = null;
    if (!target || Date.now() - since < HOLD) return;
    const { clientX: x, clientY: y } = e.changedTouches[0];
    const select = moved ? null : pressedWord(target, start);
    timer = window.setTimeout(() => open(target, select, { x, y }), SETTLE);
  }, options);
}
