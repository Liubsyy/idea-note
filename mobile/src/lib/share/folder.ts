// 分享文件夹时，笔记里的相对链接怎么对应到网页上。和 share-service/renderer/folder.ts 的规则相同。

/** 笔记里的本地引用，指向分享的文件夹里的哪一项。指到外面，或者是网址时为 null。 */
export function folderReference(note: string, source: string): { path: string; suffix: string } | null {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(source)) return null;
  const split = source.search(/[?#]/);
  const raw = split < 0 ? source : source.slice(0, split);
  let decoded: string;
  try { decoded = decodeURIComponent(raw).replace(/\\/g, "/"); } catch { return null; }
  if (decoded.startsWith("/") || /^[a-z]:/i.test(decoded)) return null;
  const parts = note.split("/").slice(0, -1);
  for (const part of decoded.split("/")) {
    if (!part || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (!parts.length) return null;
    else parts.pop();
  }
  return { path: parts.join("/"), suffix: split < 0 ? "" : source.slice(split) };
}

/** 网页上打开文件夹里某个文件的地址。 */
export const folderFileUrl = (shareId: string, path: string, suffix = "") =>
  `/share/${shareId}?file=${encodeURIComponent(path)}${suffix.includes("#") ? suffix.slice(suffix.indexOf("#")) : ""}`;

/** 服务器不收的名字。 */
export const refusedName = (path: string) => /[\\:\x00-\x1f\x7f]/.test(path);
