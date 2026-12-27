# cj-s-ds · Quovia Android 预览版 0.2.0

使用个人 DeepSeek API Key 的独立 Android 客户端。以官方开源 chat-demo 0.1.1 为基础，采用 Quovia 名称、彩虹折线图标、8 套双极高端主题与原生级交互体验。

继续开发请先读 [Antigravity 开发交接](ANTIGRAVITY_HANDOFF.md)：包含接手基线、启动命令、源码入口、验证记录和真机待验事项。

## 安装与使用

1. 从 GitHub Releases 下载 `jianliao-0.2.0-11.apk`，在手机上打开。已安装旧版时直接覆盖安装。0.1.2 及以上版本也可以在 App 内检查更新。
2. 如果系统提示，允许当前文件管理器“安装未知应用”，然后安装。
3. 首次打开，在设置中输入自己的 DeepSeek API Key，点击“确定”。应用调用官方 /models 接口校验，通过后保存。
4. 返回聊天页即可输入消息。按住麦克风说话（上滑取消），松手后可以修改识别文字再发送。右上角铃铛可查看完整版本记录，左上角菜单或右滑内容区可打开历史会话、项目与设置。

支持 Android 8.0 及以上，需要较新的 Android System WebView / Chrome（Chromium 105+）。这是 debug 签名的侧载预览包，支持从旧版直接覆盖升级。

## 已实现

- **核心对话与 60fps 体验**：官方 API 直连、Key 校验、DeepSeek Flash / V4 Pro 模型切换、增量块级 60fps 流式生成、深度思考自动折叠、停止/继续生成、引用追问、分叉新对话、树形多版本分支、Markdown / 代码（不切词折行、换行切换、长代码折叠）/ KaTeX 公式 / Mermaid 图表。
- **永不中断与原生融合**：横竖屏旋转、切主题与分屏零中断；切后台/锁屏前台服务保活与生成完成通知；草稿本地持久化、渲染进程崩溃自愈与消息级 `ErrorBoundary`；统一 Android 返回键层级栈与双按退出保护；推拉联动侧滑手势与实时状态条（tok/s、缓存命中、上下文环、余额）。
- **媒体查看与交互式 Artifacts**：仿 DeepSeek/Gemini 底部快捷附件抽屉（免权限相册、拍照、文件、剪贴板图片与智能压缩）；应用内全屏图片 Lightbox（双指缩放、多图滑动、一键存相册）、代码阅读器、Android 原生 `PdfRenderer` 翻页看 PDF；安全沙盒隔离的 HTML/SVG/Mermaid 实时预览与高清导出。
- **Agent 级项目工作台**：支持项目专属指令（叠加/覆盖全局）、项目记忆与最多 20 份长期知识库文件，分层前缀挂载最大化 DeepSeek KV Cache 命中率。
- **8 套精选双极高端主题**：纯净经典、暖纸书卷（Claude 风）、极简曜石（Linear 风）、AMOLED 纯黑极夜、Catppuccin、Rosé Pine、Nord Frost、Tokyo Night，支持 Fluent 轻毛玻璃、紧凑密度与 Android 状态栏/导航栏精确 Hex 同色同步。
- **存储清理、极速搜索与无损备份**：本机 IndexedDB 容量透视与 DeepSeek 云端文件一键清理中心；IndexedDB 全文搜索索引化（支持正文/思考/附件筛选）与对话内 `1 / N` 查找条；192KB 分片流式导出防 OOM、书本级矢量 PDF 导出、无损 ZIP 备份与「合并导入 / 覆盖导入」双模式。
- **安全与应用内更新**：API Key 使用 Android Keystore `AES-GCM` 加密保存，关闭系统备份与迁移；接入 GitHub Releases 自动检查更新，安装前校验 SHA-256、包名、版本与签名一致性。

API Key 是连接凭据，本应用不创建单独账号。聊天与文件会直接发送给 DeepSeek。Android 版由应用进程直接录音，不调用手机的语音助手；结束录音后通过用户的 Key 提交给 DeepSeek 转写。计费和可用性取决于对应服务。

工作版侧栏可创建项目，编辑名称和专属记忆。在项目里选择「新建项目对话」，请求会参考项目备注以及同项目最近最多四个其他对话各两轮的文字摘录。普通「开启新对话」不读取项目记忆。项目与会话归属随历史 ZIP 一起备份。

## 验证范围

- 已通过 TypeScript、前端 lint、生产构建、Android 编译及 Android lint（0 错误；仍有 WebView 启用 JavaScript 的提示）。
- 自动化测试覆盖更新元数据、下载校验、语音状态、设置导航和聊天回归。浏览器原生桥接使用模拟对象。
- scripts/test-ui.mjs 使用合成 Key 和模拟官方响应，检查更新入口、Key 校验、多轮聊天、搜索声明、历史恢复、文件上传、停止生成、导出、窄屏及深色界面。
- 未使用真实付费 Key 验证线上生成、搜索、文件解析与语音服务；没有连接手机，尚未完成真机安装、录音、系统文件选择和导出测试。
- 浏览器预览使用普通网页存储 Key；Android APK 才使用 Keystore。浏览器测试中的桥接为合成替身，不是原生加密测试。

## 重新构建

需要 Node.js 22.12+（含 npm）、JDK 17 和 Android SDK（platform 35、build-tools 34.0.0）。复制到其他电脑后，用 Android Studio 打开工程配置 SDK，或在 local.properties 设置 sdk.dir。另需单独安全迁移 .signing/jianliao-preview.keystore；源码压缩包不包含签名文件，缺少原签名时构建会停止。

在 PowerShell 运行：

    ./scripts/build.ps1

已包含编译后的前端资源，只重编译 Android 可运行：

    ./scripts/build.ps1 -SkipWeb

预览网页：

    node scripts/preview.mjs

然后打开 http://127.0.0.1:8090。网页保存的 Key 不使用 Android Keystore。

## 来源与许可

见 UPSTREAM.md 与 web/LICENSE。上游 MIT 许可和第三方依赖许可随 APK 一并打包，在“设置 → 使用说明与隐私”可查看。保留许可归属，界面不使用 DeepSeek 鲸鱼或官方品牌图标。DeepSeek 名称仅用于说明实际 API 提供商。

工程通过官方源码压缩包导入，完整应用源码托管于 https://github.com/jinc3476-gif/cj-s-ds。
