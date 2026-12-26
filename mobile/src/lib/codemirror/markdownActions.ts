import { tr } from "../../i18n/core.ts";
// Shared actions behind the Markdown toolbar and its keyboard shortcuts.
// Keeping prompts, templates and scratch colour state here ensures a toolbar
// click and the matching key binding always produce the same edit.

import type { Command, EditorView } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";

import { pickImage } from "../attachments";
import { NO_IMAGE_SIZE, parseImageDimension, unwrapImageDest, wrapImageDest } from "../imageSyntax";
import { useAppStore } from "../../store/useAppStore";
import { getActiveView } from "./activeView";
import { imageAt } from "./imageAt";
import { md } from "./markdownCommands";

const LAST_COLORS_KEY = "idea-note:last-colors";
export const DEFAULT_LAST_COLORS = { text: "#e11d48", bg: "#fef08a" };

export interface LastMarkdownColors {
  text: string;
  bg: string;
}

export function loadLastMarkdownColors(): LastMarkdownColors {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_COLORS_KEY) ?? "{}");
    return {
      text:
        typeof saved.text === "string"
          ? saved.text
          : DEFAULT_LAST_COLORS.text,
      bg:
        typeof saved.bg === "string" ? saved.bg : DEFAULT_LAST_COLORS.bg,
    };
  } catch {
    return DEFAULT_LAST_COLORS;
  }
}

export function saveLastMarkdownColors(colors: LastMarkdownColors) {
  localStorage.setItem(LAST_COLORS_KEY, JSON.stringify(colors));
}

export const MERMAID_TYPES: {
  commandId: string;
  label: string;
  body: string;
}[] = [
  {
    commandId: "markdownMermaidFlowchart",
    get label() { return tr("流程图"); },
    get body() { return tr("flowchart TD\n    A[开始] --> B{判断}\n    B -->|是| C[执行]\n    B -->|否| D[结束]"); },
  },
  {
    commandId: "markdownMermaidSequence",
    get label() { return tr("时序图"); },
    get body() { return tr("sequenceDiagram\n    participant A as 用户\n    participant B as 服务器\n    A->>B: 请求\n    B-->>A: 响应"); },
  },
  {
    commandId: "markdownMermaidGantt",
    get label() { return tr("甘特图"); },
    get body() { return tr("gantt\n    title 项目计划\n    dateFormat YYYY-MM-DD\n    section 阶段一\n    需求分析 :a1, 2024-01-01, 7d\n    设计     :after a1, 5d"); },
  },
  {
    commandId: "markdownMermaidPie",
    get label() { return tr("饼图"); },
    get body() { return tr("pie title 占比\n    \"A\" : 40\n    \"B\" : 35\n    \"C\" : 25"); },
  },
  {
    commandId: "markdownMermaidClass",
    get label() { return tr("类图"); },
    body: "classDiagram\n    class Animal {\n      +String name\n      +eat()\n    }\n    Animal <|-- Dog",
  },
  {
    commandId: "markdownMermaidState",
    get label() { return tr("状态图"); },
    get body() { return tr("stateDiagram-v2\n    [*] --> 待机\n    待机 --> 运行 : 启动\n    运行 --> [*] : 停止"); },
  },
];

function selectedText(view: EditorView) {
  const range = view.state.selection.main;
  return view.state.sliceDoc(range.from, range.to).trim();
}

function editableAction(action: (view: EditorView) => void): Command {
  return (view) => {
    if (view.state.readOnly) return false;
    action(view);
    return true;
  };
}

function activeEditableView(): EditorView {
  const view = getActiveView();
  if (!view || view.state.readOnly) throw tr("当前文档不可编辑");
  return view;
}

const openLinkPrompt = editableAction((view) => {
  useAppStore.getState().openPrompt({
    title: tr("插入链接"),
    defaultValue: "https://",
    fields: [
      {
        name: "label",
        label: tr("显示文本"),
        defaultValue: selectedText(view),
        placeholder: tr("链接"),
      },
      {
        name: "href",
        label: tr("链接地址"),
        defaultValue: "https://",
        placeholder: "https://example.com",
      },
    ],
    onSubmit: (_value, values) => {
      const href = values.href?.trim();
      if (!href) throw tr("请填写链接地址");
      md.link(activeEditableView(), href, values.label);
    },
  });
});

