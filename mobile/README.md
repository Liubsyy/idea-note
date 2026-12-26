# Idea Note 移动端

Idea Note 的 iOS 和 Android 应用，使用 Tauri 2 + React 开发。笔记是本地的 Markdown 文件，没有网络也能查看和编辑。

## 功能

- 按目录浏览笔记，支持多个笔记本
- 所见即所得的 Markdown 编辑，支持表格、公式、Mermaid 图表、折叠块等
- 笔记内容加密
- 全文搜索
- 浅色和深色外观

## 调试启动

需要先安装 [Node.js](https://nodejs.org/) 和 [Rust](https://www.rust-lang.org/tools/install)。以下命令都在 `mobile/` 目录里运行。

安装依赖：

```bash
npm install
```

启动：

```bash
npm run tauri:dev
```

启动后会打开一个手机大小的窗口，修改界面代码会自动刷新。首次启动需要编译，时间较长。

调试时会自动创建一个“示例笔记本”，内容来自 `samples/`。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm test` | 运行前端测试 |
| `cargo test --lib` | 运行后端测试，在 `src-tauri/` 目录里执行 |
| `npm run build` | 类型检查并打包前端 |

## 目录结构

| 目录 | 内容 |
| --- | --- |
| `src/screens/`、`src/components/shell/` | 应用界面 |
| `src/components/Editor/`、`src/lib/`、`src/renderer/` | Markdown 编辑器和渲染 |
| `src-tauri/` | Rust 后端 |
| `samples/` | 示例笔记 |
| `tests/` | 前端测试 |
