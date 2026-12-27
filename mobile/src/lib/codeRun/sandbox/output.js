// 笔记代码的输出和结束。JavaScript 和 Python 的线程共用，拼在各自的程序前面（见 page.ts）。
const host = (() => {
  "use strict";
  const send = self.postMessage.bind(self);
  const now = () => performance.now();
  const later = self.setTimeout.bind(self);
  const cancel = self.clearTimeout.bind(self);

  let left = 0;
  let truncated = false;
  let exited = false;
  let pending = [];
  let pendingSize = 0;
  let sent = 0;
  let flushedAt = 0;
  let flushTimer = 0;
  let startedAt = 0;

  function flush() {
    if (flushTimer) cancel(flushTimer);
    flushTimer = 0;
    if (pending.length) send({ type: "output", parts: pending });
    sent++;
    pending = [];
    pendingSize = 0;
    flushedAt = now();
  }

  /**
   * 有输出就立即发出：代码接着可能是死循环，定时器再也不会触发，攒着的就丢了。
   * 只有不停刷屏的程序才攒一小会儿再发，免得界面忙不过来。
   */
  function write(stream, value) {
    if (exited) return;
    let text = String(value);
    if (text.length > left) {
      text = text.slice(0, left);
      truncated = true;
    }
    left -= text.length;
    if (!text) return;
    const last = pending[pending.length - 1];
    if (last && last.stream === stream) last.text += text;
    else pending.push({ stream, text });
    pendingSize += text.length;
    if (sent < 1000 || left <= 0 || pendingSize > 8192 || now() - flushedAt > 50) flush();
    else if (!flushTimer) flushTimer = later(flush, 50);
  }

  return {
    send, now, later, cancel, write,
    exited: () => exited,
    /** 环境准备好、马上要执行笔记里的代码。超时从这里开始算。 */
    start(maxOutput) {
      left = maxOutput;
      startedAt = flushedAt = now();
      send({ type: "started" });
    },
    finish(code) {
      if (exited) return;
      flush();
      exited = true;
      send({ type: "exit", code, truncated, ms: Math.round(now() - startedAt) });
    },
  };
})();
