// 笔记代码的隔离运行。JavaScript 的输出直接和本机 Node 对照；Python 用应用里打包的同一个解释器。
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { promisify } from 'node:util';
import vm from 'node:vm';

const sandbox = (name) => readFileSync(new URL(`../src/lib/codeRun/sandbox/${name}`, import.meta.url), 'utf8');
const SOURCE = `${sandbox('output.js')}\n${sandbox('javascript.js')}`;

/** 在一个独立的环境里跑线程程序，收集它发出的消息。 */
function runJs(code, { env = {}, maxOutput = 200_000 } = {}) {
  return new Promise((resolve) => {
    const result = { stdout: '', stderr: '' };
    const listeners = {};
    const box = vm.createContext({
      performance, setTimeout, clearTimeout, queueMicrotask, structuredClone, URL, TextEncoder,
      addEventListener: (type, fn) => { listeners[type] = fn; },
      postMessage: (message) => {
        if (message.type === 'output') for (const { stream, text } of message.parts) result[stream] += text;
        if (message.type === 'exit') resolve({ ...result, code: message.code, truncated: message.truncated });
      },
    });
    box.self = box;
    vm.runInContext(SOURCE, box);
    box.onmessage({ data: { code, env, maxOutput } });
  });
}

const exec = promisify(execFile);
const runNode = async (code) => {
  try { return { ...(await exec(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, NO_COLOR: '1' } })), code: 0 }; }
  catch (e) { return { stdout: e.stdout, stderr: e.stderr, code: e.code }; }
};

const SAME = {
  '基本类型': `console.log('a', 1, -0, 1n, true, null, undefined, Symbol('s'), NaN, [ -0, 'x', 2n ])`,
  '格式符': `console.log('%s 有 %d 个，%i %f %j %O %% %c完', '篮子', 3.5, 3.9, '1.5', {a:1}, {b:{c:{}}}, 'color:red', '多的', {z:1})`,
  '对象嵌套': `console.log({a:1,'b-c':'x',d:{e:{f:{g:1}}},h:[1,[2,[3,[4]]]],fn(){},k:class A{},l:class B extends Map{},m:()=>1})`,
  '长对象换行': `console.log({name:'一个比较长的名字放在这里',description:'another fairly long description',items:[{id:1,title:'first'},{id:2,title:'second'}],ok:true})`,
  '数字数组': `console.log(Array.from({length:120},(_, i)=>i*i)); console.log(Array.from({length:30},(_, i)=>i))`,
  '字符串数组': `console.log(Array.from({length:27},(_, i)=>'item'+i)); console.log(['需求','设计','开发','测试','灰度','发布','监控','复盘'])`,
  '稀疏和附加属性': `const a=[1,,,4];a.name='x';console.log(a, new Array(5), [undefined,null])`,
  '集合': `console.log(new Map([['a',1],[{k:1},[2]]]), new Set([1,'2']), new Map(), new Set(), new Uint8Array([1,2,3]))`,
  '类和空原型': `class P{constructor(){this.x=1}};console.log(new P(), Object.create(null), Object.assign(Object.create(null),{a:1}), {})`,
  '循环引用': `const a={n:1};a.self=a;a.list=[a];console.log(a)`,
  '日期正则': `console.log(new Date(0), [new Date(0)], /a+/gi, {r:/x/})`,
  '访问器和符号键': `console.log({get a(){return 1},set b(v){},get c(){return 1},set c(v){},[Symbol('k')]:1})`,
  '字符串引号': `console.log(['a','it\\'s','"q"','\\'"','a\\nb','\\\\','\\t'])`,
  '表格': `console.table([{a:1,b:'x'},{a:2,c:true}]); console.table([[1,2],[3,4]]); console.table([1,'二']); console.table([{a:1,b:2}],['b'])`,
  '分组和计数': `console.group('g');console.log('a\\nb');console.group();console.info({x:1});console.groupEnd();console.groupEnd();console.count();console.count();console.count('k');console.countReset();console.count()`,
  '写标准输出': `process.stdout.write('a');process.stdout.write('b\\n');console.error('e');console.assert(1===2,'不对')`,
  '定时器和顶层等待': `setTimeout(()=>console.log('late'),20);const t=setInterval(()=>{console.log('tick');clearInterval(t)},1);await new Promise(r=>setTimeout(r,5));console.log('first')`,
  '微任务顺序': `setTimeout(()=>console.log(3));Promise.resolve().then(()=>console.log(2));console.log(1)`,
  'unref': `setTimeout(()=>console.log('不该出现'),50).unref();console.log('x')`,
  '退出码': `console.log('a');setTimeout(()=>console.log('不该出现'),5);process.exit(3)`,
  'exitCode': `process.exitCode=4;console.log('a')`,
  '错误放在对象里': `try{null.x}catch(e){console.log(e.message)};console.log(typeof structuredClone, [1,2,3].at(-1))`,
};

