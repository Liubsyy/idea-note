// 助手能用的工具，改自电脑版的 src/lib/ai/tools.ts。手机上对话时笔记不在编辑器里，
// 所以直接读写文件；路径都相对笔记本。确认和预览在 useChatStore 里。

import type { ToolDef } from "./types";
import { GUIDE_TOPICS } from "./componentGuide";

const path = (description: string) => ({ type: "string", description });
const OPTIONAL = "笔记的路径，相对笔记本根目录。省略时是用户附带的那篇。";

const tool = (name: string, description: string, properties: Record<string, object> = {}, required: string[] = []): ToolDef =>
  ({ name, description, parameters: { type: "object", properties, required, additionalProperties: false } });

export const TOOL_DEFS: ToolDef[] = [
  tool("read_note", "读取笔记本里一篇笔记或文本文件的完整内容。不确定路径时先用 search_notes 查找。", { path: path(OPTIONAL) }),
  tool("edit_note", "对一篇笔记做精确的字符串替换。old_string 必须和笔记里的文本完全一致（包括缩进和换行）。局部修改优先用它。", {
    path: path(OPTIONAL),
    old_string: { type: "string", description: "要替换的原文，在笔记里只出现一次。" },
    new_string: { type: "string", description: "替换后的文本。" },
    replace_all: { type: "boolean", description: "是否替换全部匹配，默认 false。" },
  }, ["old_string", "new_string"]),
  tool("write_note", "用新内容替换一篇笔记的全部内容。只在需要大段重写时使用。", {
    path: path(OPTIONAL),
    content: { type: "string", description: "笔记的完整新内容。" },
  }, ["content"]),
  tool("create_note", "新建一篇 Markdown 笔记。已有同名笔记时会报错。", {
    name: { type: "string", description: "笔记的名字，可以不带 .md，不能包含斜杠。" },
    dir: { type: "string", description: "放在哪个文件夹，相对笔记本根目录。省略时放在根目录。" },
    content: { type: "string", description: "笔记的 Markdown 内容。" },
  }, ["name"]),
  tool("delete_note", "删除笔记本里的一篇笔记、一个文件或文件夹。用户确认后才会真正删除。", { path: path("要删除的路径，相对笔记本根目录。") }, ["path"]),
  tool("search_notes", "按关键词搜索笔记本：匹配文件名和内容（不区分大小写），返回路径、行号和片段。", {
    query: { type: "string", description: "搜索关键词。" },
  }, ["query"]),
  tool("component_guide", "查阅 Idea Note 可交互组件（```input 参数块加可运行代码块）的写法规范，以及这台手机能运行哪些语言。用户要在笔记里做计算器、图表、能调参数自动重算的小工具时，先查它再动手写，不要凭记忆猜语法。", {
    topic: { type: "string", enum: GUIDE_TOPICS, description: "overview=总览（默认，先看它）；input=参数块字段；data=表格和文件绑定；output=输出格式；run=运行时机和环境；examples=完整示例。" },
  }),
];

export function systemPrompt(book: string, note: string | null): string {
  return [
    "你是 Idea Note（一款 Markdown 笔记应用）手机版的笔记助手，请用中文回答。用户在手机上看，回答尽量简短。",
    "高亮块是引用块的扩展写法，新建时用三行起始结构：\n> [!HIGHLIGHT color=blue]\n>\n> 高亮块正文\n块内每一行都要保留 `>`。颜色可以是 yellow、blue、green、red、purple 或六位十六进制。修改已有的高亮块时保留它的标记和颜色。",
    "笔记里可以嵌入可交互组件：一个 ```input 参数块声明控件，一个可运行的代码块计算并把结果渲染成 Markdown、表格、Mermaid 图、图片或 HTML。用户想要计算器、能调参数的图表这类小工具时用它实现。写之前先调用 component_guide 查规范。",
    "```secret 块和行内的加密标记是加密内容，你看不到原文，修改笔记时必须原样保留。",
    `当前笔记本是「${book}」。所有工具里的路径都相对笔记本根目录，如“工作/会议.md”。不确定路径时先用 search_notes 找到它。`,
    note
      ? `用户附带了一篇笔记：${note}。用户说“这篇”“当前笔记”时指它；工具的 path 省略时也是它。需要内容时先用 read_note 读取。`
      : "用户没有附带笔记，读写笔记时必须给出 path。",
    "修改可能要等用户看过改动、点了同意才写进笔记。用户没有同意时，不要重复提交同样的修改，先问清楚想怎么改。",
  ].join("\n");
}
