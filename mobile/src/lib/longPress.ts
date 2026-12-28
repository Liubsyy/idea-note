// 长按列表里的一行。系统在长按时弹的选字菜单由样式关掉（mobile.css 的 body）。

import { useEffect, useRef, type MouseEvent, type PointerEvent, type TouchEvent } from "react";

const HOLD = 450;
/** 手指移动超过这么远就是在滚动。 */
const SLOP = 10;

/** 返回的函数为每一行生成要挂上的事件。鼠标用右键。 */
export function useLongPress<T>(run: (item: T) => void) {
  const press = useRef({ timer: 0, x: 0, y: 0, fired: false });
  const cancel = () => window.clearTimeout(press.current.timer);
  useEffect(() => cancel, []);
  return (item: T) => ({
    onPointerDown: (e: PointerEvent) => {
      cancel();
      press.current.fired = false;
      if (e.pointerType === "mouse" || !e.isPrimary) return;
      Object.assign(press.current, { x: e.clientX, y: e.clientY });
      press.current.timer = window.setTimeout(() => { press.current.fired = true; run(item); }, HOLD);
    },
    onPointerMove: (e: PointerEvent) => {
      if (Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > SLOP) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    // 松手时不再当成一次点击，否则会打开这一行，或者点到刚弹出的面板外面把它关掉。
    onTouchEnd: (e: TouchEvent) => {
      if (!press.current.fired || !e.cancelable) return;
      e.preventDefault();
      press.current.fired = false;
    },
    onClickCapture: (e: MouseEvent) => {
      if (!press.current.fired) return;
      press.current.fired = false;
      e.preventDefault();
      e.stopPropagation();
    },
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      // Android 长按也会发这个事件，和上面的计时只算一次。
      const touch = "pointerType" in e.nativeEvent && e.nativeEvent.pointerType === "touch";
      cancel();
      if (press.current.fired) return;
      press.current.fired = touch;
      run(item);
    },
  });
}
