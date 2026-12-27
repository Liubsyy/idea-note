// 点状态栏或笔记标题，回到当前页面的顶部。状态栏的点击由 src-tauri/src/status_bar.rs 传来。

import { listen } from "@tauri-apps/api/event";

const MS = 320;
/** 离顶部太远时，先跳到这么多屏以内再滑，长笔记也很快到顶。 */
const SCREENS = 3;

/** 现在看得见的那块滚动区域：有面板时是面板里的，没有时是页面的。 */
function currentScroller(): HTMLElement | null {
  const sheets = document.querySelectorAll<HTMLElement>(".sheet");
  const sheet = sheets[sheets.length - 1];
  const all = sheet
    ? [...sheet.querySelectorAll<HTMLElement>(".sheet-list, .sheet-form"), sheet]
    : [...document.querySelectorAll<HTMLElement>(".screen .cm-scroller, .screen .scroll, .screen .image-view")];
  return all.find((el) => el.scrollTop > 0) ?? null;
}

let running = 0;

export function toTop() {
  const el = currentScroller();
  if (!el) return;
  cancelAnimationFrame(running);
  // 惯性还没停时直接改位置，iOS 会接着往下滑，所以先停住它。
  el.style.overflowY = "hidden";
  void el.offsetHeight;
  el.style.overflowY = "";

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return void (el.scrollTop = 0);
  const from = Math.min(el.scrollTop, el.clientHeight * SCREENS);
  const start = performance.now();
  const stop = () => { cancelAnimationFrame(running); el.removeEventListener("touchstart", stop); };
  // 滑到一半又按住屏幕，就停在那里。
  el.addEventListener("touchstart", stop, { passive: true });
  const step = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - start) / MS));
    // 每一帧都按离顶部的距离重新算：编辑器中途会按实际行高修正位置，不能用增量。
    el.scrollTop = from * (1 - t) ** 3;
    if (t < 1) running = requestAnimationFrame(step);
    else stop();
  };
  running = requestAnimationFrame(step);
}

export const listenForStatusBar = () => listen("status-bar-tap", toTop);
