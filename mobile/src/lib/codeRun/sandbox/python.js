// 在独立线程里运行笔记中的 Python。解释器是 Pyodide（编译成 WebAssembly 的 CPython），
// 文件由应用读好传进来，这里不联网。每次运行都是全新的解释器，和电脑版每次启动 python 一样。
//
// 完整启动要一秒多，所以第一次启动后把内存存成快照，之后从快照恢复，只要零点几秒。
(() => {
  "use strict";
  const { send, write, finish } = host;
  const MEMORY_LIMIT = 512 * 1024 * 1024;

  const load = (text) => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
    return import(url).finally(() => URL.revokeObjectURL(url));
  };

  self.onmessage = async ({ data }) => {
    const { files, code, env, maxOutput } = data;
    try {
      const wasm = files.module || (await WebAssembly.compile(files.wasm));
      if (!files.module) send({ type: "module", module: wasm });

      // Pyodide 会自己去取这两个文件，换成从内存里给。
      WebAssembly.instantiateStreaming = async (_, imports) => ({ module: wasm, instance: await WebAssembly.instantiate(wasm, imports) });
      self.fetch = async (url) => new Response(String(url).endsWith(".zip") ? files.stdlib : new Uint8Array(), { headers: { "content-type": "application/wasm" } });

      // 占用太多内存时，系统会关掉整个应用。到上限就让 Python 报 MemoryError。
      const grow = WebAssembly.Memory.prototype.grow;
      WebAssembly.Memory.prototype.grow = function (pages) {
        if (this.buffer.byteLength + pages * 65536 > MEMORY_LIMIT) throw new RangeError("out of memory");
        return grow.call(this, pages);
      };

      // Pyodide 靠它判断是不是普通线程，是就拒绝启动。它其实只需要 import()，普通线程里也有。
      self.importScripts = undefined;
      const [{ loadPyodide }, { default: createPyodideModule }] = await Promise.all([load(files.loader), load(files.runtime)]);
      const py = await loadPyodide({
        indexURL: "https://python.invalid/",
        createPyodideModule,
        lockFileContents: JSON.stringify({ info: files.info, packages: {} }),
        ...(files.snapshot ? { _loadSnapshot: files.snapshot } : { _makeSnapshot: true }),
      });
      if (!files.snapshot) {
        const snapshot = py.makeMemorySnapshot();
        send({ type: "snapshot", snapshot }, [snapshot.buffer]);
      }

      const output = (stream) => {
        const decoder = new TextDecoder();
        return { isatty: false, write: (bytes) => (write(stream, decoder.decode(bytes, { stream: true })), bytes.length) };
      };
      py.setStdin({ stdin: () => null });
      py.setStdout(output("stdout"));
      py.setStderr(output("stderr"));
      const run = py.runPython(files.prelude);
      host.start(maxOutput);
      finish(run(code, JSON.stringify(env)));
    } catch (error) {
      // 走到这里是解释器自己出了问题；笔记代码的错误在 python.py 里已经处理了。
      send({ type: "failed", message: String((error && error.message) || error) });
    }
  };
})();
