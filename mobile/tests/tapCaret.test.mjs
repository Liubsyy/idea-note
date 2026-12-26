import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const { window } = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
for (const name of ['window', 'document', 'navigator', 'MutationObserver', 'Node', 'HTMLElement', 'Window', 'getSelection', 'requestAnimationFrame', 'cancelAnimationFrame'])
  Object.defineProperty(globalThis, name, { value: name === 'window' ? window : window[name], configurable: true, writable: true });
// jsdom 不排版，给 CodeMirror 测量用的尺寸。
window.Range.prototype.getClientRects = () => [new window.DOMRect(0, 0, 10, 20)];

const { EditorView } = await import('@codemirror/view');
const { tapCaret } = await import('../src/lib/codemirror/tapCaret.ts');

const doc = '# 标题\n\n第一段正文';
const paragraph = doc.indexOf('第一段');

function open() {
  document.body.replaceChildren();
  return new EditorView({ doc, extensions: [tapCaret], parent: document.body });
}

/** 按 iOS 的顺序模拟点一下正文：获得焦点、系统放好光标、抬手。 */
function tap(view, offset, { onPress } = {}) {
  const line = view.contentDOM.querySelectorAll('.cm-line')[2];
  const fire = (type) => line.dispatchEvent(
    Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), { targetTouches: [] }));
  fire('touchstart');
  fire('touchend');
  view.contentDOM.focus();
  onPress?.();
  document.getSelection().collapse(line.firstChild, offset);
  fire('mouseup');
}

test('第一次点正文，光标落在点的位置，重绘后也不跳回开头', async () => {
  const view = open();
  assert.equal(view.state.selection.main.head, 0);
  tap(view, 2);
  assert.equal(view.state.selection.main.head, paragraph + 2);
  await new Promise((done) => setTimeout(done, 40));
  assert.equal(view.state.selection.main.head, paragraph + 2);
  const selection = document.getSelection();
  assert.equal(view.posAtDOM(selection.focusNode, selection.focusOffset), paragraph + 2);
  view.destroy();
});

test('点击已经被卡片或资源处理过时，不改它设好的选区', () => {
  const view = open();
  tap(view, 2, { onPress: () => view.dispatch({ selection: { anchor: 1, head: 3 } }) });
  assert.deepEqual([view.state.selection.main.anchor, view.state.selection.main.head], [1, 3]);
  view.destroy();
});
