// Python 解释器和标准库。单独成一个模块，第一次运行 Python 才加载。

import runtime from "pyodide/pyodide.asm.mjs?raw";
import loader from "pyodide/pyodide.mjs?raw";
import lock from "pyodide/pyodide-lock.json";
import stdlibUrl from "pyodide/python_stdlib.zip?url";
import wasmUrl from "pyodide/pyodide.asm.wasm?url";
import prelude from "./python.py?raw";

async function read(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("读不到 Python 的文件");
  return response.arrayBuffer();
}

export async function pythonFiles() {
  const [wasm, stdlib] = await Promise.all([read(wasmUrl), read(stdlibUrl)]);
  return { wasm, stdlib, loader, runtime, prelude, info: lock.info };
}
