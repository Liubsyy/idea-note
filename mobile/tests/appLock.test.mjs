import assert from "node:assert/strict";
import { test } from "node:test";
import { unlock } from "../src/lib/appLock.ts";

/** 每次验证都停在那里，由测试决定结果。 */
function open(locked = true) {
  const s = { state: { locked, asking: false, error: "" }, enabled: true, asked: [] };
  s.unlock = () => unlock({
    verify: () => new Promise((ok, fail) => s.asked.push({ ok, fail })),
    turnOff: () => { s.enabled = false; },
    get: () => s.state,
    set: (patch) => { s.state = { ...s.state, ...patch }; },
  });
  return s;
}
const settle = () => new Promise((done) => setTimeout(done));

test("通过才打开，取消或没认出来仍然锁着，可以重试", async () => {
  const s = open();
  void s.unlock();
  void s.unlock();
  assert.equal(s.asked.length, 1, "同时只弹一次");
  s.asked[0].ok("cancelled");
  await settle();
  assert.deepEqual(s.state, { locked: true, asking: false, error: "" });
  void s.unlock();
  s.asked[1].fail("没有认出来");
  await settle();
  assert.deepEqual(s.state, { locked: true, asking: false, error: "没有认出来" });
  void s.unlock();
  s.asked[2].ok("ok");
  await settle();
  assert.deepEqual(s.state, { locked: false, asking: false, error: "" });
});

test("已经打开后，回到应用不再验证", () => {
  const s = open(false);
  void s.unlock();
  assert.equal(s.asked.length, 0);
});

test("手机没有锁屏密码时关掉设置，不把人关在外面", async () => {
  const s = open();
  void s.unlock();
  s.asked[0].ok("unavailable");
  await settle();
  assert.equal(s.state.locked, false);
  assert.equal(s.enabled, false);
});
