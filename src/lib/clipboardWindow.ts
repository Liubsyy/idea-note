import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow, WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { tr } from "../i18n/core";
import { getActiveView } from "./codemirror/activeView";

export const CLIPBOARD_WINDOW = "clipboard";
export const CLIPBOARD_REOPEN = "clipboard-reopen";
const INSERT = "clipboard-insert";
const RESULT = "clipboard-insert-result";
const TARGET = "idea-note.clipboard-editor";
const PIN = "idea-note.clipboard-position";

export function clipboardPinned() {
  try { return JSON.parse(localStorage.getItem(PIN) ?? "null")?.pinned === true; }
  catch { return false; }
}

export async function setClipboardPin(pinned: boolean) {
  await getCurrentWebviewWindow().setAlwaysOnTop(pinned);
  try { localStorage.setItem(PIN, JSON.stringify({ pinned })); }
  catch { /* The current window still has its native pin state. */ }
}

export function rememberClipboardEditor() {
  localStorage.setItem(TARGET, getCurrentWebviewWindow().label);
}

export async function openClipboardWindow() {
  rememberClipboardEditor();
  const existing = await WebviewWindow.getByLabel(CLIPBOARD_WINDOW);
  if (existing) {
    const hidden = !(await existing.isVisible());
    await existing.show();
    await existing.setFocus();
    if (hidden) await emitTo(CLIPBOARD_WINDOW, CLIPBOARD_REOPEN);
    return;
  }

  // Coordinates are logical screen pixels. The window-state plugin restores
  // the last native frame on subsequent launches, including other monitors.
  const editor = getCurrentWebviewWindow();
  const [origin, size, scale] = await Promise.all([
    editor.innerPosition(), editor.innerSize(), editor.scaleFactor(),
  ]);
  const width = 380, height = 520;
  const win = new WebviewWindow(CLIPBOARD_WINDOW, {
    url: "index.html", title: tr("云剪贴板"),
    width, height, minWidth: 320, minHeight: 300,
    x: Math.round(origin.x / scale) + 8,
    y: Math.round(origin.y / scale + Math.max(8, size.height / scale - height - 44)),
    decorations: false, maximizable: false, minimizable: false,
    alwaysOnTop: clipboardPinned(),
  });
  await win.once("tauri://error", ({ payload }) => window.alert(String(payload)));
}

type Request = { id: string; text: string };
type Result = { id: string; ok: boolean };

export function listenForClipboardInsert() {
  const editor = getCurrentWebviewWindow();
  return editor.listen<Request>(INSERT, async ({ payload: { id, text } }) => {
    const view = getActiveView();
    let ok = false;
    if (view && !view.state.readOnly && localStorage.getItem(TARGET) === editor.label) {
      view.dispatch(view.state.replaceSelection(text));
      view.focus();
      ok = true;
    }
    await emitTo(CLIPBOARD_WINDOW, RESULT, { id, ok });
    if (ok) await editor.setFocus();
  });
}

export async function insertFromClipboard(text: string) {
  const target = localStorage.getItem(TARGET);
  const unavailable = () => Error(tr("请先打开可编辑的笔记"));
  if (!target || !/^main(-\d+)?$/.test(target)) throw unavailable();
  const id = crypto.randomUUID();
  let resolve!: (ok: boolean) => void;
  const result = new Promise<boolean>(done => { resolve = done; });
  const stop = await getCurrentWebviewWindow().listen<Result>(RESULT, ({ payload }) => {
    if (payload.id === id) resolve(payload.ok);
  });
  const timer = window.setTimeout(() => resolve(false), 4000);
  try {
    await emitTo(target, INSERT, { id, text });
    if (!(await result)) throw unavailable();
  } finally {
    window.clearTimeout(timer);
    stop();
  }
}
