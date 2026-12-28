# Idea Note 移动端

Idea Note 的 iOS 和 Android 应用，使用 Tauri 2 + React 开发。笔记是本地的 Markdown 文件，没有网络也能查看和编辑。

## 功能

- 按目录浏览笔记，支持多个笔记本
- 用 Git 和电脑版同步，支持克隆、关联远程仓库和处理冲突
- 用 GitHub 或 Gitee 登录后直接选仓库，要先[注册应用](auth-service/README.md)；用 Gitee 还要部署登录服务
- 所见即所得的 Markdown 编辑，支持表格、公式、Mermaid 图表、折叠块等
- 直接运行笔记里的 JavaScript 和 Python 代码块，不需要联网
- 用自己的模型服务和密钥，让 AI 助手查找、总结和修改笔记，改动先预览再写入
- 把笔记、文件夹或整个笔记本发布成只读链接，要先部署[分享服务](../share-service/README.md)，和电脑版共用
- 笔记内容加密，iPhone 上可以用面容或指纹解锁
- 应用锁：iPhone 上可以设置打开应用时需要面容或指纹，和加密内容分开设置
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

需要 macOS 和 [Xcode](https://developer.apple.com/xcode/)，先安装模拟器和工具：

```bash
xcodebuild -downloadPlatform iOS
brew install xcodegen cocoapods libimobiledevice
```

首次运行先生成 iOS 工程，并换上应用图标：

```bash
npm run tauri ios init
cp src-tauri/icons/ios/*.png src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset/
```

再改 `src-tauri/gen/apple/project.yml`（缩进和相邻行对齐），然后在该目录运行 `xcodegen`：

- 在 `- sdk: UIKit.framework` 下面加两行：`- sdk: libz.tbd` 和 `- sdk: libiconv.tbd`。同步功能要用，不加会链接失败；运行过 `npm run iphone` 的话已自动加好。
- Intel Mac 还要在 `ARCHS:` 下面加一行 `SUPPORTED_PLATFORMS: iphonesimulator`。

启动：

```bash
npm run tauri ios dev "iPhone 16e"
```

### 安装到 iPhone（正式版）

工具和上一节相同，另外做一次准备：

- 在 Xcode → Settings → Accounts 登录 Apple ID，点 Manage Certificates → `+` → Apple Development 创建证书。免费账号也可以。
- 用数据线连上 iPhone 并点“信任”，在 Xcode → Window → Devices and Simulators 里能看到它。
- 在 iPhone 的“设置 → 隐私与安全性”里打开“开发者模式”。

之后每次安装或更新，插上手机并解锁，运行：

```bash
npm run iphone
```

它会自动识别团队和手机，打包正式版并覆盖安装。第一次安装后，在 iPhone 的“设置 → 通用 → VPN 与设备管理”里信任自己的证书才能打开。

- 免费账号的签名 7 天后过期，过期后应用打不开，笔记还在。再运行一次就恢复。
- 不要先删除应用再装：笔记只存在手机里，删除应用会一起删掉。
- 连着多台手机时，用 `IPHONE="手机名称" npm run iphone` 指定。
- 不能和模拟器调试同时运行。
- 手机连上后反复断开、“信任”弹窗一闪而过时，运行 `sudo killall -STOP -c usbd` 后重新插线。用完运行 `sudo killall -CONT -c usbd` 恢复，重启 Mac 也会恢复。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm test` | 运行前端测试 |
| `cargo test --lib` | 运行后端测试，在 `src-tauri/` 目录里执行 |
| `cargo test --lib real_ -- --ignored` | 需要联网的 HTTPS 测试，在 `src-tauri/` 目录里执行 |
| `npm run build` | 类型检查并打包前端 |
| `npm run iphone` | 打包正式版并安装到 iPhone |

## 目录结构

| 目录 | 内容 |
| --- | --- |
| `src/screens/`、`src/components/shell/` | 应用界面 |
| `src/components/Editor/`、`src/lib/`、`src/renderer/` | Markdown 编辑器和渲染 |
| `src-tauri/` | Rust 后端 |
| `auth-service/` | GitHub 和 Gitee 登录服务，单独部署 |
| `samples/` | 示例笔记 |
| `tests/` | 前端测试 |

## 第三方组件

运行 Python 用的是 [Pyodide](https://github.com/pyodide/pyodide)，未做修改，许可证为 MPL-2.0。
