# Changelog

## 1.3.1

**简体中文**

**【新增功能】**

- 新增 iOS 和 Android 移动端，支持离线编辑 Markdown 笔记、通过 Git 与桌面端同步、运行 JavaScript 和 Python 代码块，以及使用 AI 笔记助手。
- 新增私人云剪贴板。电脑和手机配置相同的分享服务地址和发布密钥后，可互传文本、图片和文件。桌面端悬浮框可拖动并记住位置，支持将文本插入当前笔记。
- 新增项目标签，可在同一窗口切换多个项目，支持拖拽拆分与合并窗口。

**【优化与修复】**

- 优化实时预览，光标进入行内代码、加粗文字或链接时，仅显示该元素的源码。
- 调整行内文件链接的样式，使其与正文对齐。鼠标悬停时，源码按钮显示在链接内。
- 修复编辑器搜索时行内代码高亮被遮挡、命中前后出现间隙的问题。
- 修复搜索词命中表格内链接地址时单元格显示错乱的问题。

**English**

**【New features】**

- Added iOS and Android apps with offline Markdown editing, Git sync with the desktop app, JavaScript and Python code execution, and the AI note assistant.
- Added a private cloud clipboard for sending text, images, and files between computers and phones configured with the same sharing service URL and publishing key. The floating desktop panel remembers its position and lets you insert text into the current note.
- Added project tabs to switch between projects in one window, with drag to split or merge windows.

**【Improvements and fixes】**

- Live preview now reveals Markdown only for the element under the cursor, such as inline code, bold text, or a link.
- Refined inline file links to align with the surrounding text and show the source button inside the link on hover.
- Fixed editor search highlights being hidden inside inline code and leaving gaps around the match.
- Fixed table cells rendering garbled when a search term matched a link URL.

## 1.3.0

**简体中文**

- 新增 Markdown 链接分享，支持更新、取消及独立管理后台，可部署于 Cloudflare 或 Node/Docker。
- 优化折叠块交互与渲染。

**English**

- Added Markdown link sharing with updates, revocation, and an admin dashboard, deployable on Cloudflare or Node/Docker.
- Improved collapsible section interactions and rendering.

## 1.2.7

**简体中文**

**主要更新**

- 新增分支管理：查看本地与远程分支，支持切换、新建、重命名和确认后删除已合并的本地分支。
- 新增手动同步：选择文件提交或提交并推送，支持 AI 文案、差异预览和确认后撤销；新文件支持添加到 Git 或忽略，自动提交可配置。

**优化与修复**

- 代码块支持折叠并记住状态，可交互组件默认折叠；参数组件支持直接运行代码。
- 侧栏新增定位当前文件、全部展开/折叠和 `.gitignore` 管理，简化新建与同步菜单；同步菜单可直达远程同步设置。
- AI 提交文案采用中英文 Conventional Commits 规范，支持自动填充和自定义。
- 立即同步、手动同步、历史记录和分支管理支持自定义快捷键，菜单同步显示当前绑定。
- 优化图片选中和菜单交互，修复异常高亮、闪烁、多余光标及英文文字截断。
  

**English**

**Major updates**

- Added branch management for local and remote branches, with switching, creation, renaming, and confirmed deletion of merged local branches.
- Added Manual sync with file selection, Commit only or Commit and push, AI messages, diff previews, and confirmed discard. New files can be added to Git or ignored; automatic committing is configurable.

**Improvements and fixes**

- Added persistent code block folding, with interactive components collapsed by default, and direct code execution from input components.
- Added Locate current file, Expand/Collapse all, and .gitignore management; simplified creation and sync menus, with direct access to remote sync settings.
- AI commit messages use Chinese and English Conventional Commits guidelines with automatic defaults and customization.
- Added customizable shortcuts for Sync now, Manual sync, History, and Branch manager, with current bindings shown in the menu.
- Improved image selection and menu interactions, fixing unwanted highlighting, flicker, stray carets, and truncated English labels.

## 1.2.6

**简体中文**

- 新增中英文界面，自动匹配系统语言并支持手动切换；README 支持中英文。

**English**

- Added Chinese and English interfaces with automatic language detection and manual switching, plus a bilingual README.

## 1.2.5
- JSON/YAML 格式化视图支持查找、匹配高亮和上下项跳转，支持自定义查找快捷键，保持只读
- 将 `@tauri-apps/cli` 升级并固定为 `2.12.0`，修复 AppImage 的 `.DirIcon` 符号链接问题，并取消启动时强制使用 X11 的限制
- 修复项目外文件查看历史时混入项目记录、导致内容对比错乱的问题
- SVG 支持图片、源码和分屏实时预览，默认以图片打开
- HTML 默认打开源码，按需加载预览，支持分屏、脚本和本地资源；加载时显示动画，可取消和重试
- JSON/YAML 支持只读格式化视图和源码编辑，提供可撤销的源码格式化

## 1.2.4
- 修复文件树中子文件缩进不明显的问题，统一同层文件与文件夹的图标和名称对齐
- 优化大目录渲染：文件树和文件夹内容列表每个目录默认显示 1000 项，点击“显示更多”逐次增加 1000 项，避免恢复展开大量文件的目录时卡死
- 优化：目录软链接、代码块遮挡、粘贴文件重名确认
- ⌘W / Ctrl+W 改为关闭当前标签页，不再关闭窗口导致应用退出；可在 设置 › 快捷键 中修改



