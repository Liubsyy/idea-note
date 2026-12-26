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

### iOS 模拟器

只能在 macOS 上运行，需要先准备：

- [Xcode](https://developer.apple.com/xcode/)，以及 iOS 模拟器：`xcodebuild -downloadPlatform iOS`（约 9 GB）
- [XcodeGen](https://github.com/yonaskolb/XcodeGen)、CocoaPods 和 libimobiledevice：`brew install xcodegen cocoapods libimobiledevice`

首次运行先生成 iOS 工程。工程在 `src-tauri/gen/apple`，不提交到 git，换电脑要重新生成：

```bash
npm run tauri ios init
```

Intel Mac 还要多做一步，否则启动时会报 `Signing for "idea-note-mobile_iOS" requires a development team`：在 `src-tauri/gen/apple/project.yml` 的 `ARCHS:` 下面加一行，缩进和它对齐，然后在该目录里运行 `xcodegen`。加上后这份工程只能用于模拟器，要在真机上运行时去掉。

```yaml
SUPPORTED_PLATFORMS: iphonesimulator
```

启动，名称换成 `xcrun simctl list devices available` 里列出的任意一台：

```bash
npm run tauri ios dev "iPhone 16e"
```

- 和 `npm run tauri:dev` 共用 1450 端口，不能同时运行。
- 第一次打开可能白屏一两分钟，是系统在编译图形着色器；之后仍是白屏就重启应用。
- 没有连接真机时，Tauri 会尝试用 Homebrew 安装 `ios-deploy`。它只用于真机，装不上也不影响模拟器。
- Homebrew 不再为 Intel Mac 提供预编译包，上面三个工具要从源码编译，很慢。XcodeGen 可以直接下载[官方发布包](https://github.com/yonaskolb/XcodeGen/releases)安装；另外两个在模拟器里用不到，但 `ios init` 会检查 `pod` 和 `idevicesyslog` 命令是否存在。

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
