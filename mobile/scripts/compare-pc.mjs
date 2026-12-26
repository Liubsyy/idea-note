// 对比移动端拷贝的代码和电脑版当时的版本，列出哪些原样、哪些改过，
// 并检查电脑版工具栏和右键菜单里的命令在移动端都有入口。
//
//   npm run compare:pc              和拷贝时的提交比
//   npm run compare:pc -- HEAD      看电脑版后来又改了什么
//   npm run compare:pc -- --diff    连同具体改动一起显示
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const repo = join(root, "..");
const args = process.argv.slice(2);
const showDiff = args.includes("--diff");
const base = readFileSync(join(root, "PC来源.md"), "utf8").match(/提交[:：]\s*`([0-9a-f]+)`/)[1];
const commit = args.find((a) => !a.startsWith("--")) ?? base;

const git = (...a) => execFileSync("git", ["-C", repo, "-c", "core.quotepath=off", ...a], { encoding: "utf8", maxBuffer: 1 << 28 });
const pcFiles = new Set(git("ls-tree", "-r", "--name-only", commit, "src", "src-tauri/src", "share-service/renderer").trim().split("\n"));

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
const mine = [...walk(join(root, "src")), ...walk(join(root, "src-tauri/src"))].map((f) => relative(root, f).normalize("NFC"));
const pcPath = (f) => (f.startsWith("src/renderer/") ? f.replace("src/renderer/", "share-service/renderer/") : f);

// 转发文件只有引用路径不同，不算改动。
const normal = (text) => text.replace(/((?:\.\.\/)+)share-service\/renderer/g, (_, up) => `${up.slice(3)}renderer`);

const same = [], changed = [], own = [];
for (const file of mine) {
  if (/\.(png|ico)$/.test(file)) continue;
  const pc = pcPath(file);
  if (!pcFiles.has(pc)) { own.push(file); continue; }
  const theirs = normal(git("show", `${commit}:${pc}`));
  (theirs === readFileSync(join(root, file), "utf8") ? same : changed).push([file, pc]);
}

console.log(`对比提交 ${commit}\n\n原样：${same.length} 个文件`);
console.log(`\n改过：${changed.length} 个文件`);
for (const [file, pc] of changed) {
  console.log(`  ${file}`);
  if (showDiff) {
    try { execFileSync("git", ["-C", repo, "diff", "--no-index", "--", pc, join(root, file)], { stdio: "inherit" }); } catch { /* 有差异时 git diff 返回 1 */ }
  }
}
console.log(`\n移动端自己的：${own.length} 个文件`);
for (const f of own) console.log(`  ${f}`);

// 命令入口。
const show = (p) => git("show", `${commit}:${p}`);
const ids = (text) => new Set(text.match(/\bmarkdown[A-Z]\w+/g) ?? []);
const bar = readFileSync(join(root, "src/components/shell/EditorBar.tsx"), "utf8");
const sheets = readFileSync(join(root, "src/components/shell/Sheets.tsx"), "utf8");
const missing = [...ids(show("src/components/Editor/Toolbar.tsx"))]
  .filter((id) => !id.startsWith("markdownHeading") && !bar.includes(id)); // 标题 1–6 在两边都是拼出来的
for (const fn of show("src/components/Editor/Toolbar.tsx").match(/\bmd\.\w+/g) ?? []) if (!bar.includes(fn)) missing.push(fn);
for (const label of ["剪切", "复制", "仅复制文本", "粘贴", "全选", "查找", "替换", "整块加密", "行内加密", "立即上锁"])
  if (!sheets.includes(`"${label}"`)) missing.push(`右键菜单：${label}`);
console.log(missing.length ? `\n移动端缺少的命令：${missing.join("、")}` : "\n电脑版工具栏和右键菜单的命令，移动端都有入口。");
if (missing.length) process.exitCode = 1;