## 1.2.3
- 优化高亮块内行内代码样式
- 优化AI 笔记助手文案
- 增加分页演示
- 优化运行代码块时子进程无法手动停止
- 优化AI笔记助手搜索时无法手动停止
- 优化加载项目时卡顿性能问题
- 图片与附件支持单击选中、双击编辑、源码按钮和分类图标；复制支持图片/文件及仅复制文本
  

## 1.2.2

- 查找和替换快捷键
- 修复 macOS 搜索框自动替换引号的问题
- 拖入图片和附件到编辑区自动插入引用
- 拖入文件到左侧列表自动拷贝到对应目录
- 修复 macOS 拖拽落点偏移的问题
- 优化附件引用，避免重复拷贝
- 优化文件关联，仅将 `.md` 和 `.markdown` 文件关联到 Idea Note，不再影响图片、脚本及其他文件的默认打开方式


## 1.2.1

- 修复行内加密内容过长时，解密后部分文字被裁切、无法完整显示的问题
- 修复 AI 笔记助手会话历史列表滚动时意外关闭的问题
- AI 笔记助手新增会话历史保留数量设置，默认保留 100 个会话，超过上限后自动清理最早记录


## 1.2.0

- 密码功能：可对markdown部分内容进行加密和解密
- 增加笔记演示功能
- 文件树复制/删除支持多选


## 1.1.2
- Windows 新增内置 Batch/CMD 代码块运行器，支持 `bat`、`cmd` 和 `batch` 围栏标识


## 1.1.1
- markdown代码块新玩法：增加可交互组件
- AI 笔记助手学会写可交互组件：新增 `component_guide` 工具，让模型现查组件规范和本机可用运行器后再动手


## 1.1.0
- 修复 macOS 下界面缩放不为 100% 时左侧文件列表滚动条消失的问题
- 可直接在markdown中 **执行代码块**


## 1.0.10
- 修复旧版 macOS 系统 WebView 不支持 `color-mix()` 时，高亮块背景色不显示的问题；实时预览和 PDF 自定义高亮色均改用兼容的 RGBA 背景色



## 1.0.9
- 修复正式包访问 Ollama 等 AI 服务（含远程反向代理）时因 Origin 校验返回 403 的问题
- 优化 AI 同步提交文案，生成失败时中止同步并提示错误，不再使用默认时间戳兜底
- AI 笔记助手新增默认思考级别，选择后不向模型服务发送思考级别参数
- 增加字体粗细程度设置
- 图片可设置大小
- 表格支持右键新增、删除行列，工具栏格式可作用于当前单元格
- 修复搜索命中表格内容时，实时预览中的单元格未显示高亮的问题
- 图片和附件默认保存到工程根目录下的 `assets/images` 和 `assets/files`
- 修复实时预览中点击表格、公式、mermaid 图表或 HTML 块前后，编辑器滚动位置突然跳动的问题
- 文件夹默认保持收起，并按项目记住上次的展开状态
- 表格右键菜单增加剪切、复制、粘贴和列对齐操作
- 修复文件内容全部撤销后仍显示未保存状态的问题
- 新建空白页增加 `⌘/Ctrl+N` 快捷键
- 新增高亮块，默认使用蓝色，提供快捷预设、扩展色板和自定义颜色，支持工具栏插入、实时预览和 PDF 导出；高亮块与正文左侧对齐且不显示左边框
- 引用块内按回车时自动插入空白引用行，避免新段落被软换行合并，并在实时预览中显示为紧凑的段落间距
- 修复回退删除空白引用标记时残留空行的问题
- 高亮块标记与正文之间增加空白引用行，使不支持该扩展的 Markdown 编辑器也能分段显示；继续兼容已有高亮块语法
- AI 笔记助手增加高亮块编辑规范，可正确创建、修改和保留颜色及引用结构
- 修复笔记模式下卡片摘要显示为乱码的问题：超过 4KB 的笔记在预读边界切断汉字时会被误判为旧编码
- Markdown 源码模式按「显示行号」设置显示行号，实时预览和阅读模式仍不显示


## 1.0.8
- 优化标题下一行光标问题
- AI模型增加二级菜单选择模型
- 增加无需 API Key 的本地 AI 固定问答测试服务
- 修复自定义 HTTP/HTTPS AI 服务地址被 Tauri 权限拦截的问题，支持任意主机和端口


## 1.0.7
- 修复列表内使用公式缩进问题
- 增加文字颜色和背景色
- markdown工具栏快捷键
  



## 1.0.6

- 修复独立图片行的宽度与自适应布局
- 兼容未声明宽高、仅包含 `viewBox` 的 SVG 图片

## 1.0.5

- 代码块行号对齐优化
- 会话历史字体大小调整


## 1.0.4
- mermaid图表缩放和平移
- 优化链接插入内容


## 1.0.3
- 修复git同步问题

## 1.0.2
- 远程同步支持 HTTPS 仓库账号与访问令牌凭据登录
- 优化AI提交文案




## 1.0.1
- 修复链接问题
- 优化图片链接

## 1.0.0
- 第一个版本