for (const [name, code] of Object.entries(SAME))
  test(`JavaScript 输出和 Node 一致：${name}`, async () => {
    const [mine, node] = await Promise.all([runJs(code), runNode(code)]);
    assert.equal(mine.stdout, node.stdout);
    assert.equal(mine.stderr, node.stderr);
    assert.equal(mine.code, node.code);
  });

test('JavaScript 的参数、报错行号和提示', async () => {
  const env = await runJs(`console.log(process.env.rate, JSON.parse(process.env.IDEA_NOTE_INPUT).rate)`, { env: { rate: '3.85', IDEA_NOTE_INPUT: '{"rate":3.85}' } });
  assert.equal(env.stdout, '3.85 3.85\n');
  const thrown = await runJs(`const a = 1;\n\nthrow new TypeError('坏了')`);
  assert.equal(thrown.code, 1);
  assert.match(thrown.stderr, /^TypeError: 坏了\n {4}在第 3 行/);
  for (const code of [`import fs from 'node:fs'`, `const fs = require('fs')`, `Buffer.from('a')`]) {
    const r = await runJs(code);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /请在电脑上运行/, code);
  }
});

test('死循环之前的输出不会丢', async () => {
  const sent = [];
  const box = vm.createContext({ performance: { now: () => 0 }, setTimeout: () => 1, clearTimeout() {}, postMessage: (m) => sent.push(m) });
  box.self = box;
  vm.runInContext(`${sandbox('output.js')}\nhost.start(100); host.write('stdout', 'a'); host.write('stderr', 'b'); host.write('stdout', 'c')`, box);
  // 定时器没有触发过，三次输出都已经发出。
  assert.equal(sent.flatMap((m) => m.parts ?? []).map((p) => p.text).join(''), 'abc');
});

test('JavaScript 输出有上限', async () => {
  const r = await runJs(`for (let i = 0; i < 1000; i++) console.log('0123456789')`, { maxOutput: 100 });
  assert.equal(r.stdout.length, 100);
  assert.equal(r.truncated, true);
});

/* ---------------------------------- Python --------------------------------- */

const { loadPyodide } = await import('pyodide');
const PRELUDE = sandbox('python.py');
let snapshot;

/** 和 python.js 一样启动：第一次做快照，之后从快照恢复。 */
async function runPy(code, env = {}) {
  const py = await loadPyodide(snapshot ? { _loadSnapshot: snapshot } : { _makeSnapshot: true });
  snapshot ??= py.makeMemorySnapshot();
  const result = { stdout: '', stderr: '' };
  const output = (stream) => ({ isatty: false, write: (bytes) => { result[stream] += Buffer.from(bytes).toString(); return bytes.length; } });
  py.setStdin({ stdin: () => null });
  py.setStdout(output('stdout'));
  py.setStderr(output('stderr'));
  result.code = py.runPython(PRELUDE)(code, JSON.stringify(env));
  return result;
}

test('Python：参数、输出和退出码', async () => {
  const code = `import json, os, sys\nprint(os.environ["rate"], json.loads(os.environ["IDEA_NOTE_INPUT"]))\nprint("错", file=sys.stderr)\nprint(__name__, sys.argv)`;
  for (const rate of ['3.85', '4.1']) {
    const r = await runPy(code, { rate, IDEA_NOTE_INPUT: JSON.stringify({ 名字: '甲' }) });
    assert.deepEqual(r, { stdout: `${rate} {'名字': '甲'}\n__main__ ['snippet.py']\n`, stderr: '错\n', code: 0 });
  }
  assert.equal((await runPy('import sys\nsys.exit(3)')).code, 3);
  assert.deepEqual(await runPy('raise SystemExit("不行")'), { stdout: '', stderr: '不行\n', code: 1 });
  assert.equal((await runPy('import atexit\natexit.register(print, "最后")\nprint("a", end="")')).stdout, 'a最后\n');
});

