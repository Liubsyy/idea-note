import { tr } from "../i18n/core.ts";
// Paste or drop images / files into a markdown note: the real file is written
// to the directory configured in Settings › 图片/附件, and a markdown reference
// (image embed or attachment link) is inserted. Three sources are handled:
//   1. blobs on the web clipboard (screenshots, copied images, dragged files)
//   2. real files copied in Finder/Explorer (resolved via the native clipboard)
//   3. real files dropped onto the editor from the OS (handleEditorDrop, whose
//      paths come from the native drag-drop event App listens for)

import type { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";

import { useAppStore, isDraftPath } from "../store/useAppStore";
import { fileDirsOf } from "../store/useSettingsStore";
import type { FileKind } from "./fileDirs";
import {
  basename,
  dirname,
  isImageFile,
  saveFileToDir,
  writeBinaryFile,
} from "./fs";
import { readClipboardText } from "./clipboard";

interface Target {
  /** Absolute directory the file is written into. */
  dir: string;
  /** Build the markdown link/src for the final (possibly suffixed) filename. */
  makeLink: (filename: string) => string;
}

/** Collapse repeated/edge slashes; drop empty segments. Keeps a leading "/". */
function joinPath(...parts: string[]): string {
  const lead = parts[0]?.startsWith("/") ? "/" : "";
  const segs = parts
    .join("/")
    .split(/[\\/]+/)
    .filter(Boolean);
  return lead + segs.join("/");
}

/** Path of `toPath` relative to directory `fromDir` (both absolute), using "/". */
function relativeFrom(fromDir: string, toPath: string): string {
  const from = fromDir.split(/[\\/]+/).filter(Boolean);
  const to = toPath.split(/[\\/]+/).filter(Boolean);
  let i = 0;
  while (i < from.length && i < to.length && from[i] === to[i]) i++;
  const up = from.slice(i).map(() => "..");
  const down = to.slice(i);
  const rel = [...up, ...down].join("/");
  return rel || ".";
}

/**
 * Resolve where a file of `kind` should be written and how its link is formed,
 * from the current settings + active note. Returns null (with a toast) when it
 * can't be resolved, e.g. while the note is an unsaved draft.
 */
function resolveTarget(kind: FileKind): Target | null {
  const s = useAppStore.getState();
  const { base, sub } = fileDirsOf(basename(s.workspacePath ?? ""))[kind];

  const mdPath = s.activeFilePath;
  const mdDir = mdPath && !isDraftPath(mdPath) ? dirname(mdPath) : null;

  if (base === "project") {
    const ws = s.workspacePath;
    if (!ws) {
      s.showToast(tr("当前没有打开的工程，无法保存到工程目录"), "error");
      return null;
    }
    const dir = joinPath(ws, sub);
    if (!mdDir) {
      s.showToast(tr("请先保存笔记后再插入文件"), "error");
      return null;
    }
    return { dir, makeLink: (f) => relativeFrom(mdDir, joinPath(dir, f)) };
  }

  // "relative": a sub-folder beside the note itself.
  if (!mdDir) {
    s.showToast(tr("请先保存笔记后再插入文件"), "error");
    return null;
  }
  return { dir: joinPath(mdDir, sub), makeLink: (f) => joinPath(sub, f) };
}

/** Replace whitespace / markdown- and URL-hostile chars so the link stays valid
 *  without needing escaping (the extension is preserved). */
function sanitizeName(name: string): string {
  return name.replace(/[\s()[\]<>#?*|"]+/g, "_").replace(/_+/g, "_");
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A timestamp stem like 20260625-143012 for blobs that arrive without a name. */
function timestamp(): string {
  const d = new Date();
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

/** A filename for a pasted blob: its own name when meaningful, else generated. */
function deriveBlobName(file: File, isImage: boolean): string {
  if (file.name && file.name.trim()) return file.name;
  const subtype = file.type.split("/")[1] || (isImage ? "png" : "bin");
  const ext = subtype === "jpeg" ? "jpg" : subtype;
  return `${isImage ? "image" : "file"}-${timestamp()}.${ext}`;
}

interface Ref {
  link: string;
  name: string;
  isImage: boolean;
}

/** Insert image embeds / attachment links one per line, at document position
 *  `at` (where a drop landed) or over the current selection when it's omitted.
 *  The destination is <>-wrapped (CommonMark) so a link stays valid even when
 *  the configured directory or note path contains spaces. */
function insertRefs(view: EditorView, refs: Ref[], at?: number | null): void {
  if (refs.length === 0) return;
  const text = refs
    .map((r) => (r.isImage ? `![](<${r.link}>)` : `[${r.name}](<${r.link}>)`))
    .join("\n");
  const range = view.state.selection.main;
  const from = at ?? range.from;
  const to = at ?? range.to;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: EditorSelection.cursor(from + text.length),
  });
  view.focus();
}

const toastError = (e: unknown) =>
  useAppStore.getState().showToast(e instanceof Error ? e.message : String(e), "error");

/** Fallback for path-less clipboard data (screenshots, images copied from a web
 *  page): there is no file on disk, so the blob's bytes are shipped to Rust.
 *  Real on-disk files go through saveByPaths instead (no bytes through the
 *  webview) — see savePastedFiles. */
async function saveBlobs(view: EditorView, files: File[]): Promise<void> {
  const refs: Ref[] = [];
  for (const file of files) {
    const isImage = file.type.startsWith("image/") || isImageFile(file.name);
    const target = resolveTarget(isImage ? "image" : "attachment");
    if (!target) return;
    const name = sanitizeName(deriveBlobName(file, isImage));
    try {
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      const created = await writeBinaryFile(target.dir, name, bytes);
      const finalName = basename(created);
      refs.push({ link: target.makeLink(finalName), name: finalName, isImage });
    } catch (e) {
      toastError(e);
      return;
    }
  }
  insertRefs(view, refs);
}

/**
 * 从相册选图或拍照，存进和粘贴图片相同的目录，返回笔记里要写的相对路径。
 * 取消时返回 null。用网页自带的选择器，iOS 和 Android 都会给出相册和相机。
 */
export function pickImage(findTarget = () => resolveTarget("image")): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.style.display = "none";
    const done = () => input.remove();
    input.addEventListener("cancel", () => { done(); resolve(null); });
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      done();
      if (!file) return resolve(null);
      const target = findTarget();
      if (!target) return resolve(null);
      void file.arrayBuffer()
        .then((data) => writeBinaryFile(target.dir, sanitizeName(deriveBlobName(file, true)), Array.from(new Uint8Array(data))))
        .then((created) => resolve(target.makeLink(basename(created))), reject);
    });
    document.body.appendChild(input);
    input.click();
  });
}

