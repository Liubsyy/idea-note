import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/clipboardWindow.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

function setup() {
  const windows = new Map();
  const storage = new Map();
  const localStorage = { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) };
  class WebviewWindow {
    static getByLabel(label) { return windows.get(label); }
    constructor(label, options) {
      assert.ok(!windows.has(label));
      Object.assign(this, { label, options, listeners: new Map(), visible: true });
      windows.set(label, this);
    }
    innerPosition() { return { x: -2000, y: 80 }; }
    innerSize() { return { width: 1800, height: 1400 }; }
    scaleFactor() { return 2; }
    once() {}
    isVisible() { return this.visible; }
    show() { this.visible = true; }
    setFocus() { this.focused = true; }
    setAlwaysOnTop(value) { this.options.alwaysOnTop = value; }
    listen(event, handler) {
      this.listeners.set(event, handler);
      return () => this.listeners.delete(event);
    }
  }
  function load(win, view) {
    const exports = {};
    const dependencies = {
      '@tauri-apps/api/webviewWindow': { WebviewWindow, getCurrentWebviewWindow: () => win },
      '@tauri-apps/api/event': {
        emitTo: (label, event, payload) => windows.get(label)?.listeners.get(event)?.({ payload }),
      },
      '../i18n/core': { tr: key => key },
      './codemirror/activeView': { getActiveView: () => view },
    };
    vm.runInNewContext(outputText, {
      exports, require: key => dependencies[key], localStorage, crypto, window: globalThis,
    });
    return exports;
  }
  return { windows, load, WebviewWindow };
}

test('standalone clipboard reuses its native frame, including after unpinning', async () => {
  const { windows, load, WebviewWindow } = setup();
  const main = load(new WebviewWindow('main'));
  await main.openClipboardWindow();
  const win = windows.get('clipboard');
  assert.equal(win.options.decorations, false);
  assert.equal(win.options.x, -992);
  assert.equal(win.options.y, 176);
  const clip = load(win);
  await clip.setClipboardPin(true);
  assert.equal(win.options.alwaysOnTop, true);
  assert.equal(main.clipboardPinned(), true);
  win.options.x = 510;
  win.options.y = 80;
  await clip.setClipboardPin(false);
  assert.equal(win.options.alwaysOnTop, false);
  assert.equal(main.clipboardPinned(), false);
  win.visible = false;
  let refreshed = false;
  win.listen(clip.CLIPBOARD_REOPEN, () => { refreshed = true; });
  await main.openClipboardWindow();
  assert.ok(win.visible && win.focused && refreshed);
  assert.deepEqual([win.options.x, win.options.y], [510, 80]);
});

test('insertion targets only the most recent editor and awaits its acknowledgement', async () => {
  const { windows, load, WebviewWindow } = setup();
  const writes = [];
  const view = label => ({
    state: { replaceSelection: text => text }, dispatch: text => writes.push([label, text]), focus() {},
  });
  const main = load(new WebviewWindow('main'), view('main'));
  const second = view('second');
  const other = load(new WebviewWindow('main-2'), second);
  await main.listenForClipboardInsert();
  await other.listenForClipboardInsert();
  await main.openClipboardWindow();
  const win = windows.get('clipboard');
  const clip = load(win);
  await clip.insertFromClipboard('A');
  other.rememberClipboardEditor();
  await clip.insertFromClipboard('B');
  second.state.readOnly = true;
  await assert.rejects(clip.insertFromClipboard('C'), /请先打开可编辑的笔记/);
  assert.deepEqual(writes, [['main', 'A'], ['second', 'B']]);
  assert.equal(win.listeners.size, 0);
});
