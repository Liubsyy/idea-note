import assert from "node:assert/strict";
import { test } from "node:test";
import { startEdgeSwipe } from "../src/lib/edgeBack.ts";

/** 按给定的 [x, y, 毫秒] 滑一遍，返回松手时是否该返回。 */
function swipe([first, ...rest], endAt) {
  const s = startEdgeSwipe(...first);
  if (!s) return "没有开始";
  for (const p of rest) s.move(...p);
  return s.end(endAt ?? rest.at(-1)[2] + 8);
}

test("从左边缘滑得够远才返回", () => {
  assert.equal(swipe([[5, 300, 0], [40, 302, 100], [90, 305, 300]]), true);
  assert.equal(swipe([[5, 300, 0], [25, 300, 100], [45, 301, 300]]), false);
  assert.equal(swipe([[60, 300, 0], [200, 300, 200]]), "没有开始");
});

test("快速一甩也返回，滑过去又收回来则不返回", () => {
  assert.equal(swipe([[5, 300, 0], [20, 300, 16], [40, 300, 32]]), true);
  assert.equal(swipe([[5, 300, 0], [20, 300, 16], [40, 300, 32]], 400), false);
  assert.equal(swipe([[5, 300, 0], [100, 300, 200], [30, 300, 400]]), false);
});

test("上下滚动、点击和长按选字不受影响", () => {
  const scroll = startEdgeSwipe(5, 300, 0);
  assert.equal(scroll.move(12, 330, 30), null);
  assert.equal(scroll.failed, true);
  // 认定是滚动以后，再往右也不算。
  assert.equal(scroll.move(200, 330, 60), null);
  assert.equal(scroll.end(70), false);

  const tap = startEdgeSwipe(5, 300, 0);
  assert.equal(tap.move(8, 301, 30), null);
  assert.equal(tap.end(60), false);

  const hold = startEdgeSwipe(5, 300, 0);
  assert.equal(hold.move(60, 300, 700), null);
  assert.equal(hold.failed, true);
});
