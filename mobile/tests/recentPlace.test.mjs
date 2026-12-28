import assert from "node:assert/strict";
import { test } from "node:test";
import { DEEPEST, parsePlace, placeOf } from "../src/lib/lastPlace.ts";
import { KEEP, parseOpened, reorder, withBookRenamed, withMoved, withOpened, withoutBook } from "../src/lib/opened.ts";

test("打开时间按笔记本分开记，只留最近的", () => {
  let all = withOpened({}, "甲", "a.md", 1);
  all = withOpened(all, "乙", "a.md", 2);
  assert.deepEqual(withOpened(all, "甲", "a.md", 3), { 甲: { "a.md": 3 }, 乙: { "a.md": 2 } });
  for (let i = 0; i <= KEEP; i++) all = withOpened(all, "甲", `${i}.md`, 10 + i);
  assert.equal(Object.keys(all.甲).length, KEEP);
  assert.equal(all.甲["a.md"], undefined);
  assert.equal(all.甲[`${KEEP}.md`], 10 + KEEP);
  assert.deepEqual(withoutBook(all, "甲"), { 乙: { "a.md": 2 } });
});

test("改名或移动后，打开时间跟着走", () => {
  const all = { 甲: { "工作/a.md": 1, "工作2/b.md": 2 } };
  assert.deepEqual(withMoved(all, "甲", "工作", "归档/工作"), { 甲: { "归档/工作/a.md": 1, "工作2/b.md": 2 } });
  assert.deepEqual(withMoved(all, "甲", "工作/a.md", "c.md"), { 甲: { "c.md": 1, "工作2/b.md": 2 } });
  assert.equal(withMoved(all, "没有", "a", "b"), all);
});

test("笔记本改名后，打开时间还在", () => {
  assert.deepEqual(withBookRenamed({ 甲: { "a.md": 1 }, 乙: { "b.md": 2 } }, "甲", "丙"), { 乙: { "b.md": 2 }, 丙: { "a.md": 1 } });
  assert.deepEqual(withBookRenamed({ 乙: { "b.md": 2 } }, "甲", "丙"), { 乙: { "b.md": 2 } });
});

test("记录存坏了就重新开始", () => {
  for (const raw of [null, "", "null", "[]", "{坏", '{"甲":null}', '{"甲":{"a.md":"1","b.md":-1}}']) assert.deepEqual(parseOpened(raw), {});
  assert.deepEqual(parseOpened('{"甲":{"a.md":5,"b.md":null}}'), { 甲: { "a.md": 5 } });
});

test("刚打开过的先排到前面", () => {
  const note = (path, at) => ({ path: `/nb/甲/${path}`, at, line: "", todos: 0, locked: false });
  const got = reorder([note("a.md", 9), note("工作/b.md", 5)], "/nb/甲", { "工作/b.md": 20, "a.md": 3 });
  assert.deepEqual(got.map((r) => [r.path, r.at]), [["/nb/甲/工作/b.md", 20], ["/nb/甲/a.md", 9]]);
});

test("只记文件夹、笔记和图片，路径相对笔记本", () => {
  const root = "/nb/甲";
  const stack = [{ kind: "dir", path: root }, { kind: "dir", path: `${root}/工作` }, { kind: "search" }, { kind: "note", path: `${root}/工作/a.md` }, { kind: "settings" }];
  const place = placeOf(root, "甲", stack);
  assert.deepEqual(place, { book: "甲", steps: [{ kind: "dir", path: "工作" }, { kind: "note", path: "工作/a.md" }] });
  assert.deepEqual(parsePlace(JSON.stringify(place)), place);
  const deep = placeOf(root, "甲", Array.from({ length: 50 }, (_, i) => ({ kind: "note", path: `${root}/${i}.md` })));
  assert.equal(deep.steps.length, DEEPEST);
  assert.equal(deep.steps.at(-1).path, "49.md");
});

test("位置不认识或跑到笔记本外面，就当没有", () => {
  const one = (step) => JSON.stringify({ book: "甲", steps: [step] });
  for (const raw of [null, "", "{坏", "[]", '{"book":"甲"}', one(null), one({ kind: "settings", path: "a" }),
    one({ kind: "note", path: "../乙/a.md" }), one({ kind: "note", path: "/etc/x" }), one({ kind: "dir", path: "" })]) assert.equal(parsePlace(raw), null);
});
