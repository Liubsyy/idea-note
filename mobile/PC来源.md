# 从电脑版拷贝的代码

移动端和电脑版是两套代码，各自维护。编辑器和部分后端是从电脑版拷贝过来的：

- 提交：`e197425`
- `src/renderer/` 来自 `share-service/renderer/`
- `src/` 里的同名文件来自电脑版 `src/`，`src-tauri/src/` 同理

`npm run compare:pc` 列出哪些文件原样、哪些改过，并检查电脑版的编辑命令在移动端是否都有入口。
加 `-- --diff` 看具体改动，加 `-- HEAD` 看电脑版后来的变化。
