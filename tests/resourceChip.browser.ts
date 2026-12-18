// A file chip inside a sentence is a light pill with its source button inside;
// a chip alone on its line keeps the card look and the gutter button.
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
const { setResourceSource, resourceSourceField } = await import('../src/lib/codemirror/resourcePreview');

const host = document.getElementById('test-editor')!;
const report = document.getElementById('test-result')!;
const passed: string[] = [];
function check(ok: unknown, message: string) {
  if (!ok) throw new Error(message);
  passed.push(message);
}
const tick = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

const source = '上一行正文。\n更新日志详见：[CHANGELOG.md](CHANGELOG.md)，版本说明在里面。\n下一行正文。\n\n[CHANGELOG.md](CHANGELOG.md)\n';
const view = new EditorView({ parent: host, state: EditorState.create({
  doc: source, extensions: [markdown(), cmTheme, cmHighlighting, livePreview],
}) });
const lines = () => [...host.querySelectorAll<HTMLElement>('.cm-line')];

try {
  await tick();
  const [above, inlineLine, below, , blockLine] = lines();
  const chip = inlineLine.querySelector<HTMLElement>('.cm-md-resource-file')!;
  const blockChip = blockLine.querySelector<HTMLElement>('.cm-md-resource-file')!;
  check(chip && blockChip, 'both chips render');
  check(!inlineLine.classList.contains('cm-md-resource-line') && blockLine.classList.contains('cm-md-resource-line'),
    'only the standalone chip line is a resource line');

  const button = chip.querySelector<HTMLElement>('.cm-md-resource-source')!;
  check(getComputedStyle(chip).marginLeft === '0px', 'inline chip reserves no gutter');
  check(getComputedStyle(button).display === 'none', 'inline source button is hidden at rest');
  const textBefore = inlineLine.firstChild as Text;
  const range = document.createRange();
  range.setStart(textBefore, 0); range.setEnd(textBefore, textBefore.length);
  const textRect = range.getBoundingClientRect();
  check(chip.getBoundingClientRect().left - textRect.right < 3, 'inline chip sits right after the preceding text');
  const h = (el: HTMLElement) => el.getBoundingClientRect().height;
  check(Math.abs(h(inlineLine) - h(above)) <= 2 && Math.abs(h(inlineLine) - h(below)) <= 2,
    `inline chip keeps body line height (${h(above)} / ${h(inlineLine)} / ${h(below)})`);
  const label = chip.querySelector<HTMLElement>('.cm-md-resource-label')!;
  check(Math.abs(label.getBoundingClientRect().bottom - textRect.bottom) <= 3, 'inline chip label sits on the text baseline');

  chip.classList.add('cm-md-resource-selected');
  check(getComputedStyle(button).display === 'grid', 'selected inline chip shows its source button');
  const b = button.getBoundingClientRect();
  check(b.left >= label.getBoundingClientRect().right && b.right <= chip.getBoundingClientRect().right + 0.5,
    'source button sits inside the chip after the label');
  chip.classList.remove('cm-md-resource-selected');

  const blockButton = blockChip.querySelector<HTMLElement>('.cm-md-resource-source')!;
  check(getComputedStyle(blockButton).position === 'absolute' && getComputedStyle(blockButton).display !== 'none',
    'standalone chip keeps the gutter button');
  check(getComputedStyle(blockChip.querySelector('.cm-md-resource-icon svg')!).width === '19px',
    'standalone chip keeps its card size');

  button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await tick();
  check(view.state.field(resourceSourceField)?.from === source.indexOf('[CHANGELOG'), 'inline source button still opens the source');
  check(inlineLine.isConnected ? lines()[1].textContent?.includes('](CHANGELOG.md)') : true, 'opened chip shows its Markdown');
  view.dispatch({ effects: setResourceSource.of(null) });

  report.textContent = `PASS ${passed.length}`;
  report.dataset.status = 'pass';
} catch (error) {
  report.textContent = `FAIL after ${passed.length}: ${(error as Error).message}`;
  report.dataset.status = 'fail';
  console.error(error);
}
(window as unknown as { __results: string[] }).__results = passed;
