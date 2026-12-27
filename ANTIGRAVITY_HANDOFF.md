# Quovia 开发交接 · Antigravity

**接手起点（2026-11-20）**：在 Antigravity 打开整个 `D:\Projects\DK`，不要只打开 `web/`。这是一个用个人 DeepSeek API Key 的 Android 聊天客户端：React 页面打包进 APK，Java WebView 提供设备能力，请求直连 DeepSeek，没有需要一起启动的业务后端。

本次交接前工作区干净，本地 `main` 与本地记录的 `origin/main` 都指向 `14f039c`。源码和本机 APK 均为 **0.1.7 / versionCode 8**；未核对线上 Release。交接没有指定下一项功能，不要把下文的验收建议当成已批准的版本需求。

## 第一轮：先跑起来

以下命令均在仓库根目录的 PowerShell 执行。先运行 `git status --short --branch` 和 `git log -1 --oneline`；若基线已前移，保留现有改动，以当前源码为准。

| 要做什么 | 命令 | 成功标志 |
| --- | --- | --- |
| 在新机器安装前端依赖 | `npm.cmd --prefix web ci` | 使用 `web/package-lock.json` 安装；已有可用依赖时不必重装 |
| 开发网页界面，不需要 Android SDK 或签名 | `npm.cmd --prefix web run dev` | 打开 `http://127.0.0.1:8090` 看到 Quovia；未配置 Key 时显示设置 |
| 检查类型和 lint | `npm.cmd --prefix web run type`，再运行 `npm.cmd --prefix web run lint` | 两条命令均以 0 退出；完整构建脚本不会代跑这两项 |
| 测试浏览器录音逻辑，不用麦克风或 Key | `node --test scripts/test-recorder.mjs` | 6 项用例通过（本机用 Node 24） |
| 验证打包后的网页 | `node scripts/build-web.mjs`，再运行 `node scripts/preview.mjs` | 服务读取 `web/dist`；与开发服务器同用 8090，先停掉前者或换端口 |

项目要求 Node.js 22.12+（含 npm）。**本机 `node` 可用，但当前 shell 的 PATH 找不到 `npm.cmd`**；上表中的 `npm.cmd` 可替换为 `node ./.tooling/package/bin/npm-cli.js`，例如 `node ./.tooling/package/bin/npm-cli.js --prefix web run dev`。换机器后不要依赖 `.tooling/` 存在。

## 从需求找到源码

| 需求 | 先读哪里 | 改动时要守住的行为 |
| --- | --- | --- |
| 首页、设置、启动和页面动效 | `web/src/app/App.tsx`、`web/src/app/jianliao.css`、`web/src/components/session/`、`web/src/components/settings/` | 检查窄屏、深浅主题、系统减少动态效果和 Android 返回；文案同步 `web/src/i18n/zh.ts` 与 `en.ts` |
| 流式聊天、搜索、附件 | `web/src/services/chat/store.ts`、`web/src/services/api/client.ts`、`web/src/services/api/sse.ts`、`web/src/services/attachments.ts` | 修改发送路径时回归多轮上下文、停止生成及附件请求，不用真实 Key 做默认测试 |
| 项目、会话与历史备份 | `web/src/components/sider/Projects.tsx`、`web/src/services/chat/store.ts`（`projectContext`）、`db.ts`（`deleteProject`）、`history/README.md`（均在 `services/chat/` 下的后两项） | 普通聊天不带项目记忆。项目聊天读取项目备注及同项目最近最多四个其他对话各两轮文字摘录。删除项目不能误删其他会话仍引用的附件；改数据结构时验证旧 ZIP 导入 |
| 语音与原生桥接 | `web/src/components/chatInput/useVoiceInput.ts`、`web/src/services/speech/nativeRecorder.ts`、`web/src/app/android.ts`；Java 侧 `MainActivity.java`、`NativeAudioRecorder.java` | Android 用应用内录音，松手后转写到可编辑草稿，不自动发送。浏览器录音回退与原生录音是两条路径 |
| 应用内更新 | Java 侧 `AppUpdater.java`、`UpdateTransfer.java`、`UpdateInfo.java`；根目录 `update.properties`、`scripts/prepare-release.mjs` | 更新请求不带用户 Key；不要绕过大小、哈希、包名、版本或签名检查 |

