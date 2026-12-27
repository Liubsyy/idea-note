/** 从左边缘右滑返回：只负责判断手势，不碰界面。 */

/** 从离左边缘多近的地方按下才算。 */
export const EDGE = 24;
/** 滑过这么远，松手就返回。 */
export const ENOUGH = 64;
/** 移动这么远后，才判断是横滑还是上下滚动。 */
const SLOP = 8;
/** 快速一甩，不用滑满 ENOUGH：每毫秒的像素数，以及至少要滑的距离。 */
const FLICK = 0.5;
const FLICK_MIN = 28;
/** 按住不动这么久，是在长按选字，不是右滑。 */
const HOLD = 400;

export interface EdgeSwipe {
  /** 手指移动。返回向右滑了多远；还没认定是右滑时为 null。 */
  move(x: number, y: number, time: number): number | null;
  /** 已经认定不是右滑，这次按下不用再管。 */
  readonly failed: boolean;
  /** 松手时是否该返回。 */
  end(time: number): boolean;
}

/** 手指按下。不在左边缘时为 null。 */
export function startEdgeSwipe(x0: number, y0: number, time0: number): EdgeSwipe | null {
  if (x0 > EDGE) return null;
  let active = false;
  let failed = false;
  let last = { x: x0, time: time0 };
  let speed = 0;
  return {
    get failed() { return failed; },
    move(x, y, time) {
      if (failed) return null;
      const dx = x - x0;
      const dy = Math.abs(y - y0);
      if (!active) {
        if (Math.max(Math.abs(dx), dy) < SLOP) return null;
        if (dx <= dy || time - time0 > HOLD) return (failed = true), null;
        active = true;
      }
      if (time > last.time) speed = (x - last.x) / (time - last.time);
      last = { x, time };
      return Math.max(0, dx);
    },
    end(time) {
      if (!active || failed) return false;
      const dx = last.x - x0;
      // 往回收，或停住了才松手，就不算甩。
      if (speed < 0 && dx < ENOUGH) return false;
      return dx >= ENOUGH || (dx >= FLICK_MIN && speed >= FLICK && time - last.time < 60);
    },
  };
}
