// 应用这一侧：按需创建隔离页面，把代码送进去，把输出和结果接回来。

import { page } from "./page";

export type SandboxLang = "node" | "python";

export interface SandboxRun {
  lang: SandboxLang;
  code: string;
  env: Record<string, string>;
  timeoutMs: number;
  /** 最多保留多少个字符的输出。 */
  maxOutput: number;
  onOutput: (stream: "stdout" | "stderr", text: string) => void;
  onExit: (result: { code: number | null; timedOut: boolean; killed: boolean; truncated: boolean; ms: number }) => void;
  /** 环境没能启动，代码没有执行，或者解释器中途崩溃。 */
  onFail: (message: string) => void;
}

interface Job extends SandboxRun {
  id: number;
  left: number;
  startedAt: number;
  timer: number;
}

/** 环境启动最多等这么久，不算在代码的运行时间里。 */
const BOOT_MS = 60_000;
/** 这么久没有运行代码，就收起隔离页面，把 Python 占的内存还给系统。 */
const IDLE_MS = 3 * 60_000;

const jobs = new Map<number, Job>();
/** Python 一个占几十 MB 内存，排队一个个来。 */
const queue: Job[] = [];
let pythonJob: Job | null = null;
let nextId = 1;
let frame: Promise<HTMLIFrameElement> | null = null;
let pythonReady: Promise<void> | null = null;
let idleTimer = 0;

/**
 * Pyodide 测试过的最低版本是 Safari 16.4 和 Chrome 112。Safari 内核没有可靠的版本号，
 * 用同在 16.4 加入的 CompressionStream 判断。
 */
export function pythonSupported(): boolean {
  const chrome = /Chrome\/(\d+)/.exec(navigator.userAgent);
  return typeof WebAssembly === "object" && (chrome ? Number(chrome[1]) >= 112 : typeof CompressionStream === "function");
}

function openFrame(): Promise<HTMLIFrameElement> {
  frame ??= new Promise((resolve) => {
    const el = document.createElement("iframe");
    el.setAttribute("sandbox", "allow-scripts");
    el.setAttribute("aria-hidden", "true");
    el.title = "代码运行";
    el.style.display = "none";
    el.srcdoc = page;
    const onReady = (event: MessageEvent) => {
      if (event.source !== el.contentWindow || event.data?.type !== "ready") return;
      window.removeEventListener("message", onReady);
      window.addEventListener("message", onMessage);
      resolve(el);
    };
    window.addEventListener("message", onReady);
    document.body.append(el);
  });
  return frame;
}

function closeFrame() {
  void frame?.then((el) => el.remove());
  window.removeEventListener("message", onMessage);
  frame = pythonReady = null;
}

const post = (el: HTMLIFrameElement, message: unknown, transfer: Transferable[] = []) =>
  el.contentWindow?.postMessage(message, "*", transfer);

/** Python 的文件有十几 MB，第一次用到才读。 */
function sendPython(el: HTMLIFrameElement): Promise<void> {
  pythonReady ??= (async () => {
    const { pythonFiles } = await import("./pythonFiles");
    const files = await pythonFiles();
    post(el, { type: "files", files }, [files.wasm]);
  })();
  pythonReady.catch(() => { pythonReady = null; });
  return pythonReady;
}

/** 结束一次运行；返回 false 表示它早就结束了。 */
function close(job: Job): boolean {
  window.clearTimeout(job.timer);
  if (!jobs.delete(job.id)) return false;
  if (pythonJob === job) {
    pythonJob = null;
    const next = queue.shift();
    if (next) void launch(next);
  }
  if (!jobs.size) idleTimer = window.setTimeout(closeFrame, IDLE_MS);
  return true;
}

function interrupt(job: Job, how: "timedOut" | "killed") {
  const at = queue.indexOf(job);
  if (at >= 0) queue.splice(at, 1);
  else void frame?.then((el) => post(el, { type: "stop", id: job.id }));
  const ms = job.startedAt ? Math.round(performance.now() - job.startedAt) : 0;
  if (close(job)) job.onExit({ code: null, timedOut: false, killed: false, truncated: job.left <= 0, ms, [how]: true });
}

function fail(job: Job, message: string) {
  void frame?.then((el) => post(el, { type: "stop", id: job.id }));
  if (close(job)) job.onFail(message);
}

/** 笔记里的代码也能伪造这些消息，最多骗过它自己的结果，所以只检查类型和长度。 */
function onMessage(event: MessageEvent) {
  const data = event.data;
  const job = jobs.get(data?.id);
  if (!job) return;
  void frame?.then((el) => {
    if (event.source !== el.contentWindow || !jobs.has(job.id)) return;
    if (data.type === "started" && !job.startedAt) {
      job.startedAt = performance.now();
      window.clearTimeout(job.timer);
      job.timer = window.setTimeout(() => interrupt(job, "timedOut"), job.timeoutMs);
    } else if (data.type === "output" && Array.isArray(data.parts)) {
      for (const part of data.parts) {
        const text = String(part?.text ?? "").slice(0, job.left);
        job.left -= text.length;
        if (text) job.onOutput(part.stream === "stderr" ? "stderr" : "stdout", text);
      }
    } else if (data.type === "exit") {
      if (close(job)) job.onExit({ code: Number(data.code) || 0, timedOut: false, killed: false, truncated: !!data.truncated, ms: Number(data.ms) || 0 });
    } else if (data.type === "failed") fail(job, `没能运行：${String(data.message)}`);
  });
}

async function launch(job: Job) {
  if (job.lang === "python") pythonJob = job;
  job.timer = window.setTimeout(() => fail(job, "运行环境没能启动，请重试。"), BOOT_MS);
  try {
    const el = await openFrame();
    if (job.lang === "python") await sendPython(el);
    if (!jobs.has(job.id)) return;
    post(el, { type: "start", id: job.id, lang: job.lang, code: job.code, env: job.env, maxOutput: job.maxOutput });
  } catch (error) {
    fail(job, `没能运行：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 开始运行，返回停止它的函数。 */
export function runInSandbox(run: SandboxRun): () => void {
  const job: Job = { ...run, id: nextId++, left: run.maxOutput, startedAt: 0, timer: 0 };
  window.clearTimeout(idleTimer);
  jobs.set(job.id, job);
  if (job.lang === "python" && pythonJob) queue.push(job);
  else void launch(job);
  return () => interrupt(job, "killed");
}