Java 文件均在 `app/src/main/java/com/dklabs/deepseeklite/`。`MainActivity` 从私有 HTTPS origin 加载本地页面，并向它注入 `AndroidBridge`。会话存在 WebView 的 IndexedDB，Android 的 Key 用 Keystore 加密保存；不要随意换 origin、放宽桥接页面限制，或把真实 Key 写进日志、测试和浏览器预览。

**最近两次改动**：`3f4db5a`（0.1.6）引入项目聊天、项目记忆与原生录音；`14f039c`（0.1.7）增加项目删除确认、页面与侧栏过渡、启动动画。需要理解设计意图时先看 `git show --stat 14f039c` 和 [双语版本记录](release-history.json)，再定位受影响文件。

## Android 构建与发布边界

1. 准备 JDK 17、Android SDK platform 35、build-tools 34.0.0。在新机器配置 `local.properties` 的 `sdk.dir`；另设 `ANDROID_HOME` 指向 SDK，供 APK 校验脚本找到工具。最低支持 Android 8.0（API 26），WebView 需 Chromium 105+。
2. 原预览签名在 `.signing/jianliao-preview.keystore`，不在 Git。缺失时由持有人通过安全渠道恢复；不要新建替代、修改 `signing-certificate.sha256` 或让用户卸载旧版。品牌名是 Quovia，但已有安装的 `applicationId` 是 `com.dklabs.jianliao`，不是 Java namespace `com.dklabs.deepseeklite`。
3. 运行 `.\scripts\build.ps1`：重建网页资源、运行 Android 单测、组装 debug APK、执行 Android lint，再校验 APK。产物为 `artifacts/jianliao-<版本>-preview.apk`。`app/src/main/assets/` 是构建脚本**整目录替换**的生成物，不要手改；只有网页资源和版本均未变时才用 `-SkipWeb`。即使跳过网页，末步 APK 校验仍需要 `web/node_modules` 中的 `fflate`。
4. 只有用户要求出新版本时才递增 `version.properties`，并在 `release-history.json` 首项补中英文记录。`web/package.json` 的 `0.1.0` 不是应用版本。准备 Release 附件的命令是 `node scripts/prepare-release.mjs --repo jinc3476-gif/cj-s-ds`，输出在 `artifacts/releases/<版本>-<versionCode>/`。这不会上传；打 tag、推送、公开发布前另行确认，详见 [更新与发布手册](UPDATES.md)。

## 验证记录与下一步

| 证据 | 此次交接结论 |
| --- | --- |
| 本次实跑，Node 24.22.3 | TypeScript 通过；前端 lint 为 0 错误、0 警告；录音逻辑单测 6/6 通过 |
| 本次实跑，现有本地 APK | `node scripts/prepare-release.mjs --verify-only` 通过，确认包名、原证书及内嵌网页版本。APK 为 0.1.7（8），SHA-256 为 `9249618c2ba47e35311881b3ce3688823ed1cf5262f379d6b2fa7fa884b04625`。这是对已有文件的校验，不是一次全新构建 |
| 仓库已有、本次未重跑 | Android 单测、组包和 lint 走 `build.ps1`。浏览器模拟回归先运行 `node scripts/build-web.mjs`，再按改动运行 `node scripts/test-ui.mjs`、`node scripts/test-settings.mjs` 或 `node scripts/test-voice.mjs`。它们自启预览，需要脚本可解析的 Playwright 与 Chromium；必要时指定 `PLAYWRIGHT_MODULE`（模块入口文件）和 `CHROME_PATH`（浏览器可执行文件） |
| 本次未确认 | 真机覆盖升级后的 Key、历史与项目保留情况，系统文件选择和 ZIP 恢复，真机录音权限及切后台释放，真实 DeepSeek 服务和线上更新链路。模拟桥接通过不能替代这些结果 |

若尚未收到新需求，最有价值的下一步是用**测试设备和非敏感数据**做一次升级回归：在旧版创建普通聊天和项目聊天，导出 ZIP，保留旧版直接覆盖安装；确认聊天与 Key 仍可用，再删除测试项目，检查普通聊天及共享附件仍可打开。记录设备、Android/WebView 版本、起止 APK 版本和失败步骤。真实 Key 由用户在设备内自行输入，不粘贴到 Agent 对话。

产品使用说明见 [README](README.md)；上游版本、许可与归属见 [UPSTREAM.md](UPSTREAM.md)。本机 `artifacts/`、`.tooling/`、`local.properties` 和私钥不是交接附件。
