// Inline markers reveal per element; line-level markers reveal per line.
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { markdown } from '@codemirror/lang-markdown';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import '../src/styles/globals.css';
import '../src/lib/codemirror/editor.css';
import { cmTheme, cmHighlighting } from '../src/lib/codemirror/theme';

mockIPC((command) => {
  if (command === 'git_proxy_load') return '';
  if (command === 'sync_config_load') return '{}';
  return null;
}, { shouldMockEvents: true });
mockWindows('main');
await import('../src/lib/share/renderRuntime');
const { livePreview } = await import('../src/lib/codemirror/livePreview');

const host = document.getElementById('test-editor')!;
const report = document.getElementById('test-result')!;
const passed: string[] = [];
function check(ok: unknown, message: string) {
  if (!ok) throw new Error(message);
  passed.push(message);
}
const tick = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

const line1 = '## 标题 `code` 中间 **粗体** 和 [链接](https://example.com) 结尾';
const source = `${line1}\n\n- 列表 \`a\` 项\n`;
const view = new EditorView({ parent: host, state: EditorState.create({
  doc: source, extensions: [markdown(), cmTheme, cmHighlighting, livePreview],
}) });
const lineText = (n: number) => (host.querySelectorAll('.cm-line')[n] as HTMLElement).textContent ?? '';
const at = (needle: string, offset = 0) => source.indexOf(needle) + offset;
// A background test page never gets real document focus, and reveal is gated
// on view.hasFocus — treat the editor as focused once the test starts moving.
let focused = false;
Object.defineProperty(view, 'hasFocus', { get: () => focused });
async function caret(pos: number) {
  focused = true;
  view.dispatch({ selection: { anchor: pos } });
  await tick();
}

try {
  await tick();
  check(lineText(0) === '标题 code 中间 粗体 和 链接 结尾', 'unfocused line renders every marker hidden');

  await caret(at('中间', 1));
  check(lineText(0).startsWith('## '), 'cursor line still reveals the heading marker');
  check(lineText(0).includes(' code ') && !lineText(0).includes('`'), 'inline code away from the caret stays rendered');
  check(!lineText(0).includes('**') && !lineText(0).includes('https://'), 'bold and link away from the caret stay rendered');

  await caret(at('`code`', 2));
  check(lineText(0).includes('`code`'), 'caret inside inline code reveals its backticks');
  check(!lineText(0).includes('**'), 'other inline elements on the line stay rendered');

  await caret(at('`code`') + '`code`'.length);
  check(lineText(0).includes('`code`'), 'caret right after the closing backtick still reveals it');

  await caret(at('粗体', 1));
  check(lineText(0).includes('**粗体**') && !lineText(0).includes('`'), 'caret in bold reveals only the bold markers');

  await caret(at('链接', 1));
  check(lineText(0).includes('[链接](https://example.com)'), 'caret in link text reveals its destination');

  await caret(at('列表', 1));
  check(lineText(2).includes('- ') || lineText(2).startsWith('-'), 'list marker reveals per line');
  check(!lineText(2).includes('`'), 'inline code on a list line stays rendered');

  view.dispatch({ selection: { anchor: at('`code`'), head: at('粗体', 1) } }); await tick();
  check(lineText(0).includes('`code`') && lineText(0).includes('**粗体'), 'a selection spanning elements reveals each one');

  report.textContent = `PASS ${passed.length}`;
  report.dataset.status = 'pass';
} catch (error) {
  report.textContent = `FAIL after ${passed.length}: ${(error as Error).message}`;
  report.dataset.status = 'fail';
  console.error(error);
}
(window as unknown as { __results: string[] }).__results = passed;
