import assert from "node:assert/strict";
import test from "node:test";
import { signatureLabel } from "../src/lib/signature.ts";

const now = new Date(2026, 11, 26, 8, 0).getTime();
const after = (hours) => new Date(now + hours * 3_600_000).toISOString();

test("shows the local expiry date and the days left", () => {
  assert.deepEqual(signatureLabel(after(24 * 3 + 1.5), now), { left: "还剩 3 天", note: "12月29日 09:30 到期", urgent: false });
  assert.deepEqual(signatureLabel(after(24 * 7), now), { left: "还剩 7 天", note: "1月2日 08:00 到期", urgent: false });
  assert.deepEqual(signatureLabel(after(24 * 365), now), { left: "还剩 365 天", note: "2027年12月26日 到期", urgent: false });
  assert.equal(signatureLabel(after(48), now).urgent, false);
});

test("warns when less than two days are left", () => {
  assert.deepEqual(signatureLabel(after(47.9), now), { left: "只剩 47 小时", note: "12月28日 07:54 到期，请尽快续签", urgent: true });
  assert.equal(signatureLabel(after(0.5), now).left, "不到 1 小时");
  assert.equal(signatureLabel(after(-1), now).left, "已过期");
});

test("shows nothing without a readable expiry", () => {
  assert.equal(signatureLabel(null, now), null);
  assert.equal(signatureLabel("不是日期", now), null);
});
