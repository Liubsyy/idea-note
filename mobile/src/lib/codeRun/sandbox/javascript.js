// 在独立线程里运行笔记中的 JavaScript。这个文件按原文放进隔离页面（见 page.ts），
// 不经过打包转换，所以只能用 Safari 15 支持的写法。
//
// 电脑版用本机的 Node 运行同一段代码，这里照着它的习惯来：process.env 取参数，console 的格式
// 和 Node 相同，顶层可以 await，定时器和未完成的加密运算都结束才算运行完，没处理的错误退出码是 1。
(() => {
  "use strict";
  const { now, later, cancel, write, finish, exited } = host;
  const AsyncFunction = (async () => {}).constructor;
  const EXIT = Symbol("exit");

  /* --------------------------------- 打印格式 -------------------------------- */

  const LINE = 80;
  const width = (text) => text.length + (text.match(/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/g) || []).length;

  function quote(text) {
    const q = !text.includes("'") ? "'" : !text.includes('"') ? '"' : !text.includes("`") && !text.includes("${") ? "`" : "'";
    const escapes = { "\n": "\\n", "\t": "\\t", "\r": "\\r", "\b": "\\b", "\f": "\\f", "\v": "\\v", "\\": "\\\\", "'": q === "'" ? "\\'" : "'" };
    return q + text.replace(/[\x00-\x1f\x7f-\x9f\\']/g, (c) => escapes[c] || `\\x${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`) + q;
  }

  function primitive(value, ctx) {
    if (typeof value === "string") {
      if (value.length > 16 && value.length > LINE - ctx.indent - 4)
        return value.match(/[^\n]*\n|[^\n]+$/g).map(quote).join(` +\n${" ".repeat(ctx.indent + 2)}`);
      return quote(value);
    }
    if (typeof value === "bigint") return `${value}n`;
    return Object.is(value, -0) ? "-0" : String(value);
  }

  function className(value) {
    for (let o = value; o; o = Object.getPrototypeOf(o)) {
      const own = Object.getOwnPropertyDescriptor(o, "constructor");
      if (own && typeof own.value === "function" && own.value.name) return own.value.name;
    }
    return null;
  }

  function functionBase(fn) {
    const source = Function.prototype.toString.call(fn);
    const parent = Object.getPrototypeOf(fn);
    if (/^class\b/.test(source))
      return `[class ${fn.name || "(anonymous)"}${parent && parent.name ? ` extends ${parent.name}` : ""}]`;
    const kind = className(fn) || "Function";
    return `[${kind}${fn.name ? `: ${fn.name}` : " (anonymous)"}]`;
  }

  /** 元素多的数组排成几列。规则和 Node 的 util.inspect 相同。 */
  function columns(output, ctx, value, more) {
    const count = more ? output.length - 1 : output.length;
    const sizes = output.slice(0, count).map(width);
    const total = sizes.reduce((sum, n) => sum + n + 2, 0);
    const longest = Math.max(...sizes);
    const cell = longest + 2;
    if (cell * 3 + ctx.indent >= LINE || !(total / cell > 5 || longest <= 6)) return output;
    const biased = Math.max(cell - 3 - Math.sqrt(cell - total / output.length), 1);
    const n = Math.min(Math.round(Math.sqrt(2.5 * biased * count) / biased), Math.floor((LINE - ctx.indent) / cell), 12, 15);
    if (n <= 1) return output;
    const widths = [];
    for (let i = 0; i < n; i++) {
      let most = 0;
      for (let j = i; j < count; j += n) most = Math.max(most, sizes[j]);
      widths.push(most + 2);
    }
    const right = output.every((_, i) => typeof value[i] === "number" || typeof value[i] === "bigint");
    const rows = [];
    for (let i = 0; i < count; i += n) {
      const end = Math.min(i + n, count);
      let row = "";
      for (let j = i; j < end; j++) {
        const last = j === end - 1;
        const text = last ? output[j] : `${output[j]}, `;
        const size = widths[j - i] + output[j].length - sizes[j] - (last ? 2 : 0);
        row += right ? text.padStart(size) : last ? text : text.padEnd(size);
      }
      rows.push(row);
    }
    if (more) rows.push(output[count]);
    return rows;
  }

  function format(value, ctx, level) {
    if (value === null || (typeof value !== "object" && typeof value !== "function")) return primitive(value, ctx);
    if (ctx.seen.includes(value)) {
      if (!ctx.circular.has(value)) ctx.circular.set(value, ctx.circular.size + 1);
      return `[Circular *${ctx.circular.get(value)}]`;
    }
    const name = className(value);
    const list = Array.isArray(value);
    const typed = ArrayBuffer.isView(value) && !(value instanceof DataView);
    const size = list || typed ? value.length : value instanceof Map || value instanceof Set ? value.size : null;
    let base = "";
    let prefix = name === null ? "[Object: null prototype] " : name === "Object" || name === "Array" ? "" : `${name}${size === null ? "" : `(${size})`} `;
    if (typeof value === "function") [base, prefix] = [functionBase(value), ""];
    else if (value instanceof RegExp) [base, prefix] = [String(value), ""];
    else if (value instanceof Date) [base, prefix] = [Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString(), ""];
    else if (value instanceof Error) [base, prefix] = [`[${describe(value)}]`, ""];

    const index = (key) => typeof key === "string" && /^(0|[1-9]\d*)$/.test(key);
    const keys = Reflect.ownKeys(value).filter((key) =>
      Object.prototype.propertyIsEnumerable.call(value, key) && !((list || typed) && index(key)) && !(value instanceof Error && ["line", "column", "sourceURL"].includes(key)));
    const items = size === null ? 0 : size;
    if (base && !keys.length) return base;
    if (!items && !keys.length) return `${prefix}${list || typed ? "[]" : "{}"}`;
    if (level > ctx.depth) return `[${list ? "Array" : name === null ? "Object: null prototype" : name}]`;

    ctx.seen.push(value);
    ctx.deepest = level;
    const child = (v) => {
      ctx.indent += 2;
      const text = format(v, ctx, level + 1);
      ctx.indent -= 2;
      return text;
    };
    const output = [];
    let more = false;
    if (list || typed) {
      let i = 0;
      for (; i < value.length && output.length < 100; i++) {
        if (i in value) { output.push(child(value[i])); continue; }
        let holes = 1;
        while (i + 1 < value.length && !(i + 1 in value)) { holes++; i++; }
        output.push(`<${holes} empty item${holes > 1 ? "s" : ""}>`);
      }
      if (i < value.length) {
        more = true;
        output.push(`... ${value.length - i} more item${value.length - i > 1 ? "s" : ""}`);
      }
    } else if (value instanceof Map) for (const [k, v] of value) output.push(`${child(k)} => ${child(v)}`);
    else if (value instanceof Set) for (const v of value) output.push(child(v));
    for (const key of keys) {
      const own = Object.getOwnPropertyDescriptor(value, key);
      const label = typeof key === "symbol" ? `[${String(key)}]` : /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(key) ? key : quote(key);
      output.push(`${label}: ${own.get ? (own.set ? "[Getter/Setter]" : "[Getter]") : own.set ? "[Setter]" : child(own.value)}`);
    }
    ctx.seen.pop();

    const reference = ctx.circular.has(value) ? `<ref *${ctx.circular.get(value)}> ` : "";
    const [open, close] = list || typed ? [`${reference}${prefix}[`, "]"] : [`${base ? "" : reference}${prefix}{`, "}"];
    if (base) base = `${reference}${base}`;
    const rows = (list || typed) && output.length > 6 ? columns(output, ctx, value, more) : output;
    const head = `${base ? `${base} ` : ""}${open}`;
    if (ctx.deepest - level < 3 && rows === output) {
      const start = output.length + ctx.indent + open.length + base.length + 10;
      const length = output.reduce((sum, text) => sum + text.length, output.length + start);
      const joined = output.join(", ");
      if (length <= LINE && !joined.includes("\n") && !base.includes("\n")) return `${head} ${joined} ${close}`;
    }
    const line = `\n${" ".repeat(ctx.indent)}`;
    return `${head}${line}  ${rows.join(`,${line}  `)}${line}${close}`;
  }

  const inspect = (value, depth = 2) => format(value, { depth, indent: 0, deepest: 0, seen: [], circular: new Map() }, 0);

  function text(args) {
    let rest = args;
    let out = "";
    if (typeof args[0] === "string") {
      let next = 1;
      out = args.length === 1 ? args[0] : args[0].replace(/%[sdifjoOc%]/g, (mark) => {
        if (mark === "%%") return "%";
        if (next >= args.length) return mark;
        const value = args[next++];
        const number = (parse) => (typeof value === "bigint" ? `${value}n` : typeof value === "symbol" || (typeof value === "object" && mark !== "%d") ? "NaN" : primitive(parse(value), { indent: 0 }));
        switch (mark) {
          case "%s": return typeof value === "string" ? value : typeof value === "object" && value !== null ? inspect(value, 0) : typeof value === "function" ? String(value) : primitive(value, { indent: 0 });
          case "%d": return typeof value === "object" ? "NaN" : number(Number);
          case "%i": return number(parseInt);
          case "%f": return number(parseFloat);
          case "%j": try { return JSON.stringify(value); } catch { return "[Circular]"; }
          case "%c": return "";
          default: return inspect(value, mark === "%o" ? 4 : 2);
        }
      });
      rest = args.slice(next);
      if (!rest.length) return out;
      out += " ";
    }
    return out + rest.map((v) => (typeof v === "string" ? v : inspect(v))).join(" ");
  }

  function table(data, columns) {
    if (data === null || typeof data !== "object") return text([data]);
    const cell = (v) => inspect(v, v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 2 ? -1 : 0);
    const entries = data instanceof Map ? [...data.entries()].map(([k, v], i) => [i, { Key: k, Values: v }]) : data instanceof Set ? [...data].map((v, i) => [i, v]) : Object.keys(data).map((k) => [k, data[k]]);
    const keys = [];
    let plain = false;
    for (const [, row] of entries) {
      if (row === null || typeof row !== "object") plain = true;
      else for (const key of Object.keys(row)) if (!keys.includes(key)) keys.push(key);
    }
    if (Array.isArray(columns)) keys.splice(0, keys.length, ...columns.map(String));
    const head = [data instanceof Set ? "(iteration index)" : data instanceof Map ? "(iteration index)" : "(index)", ...keys, ...(plain ? ["Values"] : [])];
    const rows = entries.map(([index, row]) => {
      const object = row !== null && typeof row === "object";
      return [String(index), ...keys.map((k) => (object && Object.prototype.hasOwnProperty.call(row, k) ? cell(row[k]) : "")), ...(plain ? [object ? "" : cell(row)] : [])];
    });
    const widths = head.map((h, i) => Math.max(...[h, ...rows.map((r) => r[i])].map(width)) + 2);
    const draw = (r) => `│${r.map((c, i) => ` ${c}${" ".repeat(widths[i] - width(c) - 1)}`).join("│")}│`;
    const rule = (a, b, c) => a + widths.map((w) => "─".repeat(w)).join(b) + c;
    return [rule("┌", "┬", "┐"), draw(head), rule("├", "┼", "┤"), ...rows.map(draw), rule("└", "┴", "┘")].join("\n");
  }

  let indent = "";
  const print = (stream, line) => write(stream, `${indent ? line.replace(/^/gm, indent) : line}\n`);
  const out = (...args) => print("stdout", text(args));
  const err = (...args) => print("stderr", text(args));
  const counts = new Map();
  const clocks = new Map();
  const elapsed = (label) => {
    const ms = now() - clocks.get(label);
    return `${label}: ${ms >= 1000 ? `${(ms / 1000).toFixed(3)}s` : `${Number(ms.toFixed(3))}ms`}`;
  };
  const group = (...args) => { if (args.length) out(...args); indent += "  "; };
  const consoleApi = {
    log: out, info: out, debug: out, error: err, warn: err,
    trace: (...args) => err(`Trace${args.length ? `: ${text(args)}` : ""}`),
    dir: (value, options) => print("stdout", inspect(value, options && options.depth !== undefined ? options.depth ?? Infinity : 2)),
    table: (data, columns) => print("stdout", table(data, columns)),
    assert: (ok, ...args) => { if (!ok) err(`Assertion failed${args.length ? `: ${text(args)}` : ""}`); },
    group, groupCollapsed: group,
    groupEnd: () => { indent = indent.slice(2); },
    count: (label = "default") => { counts.set(label, (counts.get(label) || 0) + 1); out(`${label}: ${counts.get(label)}`); },
    countReset: (label = "default") => { counts.delete(label); },
    time: (label = "default") => { clocks.set(label, now()); },
    timeLog: (label = "default", ...args) => { if (clocks.has(label)) out(elapsed(label), ...args); },
    timeEnd: (label = "default") => { if (clocks.has(label)) out(elapsed(label)); clocks.delete(label); },
    clear: () => {},
  };

  /* ---------------------------------- 错误 --------------------------------- */

  const describe = (error) => `${error.name || "Error"}${error.message ? `: ${error.message}` : ""}`;
  let source = "";
  let offset = null;

  /** 出错的那一行。Chrome 写在 stack 里；Safari 的 stack 不写，另有 line。认不出时不显示。 */
  function lineOf(error) {
    const found = /note-snippet\.js:(\d+)/.exec(String(error.stack));
    if (found) return Number(found[1]);
    return typeof error.line === "number" && (!error.sourceURL || error instanceof SyntaxError) ? error.line : null;
  }

  const wrap = (code) => new AsyncFunction(`"use strict";\n${code}\n//# sourceURL=note-snippet.js`);

  const NODE_ONLY = /\b(require|module|exports|Buffer|__dirname|__filename)\b/;
  function hint(error) {
    if (error instanceof SyntaxError && /^\s*(import|export)\b(?!\s*\()/m.test(source)) return "手机上不能引入模块，这段代码请在电脑上运行。";
    if (error instanceof ReferenceError && NODE_ONLY.test(error.message)) return "这是 Node 专有的功能，这段代码请在电脑上运行。";
    if (/\bimport\s*\(/.test(source) && /import|module/i.test(String(error.message))) return "手机上不能引入模块，这段代码请在电脑上运行。";
    return "";
  }

  function crash(error) {
    if (error === EXIT || exited()) return;
    indent = "";
    if (error instanceof Error) {
      const line = offset === null ? null : lineOf(error);
      const note = hint(error);
      err(`${describe(error)}${line !== null && line > offset ? `\n    在第 ${line - offset} 行` : ""}${note ? `\n${note}` : ""}`);
    } else err(`Uncaught ${inspect(error)}`);
    finish(1);
  }

  /* --------------------------------- 什么时候算完 ------------------------------- */

  let active = 1;
  const release = () => {
    active--;
    settle();
  };
  /** 隔两轮再确认：没处理的 Promise 错误会晚一点才通知。 */
  function settle() {
    if (active) return;
    later(() => later(() => { if (!active) finish(Number(processApi.exitCode) || 0); }, 0), 0);
  }

  const timers = new Map();
  let timerId = 0;
  class Timeout {
    constructor(callback, delay, args, repeat) {
      if (typeof callback !== "function") throw new TypeError("定时器的第一个参数必须是函数");
      Object.defineProperties(this, { id: { value: ++timerId }, held: { value: true, writable: true }, native: { value: 0, writable: true } });
      active++;
      timers.set(this.id, this);
      const tick = () => {
        this.native = 0;
        if (repeat) this.native = later(tick, delay);
        try { callback(...args); } catch (error) { crash(error); }
        if (!repeat) this.close();
      };
      this.native = later(tick, delay);
    }
    close() {
      if (!timers.delete(this.id)) return this;
      cancel(this.native);
      if (this.held) release();
      return this;
    }
    unref() { if (this.held && timers.has(this.id)) { this.held = false; release(); } return this; }
    ref() { if (!this.held && timers.has(this.id)) { this.held = true; active++; } return this; }
    hasRef() { return this.held; }
    [Symbol.toPrimitive]() { return this.id; }
  }
  const clear = (timer) => {
    const found = timer instanceof Timeout ? timer : timers.get(Number(timer));
    if (found) found.close();
  };

  /* ----------------------------------- 环境 ---------------------------------- */

  const processApi = {
    env: {}, argv: ["node", "snippet.mjs"], exitCode: undefined, platform: "browser", version: "", versions: {},
    cwd: () => "/",
    exit: (code = processApi.exitCode) => { finish(Number(code) || 0); throw EXIT; },
    nextTick: (callback, ...args) => queueMicrotask(() => callback(...args)),
    uptime: () => now() / 1000,
    hrtime: Object.assign((since) => {
      const ns = Math.round(now() * 1e6) - (since ? since[0] * 1e9 + since[1] : 0);
      return [Math.floor(ns / 1e9), ns % 1e9];
    }, { bigint: () => BigInt(Math.round(now() * 1e6)) }),
    on: () => processApi,
    stdout: { isTTY: false, columns: LINE, write: (value) => (write("stdout", value), true) },
    stderr: { isTTY: false, columns: LINE, write: (value) => (write("stderr", value), true) },
  };

  /** 换掉全局的东西。真正的隔离靠外面的页面，这里去掉用不了的，并把原因说清楚。 */
  function replace(name, value) {
    for (let o = self; o && o !== Object.prototype; o = Object.getPrototypeOf(o))
      if (o !== self && Object.prototype.hasOwnProperty.call(o, name)) try { delete o[name]; } catch { /* 删不掉就只盖住 */ }
    Object.defineProperty(self, name, { value, writable: true, configurable: true });
  }

  function prepare(env) {
    processApi.env = Object.assign({}, env);
    replace("console", consoleApi);
    replace("process", processApi);
    replace("global", self);
    replace("setTimeout", (callback, delay, ...args) => new Timeout(callback, delay, args, false));
    replace("setInterval", (callback, delay, ...args) => new Timeout(callback, delay, args, true));
    replace("setImmediate", (callback, ...args) => new Timeout(callback, 0, args, false));
    for (const name of ["clearTimeout", "clearInterval", "clearImmediate"]) replace(name, clear);
    replace("fetch", async () => { throw new Error("手机上运行的代码不能联网，请在电脑上运行。"); });
    for (const name of ["postMessage", "onmessage", "importScripts", "close", "XMLHttpRequest", "WebSocket", "EventSource", "Worker", "SharedWorker", "BroadcastChannel", "indexedDB", "caches", "navigator", "location"])
      replace(name, undefined);
    // Chrome 不把隔离页面当作安全来源，少了 crypto 的这两样。
    if (self.crypto && !crypto.randomUUID)
      crypto.randomUUID = () => "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));
    if (self.crypto && !crypto.subtle)
      Object.defineProperty(crypto, "subtle", { configurable: true, get() { throw new Error("这台手机上不能用 crypto.subtle，请在电脑上运行。"); } });
    // 摘要、加密是异步的，不等它们就会提前结束。
    const subtle = self.SubtleCrypto && SubtleCrypto.prototype;
    for (const name of subtle ? Object.getOwnPropertyNames(subtle) : []) {
      const own = Object.getOwnPropertyDescriptor(subtle, name);
      if (name === "constructor" || typeof own.value !== "function") continue;
      Object.defineProperty(subtle, name, { ...own, value(...args) {
        active++;
        const result = own.value.apply(this, args);
        result.then(release, release);
        return result;
      } });
    }
  }

  self.addEventListener("error", (event) => { event.preventDefault(); crash(event.error ?? new Error(event.message)); });
  self.addEventListener("unhandledrejection", (event) => { event.preventDefault(); crash(event.reason); });
  self.onmessage = async ({ data }) => {
    source = data.code;
    prepare(data.env);
    try {
      // 先量一下包装函数占了几行，出错时才能报出代码块里的行号。
      await wrap("throw new Error()")().catch((error) => { const line = lineOf(error); offset = line === null ? null : line - 1; });
      host.start(data.maxOutput);
      await wrap(source).call(undefined);
    } catch (error) {
      crash(error);
    }
    release();
  };
})();
