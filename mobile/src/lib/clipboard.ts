import { tr } from "../i18n/core.ts";
// Clipboard helpers for the file tree context menu.

import { invoke } from "@tauri-apps/api/core";
import { toDisplaySrc } from "./imagePath";

/** Copy plain text, falling back to execCommand when the async API is blocked. */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
}

/** Read plain text, falling back to the Rust command when the async API is
 *  unavailable (WKWebView has no reliable clipboard read). */
export async function readClipboardText(): Promise<string> {
  try {
    const text = await navigator.clipboard.readText();
    if (text) return text;
  } catch {
    // fall through to the native path
  }
  try {
    return await invoke<string>("read_clipboard_text");
  } catch {
    return "";
  }
}

/** 把图片原尺寸放进剪贴板。手机上没有桌面版的原生剪贴板接口，用浏览器自带的。 */
export async function copyImageToClipboard(source: string): Promise<void> {
  const response = await fetch(toDisplaySrc(source));
  if (!response.ok) throw new Error(tr("图片读取失败（{{0}}）", { 0: response.status }));
  const objectUrl = URL.createObjectURL(await response.blob());
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context || !canvas.width || !canvas.height) throw new Error(tr("无法读取图片内容"));
    context.drawImage(image, 0, 0);
    const png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error(tr("图片转换失败"))), "image/png"),
    );
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