test('Python：每次运行互不影响，随机数不重复', async () => {
  const code = 'import random, uuid, secrets\nprint(random.random(), uuid.uuid4(), secrets.token_hex(4))\nprint("left" in globals())\nleft = 1';
  const [a, b] = [await runPy(code), await runPy(code)];
  const words = (r) => r.stdout.split(/\s/).slice(0, 3);
  words(a).forEach((w, i) => assert.notEqual(w, words(b)[i]));
  assert.match(b.stdout, /\nFalse\n$/);
});

test('Python：报错只显示笔记里的代码', async () => {
  const r = await runPy('def f():\n    return 1 / 0\n\nf()');
  assert.equal(r.code, 1);
  assert.match(r.stderr, /^Traceback \(most recent call last\):\n {2}File "snippet\.py", line 4, in <module>\n {4}f\(\)/);
  assert.match(r.stderr, /line 2, in f\n {4}return 1 \/ 0/);
  assert.match(r.stderr, /ZeroDivisionError: division by zero\n$/);
  assert.match((await runPy('print("a"')).stderr, /line 1\n {4}print\("a"\n.*\nSyntaxError/);
});

test('Python：asyncio.run 会等到结束', async () => {
  const r = await runPy('import asyncio\nasync def one(n):\n    await asyncio.sleep(0.01 * n)\n    print(n)\n    return n\nasync def main():\n    return await asyncio.gather(one(2), one(1))\nprint(asyncio.run(main()))');
  assert.deepEqual(r, { stdout: '1\n2\n[2, 1]\n', stderr: '', code: 0 });
});

test('Python：手机上做不到的事说清楚原因', async () => {
  const cases = {
    'import pandas': '手机上没有 pandas 这个包',
    'import no_such_module': '手机上没有 no_such_module 这个包',
    'import tkinter': '手机上没有 tkinter 这个包',
    'import subprocess\nsubprocess.run(["ls"])': '手机上不能启动其他程序',
    'import os\nos.system("ls")': '手机上不能启动其他程序',
    'import threading\nthreading.Thread(target=print).start()': '手机上不能用多线程',
    'import urllib.request\nurllib.request.urlopen("https://example.com")': '不能联网',
    'open("a.txt", "w")': '不能写文件',
    'from pathlib import Path\nPath("a.txt").write_text("x")': '不能写文件',
    'import os\nos.mkdir("a")': '不能写文件',
    'open("data.csv")': '读不到笔记本里的文件',
    'import zoneinfo\nzoneinfo.ZoneInfo("Asia/Shanghai")': '没有时区数据',
  };
  for (const [code, message] of Object.entries(cases)) {
    const r = await runPy(code);
    assert.equal(r.code, 1, code);
    assert.ok(r.stderr.includes(message), `${code}\n${r.stderr}`);
    assert.doesNotMatch(r.stderr, /yodide/, code);
  }
});

test('Python：标准库和临时文件能用', async () => {
  const r = await runPy(`import tempfile, sqlite3, hashlib, csv, io, statistics, decimal, datetime, re, collections, itertools, dataclasses
with tempfile.TemporaryDirectory() as d:
    with open(d + "/a.txt", "w") as f: f.write("ok")
    print(open(d + "/a.txt").read())
print(sqlite3.connect(":memory:").execute("select 1+1").fetchone(), hashlib.md5(b"a").hexdigest(), statistics.mean([1, 2]))
print(input() if False else "x")`);
  assert.deepEqual(r, { stdout: "ok\n(2,) 0cc175b9c0f1b6a831c399e269772661 1.5\nx\n", stderr: '', code: 0 });
  assert.match((await runPy('input()')).stderr, /EOFError/);
});
