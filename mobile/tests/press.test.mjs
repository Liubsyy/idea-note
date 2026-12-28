import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { holdPress } from "../src/renderer/lib/codemirror/press.ts";

test("按下按钮不会传到外面，也不取消 touchstart，否则 iOS 上点不动", () => {
  const { window } = new JSDOM("<div><button></button></div>");
  const [outer, button] = [window.document.querySelector("div"), window.document.querySelector("button")];
  const reached = [];
  for (const type of ["touchstart", "pointerdown", "mousedown", "mouseup"]) outer.addEventListener(type, () => reached.push(type));
  holdPress(button, "mouseup");
  const cancelled = (type) => !button.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true }));
  assert.equal(cancelled("touchstart"), false);
  for (const type of ["pointerdown", "mousedown", "mouseup"]) assert.equal(cancelled(type), true, type);
  assert.deepEqual(reached, []);
});
