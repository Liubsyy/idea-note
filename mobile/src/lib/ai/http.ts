// 助手和分享共用的联网请求，由 Rust 代发（src-tauri/src/http.rs），网页的跨域限制管不到。
// 用法和返回值与浏览器的 fetch 相同，所以两家模型的客户端可以原样用电脑版的。

import { Channel, invoke } from "@tauri-apps/api/core";

interface Init {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** 上传这个文件的内容，代替 body。 */
  file?: string;
  signal?: AbortSignal;
}

type Event = { type: "status"; value: number } | { type: "text"; value: string } | { type: "end"; value: string | null };

export function fetch(url: string, init: Init = {}): Promise<Response> {
  const { method = "GET", headers = {}, body, file, signal } = init;
  const id = crypto.randomUUID();
  const encoder = new TextEncoder();
  const cancel = () => void invoke("http_cancel", { id }).catch(() => {});

  return new Promise((resolve, reject) => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    let over = false;
    const finish = (error?: unknown) => {
      if (over) return;
      over = true;
      signal?.removeEventListener("abort", abort);
      if (error === undefined) return stream.close();
      reject(error);
      stream.error(error);
    };
    const abort = () => {
      finish(signal?.reason ?? new DOMException("已停止", "AbortError"));
      cancel();
    };
    const content = new ReadableStream<Uint8Array>({
      start: (controller) => { stream = controller; },
      cancel: () => { over = true; cancel(); },
    });
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort);

    const events = new Channel<Event>();
    events.onmessage = (event) => {
      // 停止的那一刻请求可能还没登记好，有动静时再取消一次。
      if (over) return event.type === "end" ? undefined : cancel();
      if (event.type === "status") resolve(new Response([204, 205, 304].includes(event.value) ? null : content, { status: event.value }));
      else if (event.type === "text") stream.enqueue(encoder.encode(event.value));
      else finish(event.value === null ? undefined : new Error(event.value));
    };
    invoke("http_fetch", {
      id, events, request: { method, url, headers: Object.entries(headers), body: body ?? null, file: file ?? null },
    }).catch((e) => finish(new Error(String(e))));
  });
}