/**
 * 随手记里选的图。写好后可能换个地方存，所以草稿里先写从笔记本根目录算起的路径，
 * 开头带斜杠，保存时由 placeCaptureImages 换成正式的。
 */
export function pickCaptureImage(noteDir: string): Promise<string | null> {
  const { workspacePath: root } = useAppStore.getState();
  if (!root) return Promise.resolve(null);
  const { base, sub } = fileDirsOf(basename(root)).image;
  const dir = joinPath(base === "relative" ? noteDir : root, sub);
  return pickImage(() => ({ dir, makeLink: (f) => `/${relativeFrom(root, joinPath(dir, f))}` }));
}

/**
 * 保存随手记时换成从所在目录算起的路径。图片跟着笔记放、而保存的地方又换过时，复制过去。
 * moved 是复制过的原图，笔记存好后删掉。
 */
export async function placeCaptureImages(text: string, noteDir: string): Promise<{ text: string; moved: string[] }> {
  const { workspacePath: root } = useAppStore.getState();
  const links = new Map<string, string>();
  const moved: string[] = [];
  if (!root) return { text, moved };
  const { base, sub } = fileDirsOf(basename(root)).image;
  const dir = joinPath(noteDir, sub);
  const pattern = /(!\[[^\]]*\]\(<)(\/[^<>\n]+)(>\))/g;
  for (const [, , link] of text.matchAll(pattern)) {
    if (links.has(link)) continue;
    let path = joinPath(root, link);
    if (base === "relative" && dirname(path) !== dir) {
      try {
        const copy = await saveFileToDir(path, dir, basename(path));
        moved.push(path);
        path = copy;
      } catch {
        // 原图没了，或者存不进去：留在原处，笔记照常保存。
      }
    }
    links.set(link, relativeFrom(noteDir, path));
  }
  return { text: text.replace(pattern, (_all, open: string, link: string, close: string) => open + links.get(link) + close), moved };
}

/** 菜单里的“粘贴”只有文字；图片走系统粘贴，由 handleEditorPaste 处理。 */
export async function pasteEditorClipboard(view: EditorView): Promise<void> {
  if (view.state.readOnly) return;
  const text = await readClipboardText();
  if (text && !view.state.readOnly)
    view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true });
  view.focus();
}

/**
 * Editor paste handler (markdown notes only). Returns true when the paste was
 * consumed as a file paste; false lets CodeMirror handle it as a normal text
 * paste. The actual file writes + link insertion run asynchronously.
 */
export function handleEditorPaste(view: EditorView, event: ClipboardEvent): boolean {
  const dt = event.clipboardData;

  const blobs: File[] = [];
  if (dt) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) blobs.push(f);
      }
    }
  }

  // Plain text and no file on the clipboard → let CodeMirror paste it normally.
  const types = dt ? Array.from(dt.types) : [];
  if (blobs.length === 0 && types.some((t) => t.startsWith("text/"))) return false;

  // A file is involved — either as a web blob, a real file on the native
  // clipboard, or both. Prefer copying the on-disk file by path over reading
  // the blob's bytes; see savePastedFiles.
  event.preventDefault();
  if (blobs.length > 0) void saveBlobs(view, blobs);
  return true;
}
