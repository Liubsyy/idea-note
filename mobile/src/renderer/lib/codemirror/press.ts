/** 渲染块里的按钮用：按下时不移动光标，也不让外面的“点一下编辑”收到。
 *  手机版：touchstart 只拦住、不能取消，取消后 iOS 不会再产生 click，按钮就点不动。 */
export function holdPress(el: HTMLElement, ...more: ("mouseup" | "dblclick")[]) {
  el.addEventListener("touchstart", (event) => event.stopPropagation(), { passive: true });
  for (const type of ["pointerdown", "mousedown", ...more] as const)
    el.addEventListener(type, (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
}
