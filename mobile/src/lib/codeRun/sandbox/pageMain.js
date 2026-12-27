// 隔离页面里的程序，说明见 page.ts。sources 是两种语言的线程程序，由 page.ts 传入。
(sources) => {
  const workers = new Map();
  const files = {};
  const reply = (message) => parent.postMessage(message, "*");

  const stop = (id) => {
    workers.get(id)?.terminate();
    workers.delete(id);
  };

  addEventListener("message", (event) => {
    if (event.source !== parent) return;
    const { type, id, ...data } = event.data;
    if (type === "files") return void Object.assign(files, data.files);
    if (type === "stop") return stop(id);
    const url = URL.createObjectURL(new Blob([sources[data.lang]], { type: "text/javascript" }));
    // 不能用 type: "module"：Chrome 在来源为空的页面里启动不了这种线程。
    const worker = new Worker(url);
    workers.set(id, worker);
    worker.onmessage = ({ data: message }) => {
      URL.revokeObjectURL(url);
      if (!workers.has(id) || !message) return;
      // 编译结果和快照留在这里给下次用，不必传回应用。
      if (message.type === "module") {
        files.module = message.module;
        delete files.wasm;
      } else if (message.type === "snapshot") files.snapshot = message.snapshot;
      else {
        reply({ ...message, id });
        if (message.type === "exit" || message.type === "failed") stop(id);
      }
    };
    worker.onerror = (error) => {
      reply({ type: "failed", id, message: error.message || "线程没能启动" });
      stop(id);
    };
    worker.postMessage(data.lang === "python" ? { ...data, files } : data);
  });
  reply({ type: "ready" });
}
