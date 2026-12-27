// 隔离页面。放进 <iframe sandbox="allow-scripts">：来源是空的，碰不到应用的页面、存储和
// Tauri 命令；内容安全策略又禁止了所有网络访问。笔记里的代码再往里一层，在这个页面开的
// 线程里运行，所以死循环不会卡住界面，随时可以整个停掉。
//
// 应用发来：files（Python 的文件，只发一次）、start、stop。
// 发回应用：ready，以及带 id 的 started、output、exit、failed。

import main from "./pageMain.js?raw";
import output from "./output.js?raw";
import javascript from "./javascript.js?raw";
import python from "./python.js?raw";

const CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:";
const sources = JSON.stringify({ node: `${output}\n${javascript}`, python: `${output}\n${python}` }).replace(/</g, "\\u003c");

export const page = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><script>${main.replace("(sources) =>", "const start = (sources) =>")};start(${sources})</script>`;
