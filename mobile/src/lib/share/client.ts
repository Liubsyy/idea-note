// 分享笔记和文件夹。改自电脑版的 src/lib/share/client.ts：接口、发布内容的格式和安全规则都相同；
// 文件夹里的隐藏文件和符号链接一律不公开，附件由 Rust 直接上传，不经过网页。

import { Text } from "@codemirror/state";
import { invoke } from "@tauri-apps/api/core";
import { redactSecrets, replaceResources, resourceReferences, stripHtmlComments } from "../../renderer/snapshot";
import { useInputStore } from "../../store/useInputStore";
import { useRunStore } from "../../store/useRunStore";
import { fetch } from "../ai/http";
import { isCloseFenceFor, openingFenceOf } from "../codeRun/fenceAttrs";
import { basename } from "../fs";
import { isInside, resolvePath, scanInputBlocks } from "../inputs/sources";
import { folderFileUrl, folderReference, refusedName } from "./folder";
import { checkedKey, serviceUrl, sizeText } from "./service";

export interface Service { url: string; key: string }
/** hidden 是被管理员下架。 */
export interface RemoteShare {
  id: string; title: string; status: "active" | "revoked" | "hidden"; version: number; bytes: number;
  expiresAt: number | null; updatedAt: number; kind?: "note" | "folder";
}

type RunRecord = ReturnType<typeof useRunStore.getState>["records"][number];
/** 和 share-service/renderer 里 viewer.ts、folder.ts 的定义相同，网页按它显示。 */
interface NoteContent {
  markdown: string;
  inputs: Record<string, Record<string, unknown>>;
  results: (Pick<RunRecord, "code" | "info" | "componentResult" | "inputSummary" | "ms"> & { inputs: null })[];
}
interface DocumentHead { title: string; expiresAt: number | null; assets: string[]; appearance: Record<string, string> }
type ShareDocument = DocumentHead & { format: 1 } & NoteContent;
export type FolderEntry =
  | { kind: "directory"; path: string }
  | { kind: "markdown"; path: string; content: NoteContent }
  | { kind: "file"; path: string; asset: string; mime: string; size: number };
type FolderDocument = DocumentHead & { format: 2; entries: FolderEntry[] };

export type AttachmentWarning = "outside" | "hidden";
export interface ShareFile {
  /** 笔记里的写法。分享文件夹时是里面的相对路径；引用了文件夹外面的，是“笔记路径\0写法”。 */
  source: string;
  /** 真实位置；笔记里写的是个链接时，和看起来的位置不同。 */
  path: string;
  name: string;
  size: number;
  mime: string;
  warnings: AttachmentWarning[];
}
export interface PreparedShare {
  document: ShareDocument | FolderDocument;
  files: ShareFile[];
  /** 去掉了几处 HTML 注释：它们不会显示，作者容易忘记里面写了什么。 */
  removedComments: number;
  /** 有几处加密内容换成了占位。 */
  secrets: boolean;
  /** 准备时的正文，发布前核对没有变过。文件夹是空的，它靠重新扫描来核对。 */
  content: string;
  folder?: {
    path: string;
    scan: FolderScan;
    /** 笔记里指向的、但不在分享里的本地文件，对方打不开。 */
    broken: string[];
  };
}

interface FolderScan {
  /** path 是相对路径，real 是磁盘上的位置。 */
  entries: { kind: "directory" | "file"; path: string; real: string; size: number; mtime: number; text: string | null }[];
  /** 隐藏文件和符号链接，没有公开。 */
  excluded: string[];
}
const scanFolder = (path: string) => invoke<FolderScan>("share_folder_scan", { path });

async function request<T>({ url, key }: Service, path: string, init: { method?: string; json?: unknown; file?: string; headers?: Record<string, string> } = {}): Promise<T> {
  const origin = serviceUrl(url);
  const response = await fetch(`${origin}/api/v1/${path}`, {
    method: init.method,
    headers: { Authorization: `Bearer ${checkedKey(key)}`, ...(init.json !== undefined && { "Content-Type": "application/json" }), ...init.headers },
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
    file: init.file,
  });
  const body = await response.text();
  let data: { error?: unknown } | null;
  try {
    data = JSON.parse(body);
  } catch {
    throw new Error(`${origin} 不是分享服务，检查服务地址`);
  }
  if (!response.ok) {
    if (response.status === 401) throw new Error("发布密钥不对，或者已经停用");
    throw new Error(typeof data?.error === "string" ? data.error : `分享服务出错了（${response.status}）`);
  }
  return data as T;
}

