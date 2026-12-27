import { useEffect, useRef } from "react";
import { ChevronLeft } from "lucide-react";
import { ENOUGH, startEdgeSwipe, type EdgeSwipe } from "../../lib/edgeBack";
import { canGoBack, useAppStore } from "../../store/useAppStore";

/** 从左边缘右滑，等于点左上角的箭头。滑动时边上跟出一个箭头，变成蓝色后松手就返回。 */
export function EdgeBack() {
  const hint = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let swipe: EdgeSwipe | null = null;
    const show = (dx: number | null, y = 0) => {
      const el = hint.current;
      if (!el) return;
      el.classList.toggle("on", dx !== null);
      el.classList.toggle("ready", dx !== null && dx >= ENOUGH);
      el.style.setProperty("--pull", String(Math.min(1, (dx ?? 0) / ENOUGH)));
      if (dx !== null) el.style.top = `${y}px`;
    };
    const stop = () => { swipe = null; show(null); };

    const start = (e: TouchEvent) => {
      stop();
      const [t] = e.touches;
      if (e.touches.length === 1 && canGoBack()) swipe = startEdgeSwipe(t.clientX, t.clientY, e.timeStamp);
    };
    const move = (e: TouchEvent) => {
      if (!swipe) return;
      if (e.touches.length > 1) return stop();
      const [t] = e.touches;
      const dx = swipe.move(t.clientX, t.clientY, e.timeStamp);
      if (swipe.failed) return stop();
      if (dx === null) return;
      // 认定是右滑后，下面的内容不再跟着滚动，也不会当成点击。
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      show(dx, t.clientY);
    };
    const end = (e: TouchEvent) => {
      const back = swipe?.end(e.timeStamp) && canGoBack();
      stop();
      if (back) useAppStore.getState().back();
    };

    // 用捕获阶段，编辑器和卡片自己处理触摸时也能先收到。
    window.addEventListener("touchstart", start, { capture: true, passive: true });
    window.addEventListener("touchmove", move, { capture: true, passive: false });
    window.addEventListener("touchend", end, true);
    window.addEventListener("touchcancel", stop, true);
    return () => {
      window.removeEventListener("touchstart", start, true);
      window.removeEventListener("touchmove", move, true);
      window.removeEventListener("touchend", end, true);
      window.removeEventListener("touchcancel", stop, true);
    };
  }, []);

  return <div ref={hint} className="edge-back" aria-hidden="true"><ChevronLeft size={24} /></div>;
}