// Insert an image, or edit the one under the cursor — same dialog either way
// (so a size can be set right when inserting), prefilled from that image when
// there is one. md.image() resolves the target again on submit, so it stays
// correct even if the document moved while the dialog was open.
export const openImagePrompt = editableAction((view) => {
  const current = imageAt(view.state, view.state.selection.main.head);
  const size = current?.size ?? NO_IMAGE_SIZE;
  useAppStore.getState().openPrompt({
    title: current ? tr("编辑图片") : tr("插入图片"),
    defaultValue: "",
    fields: [
      {
        name: "alt",
        label: tr("替代文本"),
        defaultValue: current?.alt ?? selectedText(view),
        placeholder: tr("图片说明"),
      },
      {
        name: "src",
        label: tr("图片地址或本地路径"),
        defaultValue: current?.url ?? "",
        placeholder: "https://example.com/image.png",
        actionLabel: tr("选择本地图片"),
        onAction: () => pickImage(),
      },
      {
        name: "width",
        label: tr("显示尺寸"),
        defaultValue: size.width,
        placeholder: tr("宽"),
        group: "size",
        hint: tr("留空为原始尺寸；只填一边时另一边按比例缩放，可用像素或百分比（如 300、50%）"),
      },
      {
        name: "height",
        label: tr("高度"),
        defaultValue: size.height,
        placeholder: tr("高"),
        group: "size",
        prefix: "×",
      },
    ],
    onSubmit: (_value, values) => {
      const src = values.src?.trim();
      if (!src) throw tr("请选择本地图片或填写图片地址");
      const width = parseImageDimension(values.width ?? "");
      const height = parseImageDimension(values.height ?? "");
      if (width === null || height === null)
        throw tr("尺寸只能填数字或百分比，如 300、50%");
      md.image(activeEditableView(), src, values.alt, { width, height });
    },
  });
});

/** Edit a selected resource in place, retaining its optional Markdown title. */
export function openResourcePrompt(view: EditorView, url: string, label: string): void {
  if (view.state.readOnly) return;
  const range = view.state.selection.main;
  const source = view.state.sliceDoc(range.from, range.to);
  let node = syntaxTree(view.state).resolveInner(range.from + 1, 1);
  while (node.parent && node.name !== "Link") node = node.parent;
  const destination = node.getChildren("URL").find((child) =>
    child.prevSibling?.name === "LinkMark" &&
    view.state.sliceDoc(child.prevSibling.from, child.prevSibling.to) === "(",
  );
  if (node.name !== "Link" || !destination) return;
  const suffix = source.slice(destination.to - range.from);
  useAppStore.getState().openPrompt({
    title: tr("编辑资源文件"),
    defaultValue: "",
    fields: [
      { name: "label", label: tr("显示名称"), defaultValue: label, placeholder: tr("文件名称") },
      { name: "href", label: tr("文件路径或链接地址"), defaultValue: unwrapImageDest(url), placeholder: "assets/file.pdf" },
    ],
    onSubmit: (_value, values) => {
      const href = values.href?.trim();
      if (!href) throw tr("请填写文件路径或链接地址");
      if (activeEditableView() !== view) throw tr("当前文档已切换，请重新打开编辑框");
      const target = view.state.selection.main;
      if (view.state.sliceDoc(target.from, target.to) !== source)
        throw tr("资源内容已变化，请重新打开编辑框");
      const text = values.label?.trim() || label;
      // Preserve formatting and escapes in existing labels; protect newly typed brackets.
      const safeLabel = text.replace(/\\.|[\[\]]/g, (part) => part.startsWith("\\") ? part : `\\${part}`);
      const dest = href === unwrapImageDest(url) ? url : wrapImageDest(href.replace(/</g, "%3C").replace(/>/g, "%3E").replace(/\r?\n/g, ""));
      const insert = `[${safeLabel}](${dest}${suffix}`;
      view.dispatch({
        changes: { from: target.from, to: target.to, insert },
        selection: { anchor: target.from, head: target.from + insert.length },
        userEvent: "input",
      });
      view.focus();
    },
  });
}

/** Stable command ids are persisted in user settings, so never rename them. */
export const MARKDOWN_ACTIONS: Record<string, Command> = {
  markdownParagraph: editableAction(md.paragraph),
  markdownHeading1: editableAction((v) => md.heading(v, 1)),
  markdownHeading2: editableAction((v) => md.heading(v, 2)),
  markdownHeading3: editableAction((v) => md.heading(v, 3)),
  markdownHeading4: editableAction((v) => md.heading(v, 4)),
  markdownHeading5: editableAction((v) => md.heading(v, 5)),
  markdownHeading6: editableAction((v) => md.heading(v, 6)),
  markdownBold: editableAction(md.bold),
  markdownItalic: editableAction(md.italic),
  markdownStrike: editableAction(md.strike),
  markdownInlineCode: editableAction(md.inlineCode),
  markdownTextColor: editableAction((v) =>
    md.textColor(v, loadLastMarkdownColors().text),
  ),
  markdownBgColor: editableAction((v) =>
    md.bgColor(v, loadLastMarkdownColors().bg),
  ),
  markdownClearColor: editableAction(md.clearColor),
  markdownBulletList: editableAction(md.bulletList),
  markdownOrderedList: editableAction(md.orderedList),
  markdownTaskList: editableAction(md.taskList),
  markdownQuote: editableAction(md.quote),
  markdownHighlightBlock: editableAction(md.highlightBlock),
  markdownDetailsBlock: editableAction(md.detailsBlock),
  markdownCodeBlock: editableAction(md.codeBlock),
  markdownHr: editableAction(md.hr),
  markdownLink: openLinkPrompt,
  markdownImage: openImagePrompt,
  markdownTable: editableAction(md.table),
  markdownMathBlock: editableAction(md.mathBlock),
  ...Object.fromEntries(
    MERMAID_TYPES.map((item) => [
      item.commandId,
      editableAction((v) => md.mermaid(v, item.body)),
    ]),
  ),
};