/** 能连上，而且密钥有效。 */
export const checkService = (service: Service) => request<unknown>(service, "me");

export async function listShares(service: Service): Promise<RemoteShare[]> {
  const rows = await request<RemoteShare[]>(service, "shares");
  if (!Array.isArray(rows) || rows.some((s) => typeof s?.id !== "string" || typeof s.title !== "string" || !Number.isFinite(s.version)))
    throw new Error("分享服务返回的内容不对，检查服务地址和版本");
  return rows;
}
export const revokeShare = (service: Service, id: string) => request<unknown>(service, `shares/${id}`, { method: "DELETE" });
export const shareLink = (service: Service, id: string) => `${serviceUrl(service.url)}/share/${id}`;
export const isLive = (share: RemoteShare) => share.status === "active" && (!share.expiresAt || share.expiresAt > Date.now());

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml",
  webp: "image/webp", avif: "image/avif", bmp: "image/bmp", pdf: "application/pdf",
};
const mimeOf = (name: string) => MIME[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

const APPEARANCE_KEYS = [
  "--bg", "--bg-elev", "--text", "--text-muted", "--border", "--accent", "--heading", "--hover", "--selection",
  "--editor-font-family", "--editor-font-size", "--editor-font-weight", "--editor-strong-font-weight", "--editor-line-height",
  "--editor-heading-scale", "--inline-code-bg", "--text-soft", "--active", "--code-bg", "--code-text", "--shadow",
];

/** 笔记里现有的代码块。运行后又改过的代码，结果不再对得上，不发布。 */
function codeBodies(markdown: string): Set<string> {
  const doc = Text.of(markdown.split("\n"));
  const out = new Set<string>();
  for (let i = 1; i <= doc.lines; i++) {
    const opening = openingFenceOf(doc.line(i).text);
    if (!opening) continue;
    let end = i + 1;
    while (end <= doc.lines && !isCloseFenceFor(doc.line(end).text, opening)) end++;
    if (end <= doc.lines && end > i + 1) out.add(doc.sliceString(doc.line(i + 1).from, doc.line(end - 1).to));
    i = end;
  }
  return out;
}

/** 别人给的笔记可能引用笔记本外面的文件或隐藏文件，要用户看过才上传。 */
function attachmentWarnings(root: string, target: string): AttachmentWarning[] {
  const inside = isInside(root, target);
  const warnings: AttachmentWarning[] = inside ? [] : ["outside"];
  if ((inside ? target.slice(root.length) : target).split("/").some((part) => part.startsWith("."))) warnings.push("hidden");
  return warnings;
}

const resultSources = (value: RunRecord["componentResult"]): string[] =>
  value?.type === "image" ? [value.data].flat().map(String)
    : value?.type === "markdown" || value?.type === "html" ? resourceReferences(String(value.data)).map((r) => r.source)
    : [];

/** 笔记和运行结果里引用的本地文件。 */
function localSources({ markdown, results }: NoteContent): string[] {
  const all = [...resourceReferences(markdown).map((r) => r.source), ...results.flatMap((r) => resultSources(r.componentResult))];
  return [...new Set(all)].filter((source) => !/^(https?:|data:|#|mailto:)/i.test(source));
}

function appearance(): Record<string, string> {
  const style = getComputedStyle(document.documentElement);
  const out = Object.fromEntries(APPEARANCE_KEYS.map((k) => [k, style.getPropertyValue(k).trim()]).filter(([, v]) => v));
  out["--share-color-scheme"] = document.documentElement.classList.contains("dark") ? "dark" : "light";
  return out;
}

/** 一篇笔记里要公开的内容：去掉密文和注释，带上填过的参数和运行结果。 */
function noteContent(path: string, content: string) {
  const redacted = redactSecrets(content);
  const { markdown, removed } = stripHtmlComments(redacted);
  // 选过的文件只公开名字，不公开它在手机上的位置。
  const picked: { source: string; name: string }[] = [];
  const values = useInputStore.getState().values;
  const inputs = Object.fromEntries(scanInputBlocks(Text.of(markdown.split("\n"))).map((block) => [
    block.id,
    Object.fromEntries(block.schema.fields.map((field) => {
      const value = values[`${path} ${block.id}`]?.[field.name] ?? field.value;
      if (field.type !== "file" || typeof value !== "string") return [field.name, value];
      picked.push({ source: value, name: basename(value) });
      return [field.name, basename(value)];
    })),
  ]));
  const bodies = codeBodies(markdown);
  const results = useRunStore.getState().records
    .filter((r) => r.filePath === path && r.status === "done" && r.exitCode === 0 && r.componentResult && bodies.has(r.code))
    .map((r) => ({
      code: r.code, info: r.info, componentResult: structuredClone(r.componentResult), inputs: null, ms: r.ms,
      inputSummary: picked.reduce((text, file) => (file.source ? text.split(file.source).join(file.name) : text), r.inputSummary),
    }));
  return { note: { markdown, inputs, results } as NoteContent, removed, secrets: redacted !== content };
}

const decodedPath = (source: string) => {
  try { return decodeURIComponent(source); } catch { return source; /* 名字里本来就有百分号 */ }
};

function refuseTemporary(source: string) {
  if (/^(asset:|tauri:|blob:|javascript:)/i.test(source)) throw new Error(`笔记里有一个临时地址，分享后打不开：${source}`);
}

/** 笔记引用的一个附件。root 是笔记本，在它外面的要用户确认。 */
async function attachment(root: string, note: string, decoded: string): Promise<Omit<ShareFile, "source">> {
  const target = resolvePath(note, decoded);
  if (!target) throw new Error(`找不到附件：${decoded}`);
  // 写的位置和真实位置都要看：笔记本里的文件可能是个链接，指向别的地方。
  const real = await invoke<{ size: number; path: string; root: string }>("share_resource_stat", { path: target, root })
    .catch((e) => { throw new Error(`${String(e)}：${decoded}`); });
  const found = [...attachmentWarnings(root, target), ...attachmentWarnings(real.root, real.path)];
  return {
    path: real.path, name: basename(real.path), size: real.size, mime: mimeOf(real.path),
    warnings: (["outside", "hidden"] as const).filter((w) => found.includes(w)),
  };
}

/** 整理出要公开的内容，还没有联网。 */
export async function prepareShare(root: string, path: string, content: string): Promise<PreparedShare> {
  const { note, removed, secrets } = noteContent(path, content);
  const files: ShareFile[] = [];
  for (const source of localSources(note)) {
    refuseTemporary(source);
    const decoded = decodedPath(source);
    if (/\.(?:md|markdown)(?:[#?].*)?$/i.test(decoded)) throw new Error(`笔记里链接了另一篇笔记「${basename(decoded)}」，它不会一起分享。先去掉这个链接，或者换成那篇笔记的分享链接`);
    files.push({ source, ...await attachment(root, path, decoded) });
  }
  return {
    document: { format: 1, title: "", ...note, expiresAt: null, assets: [], appearance: appearance() },
    files, removedComments: removed, secrets, content,
  };
}

/** 整理一个文件夹：里面的笔记、文件，以及笔记引用的、放在文件夹外面的附件。 */
export async function prepareFolder(root: string, path: string): Promise<PreparedShare> {
  const scan = await scanFolder(path);
  const names = new Set(scan.entries.map((e) => e.path));
  const entries: FolderEntry[] = [];
  const files: ShareFile[] = [];
  const broken: string[] = [];
  let removedComments = 0;
  let secrets = false;
  for (const e of scan.entries) {
    if (refusedName(e.path)) throw new Error(`「${e.path}」的名字里有冒号之类的符号，不能分享，先改个名字`);
    if (e.kind === "directory") {
      entries.push({ kind: "directory", path: e.path });
    } else if (e.text === null) {
      entries.push({ kind: "file", path: e.path, asset: "", mime: mimeOf(e.path), size: e.size });
      files.push({ source: e.path, path: e.real, name: basename(e.path), size: e.size, mime: mimeOf(e.path), warnings: [] });
    } else {
      const full = `${path}/${e.path}`;
      const made = noteContent(full, e.text);
      entries.push({ kind: "markdown", path: e.path, content: made.note });
      removedComments += made.removed;
      secrets ||= made.secrets;
      for (const source of localSources(made.note)) {
        const target = folderReference(e.path, source);
        if (target && names.has(target.path)) continue;
        refuseTemporary(source);
        const decoded = decodedPath(source.split(/[?#]/)[0]);
        const absolute = resolvePath(full, decoded);
        // 文件夹里缺的、没公开的，不悄悄带上；别的笔记也不带。
        const file = absolute && !isInside(path, absolute) && !/\.(md|markdown)$/i.test(decoded)
          ? await attachment(root, full, decoded).catch(() => null) : null;
        if (file) files.push({ source: `${e.path}\0${source}`, ...file });
        else broken.push(`${e.path}：${decoded}`);
      }
    }
  }
  if (!entries.some((e) => e.kind !== "directory")) throw new Error("这里面没有可以分享的笔记或文件");
  return {
    document: { format: 2, title: "", expiresAt: null, assets: [], appearance: appearance(), entries },
    files, removedComments, secrets, content: "", folder: { path, scan, broken },
  };
}

function rewrite(note: NoteContent, urls: Map<string, string>) {
  note.markdown = replaceResources(note.markdown, resourceReferences(note.markdown), urls);
  for (const { componentResult: value } of note.results) {
    if (value?.type === "image") value.data = Array.isArray(value.data) ? value.data.map((src) => urls.get(src) ?? src) : urls.get(value.data) ?? value.data;
    if (value?.type === "markdown" || value?.type === "html") value.data = replaceResources(String(value.data), resourceReferences(String(value.data)), urls);
  }
}

/** 附件上传后，把文件夹里的引用换成网页上的地址。 */
function linkFolder(document: FolderDocument, shareId: string, urls: Map<string, string>) {
  const byPath = new Map(document.entries.map((e) => [e.path, e]));
  for (const e of document.entries) if (e.kind === "file") e.asset = urls.get(e.path)!;
  for (const e of document.entries) {
    if (e.kind !== "markdown") continue;
    rewrite(e.content, new Map(localSources(e.content).map((source) => {
      const target = folderReference(e.path, source);
      const found = target && byPath.get(target.path);
      return [source, urls.get(`${e.path}\0${source}`)
        ?? (found?.kind === "file" ? found.asset + target!.suffix : folderFileUrl(shareId, target?.path || "__unavailable__", target?.suffix))];
    })));
  }
}

const MAX_BODY = 5 * 1024 * 1024;
const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** 传之前先看放不放得下，免得传到一半才被拒绝。 */
async function checkLimits(service: Service, { document, files }: PreparedShare) {
  const { settings } = await request<{ settings: { maxAssetBytes: number; maxShareBytes: number } }>(service, "me");
  const unique = [...new Map(files.map((f) => [f.path, f])).values()];
  const large = unique.find((f) => f.size > settings.maxAssetBytes);
  if (large) throw new Error(`「${large.name}」有 ${sizeText(large.size)}，分享服务每个文件最多 ${sizeText(settings.maxAssetBytes)}`);
  if (bytesOf(document) > MAX_BODY) throw new Error("笔记的正文加起来超过 5 MB，不能一起分享");
  const total = bytesOf(document) + unique.reduce((sum, f) => sum + f.size, 0);
  if (total > settings.maxShareBytes) throw new Error(`一共 ${sizeText(total)}，分享服务每次最多 ${sizeText(settings.maxShareBytes)}`);
}

/** 上传附件，再一次性换上新内容；中途失败时，原来的分享不受影响。 */
export async function publishShare(
  service: Service, prepared: PreparedShare, title: string, expiresAt: number | null,
  current: RemoteShare | null, approved: ReadonlySet<string>,
): Promise<RemoteShare> {
  const refused = prepared.files.find((f) => f.warnings.length && !approved.has(f.path));
  if (refused) throw new Error(`先确认要不要公开 ${refused.name}`);
  if (prepared.folder) {
    // 用户看过清单以后又多出来的文件，不能跟着公开。
    if (JSON.stringify(await scanFolder(prepared.folder.path)) !== JSON.stringify(prepared.folder.scan)) throw new Error("文件夹里刚刚有了变化，重新打开分享再试");
    await checkLimits(service, prepared);
  }
  const stage = await request<{ id: string; shareId: string }>(service, "uploads", { method: "POST", json: { shareId: current?.id, version: current?.version } });
  const urls = new Map<string, string>();
  const uploaded = new Map<string, { id: string; url: string }>();
  for (const file of prepared.files) {
    let asset = uploaded.get(file.path);
    if (!asset) {
      asset = await request<{ id: string; url: string }>(service, `uploads/${stage.id}/assets`, {
        method: "POST", file: file.path, headers: { "Content-Type": file.mime, "X-File-Name": encodeURIComponent(file.name) },
      });
      uploaded.set(file.path, asset);
    }
    urls.set(file.source, asset.url);
  }
  const document = structuredClone(prepared.document);
  Object.assign(document, { title, expiresAt, assets: [...uploaded.values()].map((a) => a.id) });
  if (document.format === 1) rewrite(document, urls);
  else linkFolder(document, stage.shareId, urls);
  if (bytesOf(document) > MAX_BODY) throw new Error("正文超过 5 MB，不能分享");
  return request<RemoteShare>(service, `uploads/${stage.id}/commit`, { method: "POST", json: document });
}
