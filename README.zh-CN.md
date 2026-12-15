<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-horizontal-dark.svg">
    <img src="./assets/lockup-horizontal.svg" alt="Kettu" width="280">
  </picture>
  <br>
  Plugins 官方插件库
</h1>

<p>
  <a href="#官方插件"><img src="https://img.shields.io/badge/%E5%AE%98%E6%96%B9%E6%8F%92%E4%BB%B6-14%20%E6%AC%BE-fa5615?style=flat-square&labelColor=3f3f46" alt="14 款官方插件"></a>
  <a href="#开发新插件"><img src="https://img.shields.io/badge/%E8%BF%90%E8%A1%8C%E6%97%B6-QuickJS%20Wasm%20%E6%B2%99%E7%AE%B1-0f766e?style=flat-square&labelColor=3f3f46" alt="QuickJS Wasm 沙箱"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/KettuAI/plugins?label=%E8%AE%B8%E5%8F%AF%E8%AF%81&style=flat-square&labelColor=3f3f46&color=71717a" alt="MIT 许可证"></a>
</p>

<h3>装一次，所有编码 Agent 通用。</h3>

<p>
  发布于 <b>Kettu Marketplace</b>（<code>@kettu-labs</code>）的官方沙箱插件源码 ——<br>
  覆盖消息通知、Issue 提及、Agent 工具、会话侧边面板与 Bot 外部渠道。
</p>

<p>
  <a href="#官方插件"><b>浏览插件</b></a> ·
  <a href="#开发新插件">开发插件</a> ·
  <a href="https://github.com/KettuAI/Kettu">桌面端</a> ·
  <a href="https://www.kettu.sh/zh-CN/">官网</a> ·
  <a href="https://www.kettu.sh/zh-CN/docs/">文档</a> ·
  <a href="https://kettu.sh/discord">Discord</a> ·
  <a href="https://t.me/KettuAI">Telegram 群</a> ·
  <a href="https://www.kettu.sh/zh-CN/community/">交流群</a> ·
  <a href="./README.md">English</a>
</p>

</div>

本仓库存放 [Kettu](https://github.com/KettuAI/Kettu) 的官方插件。一个插件就是一个独立目录，把外部服务接入 Kettu：推送审批通知到手机或群聊、在对话中直接引用 Issue、为 Agent 提供工具、在会话旁展示面板，或接入双向 Bot 渠道。安装一次，即可赋能你使用的全部编码 Agent。

这些插件以 `@kettu-labs` 身份发布在 Kettu Marketplace 中，可在 Kettu 的 **Marketplace › Discover › Plugins** 中一键安装，并在 **Marketplace › Installed › Plugins** 统一管理。所有插件运行在独立的 WebAssembly 沙箱中，安装前会明确列出所需权限与可访问域名；更新时如申请更多权限，会再次征求你的同意。

<a id="官方插件"></a>

## 官方插件

| 插件                                      | 分类          | 功能说明                                                                         |
| :---------------------------------------- | :------------ | :------------------------------------------------------------------------------- |
| [ntfy](ntfy/README.md)                    | Notifications | 将选定的 Kettu 通知推送到 ntfy.sh 主题，并支持在通知按钮上直接允许或拒绝权限请求 |
| [Feishu / Lark](feishu/README.md)         | Notifications | 通过飞书 / Lark 自定义机器人将通知发送为卡片消息，支持签名校验                   |
| [GitHub Issues](github/README.md)         | Development   | 在对话中提及 GitHub Issue/PR、查看引用卡片、在侧边栏浏览开放 Issue，并为 Bot 与智能体提供结构化分诊工具 |
| [Linear](linear/README.md)                | Development   | 在对话中提及 Linear Issue、查看引用卡片，并让 Agent 搜索、阅读、创建和评论 Issue |
| [Sentry](sentry/README.md)                | Development   | 在对话中提及 Sentry 问题，让 Agent 检索与处理异常，并在会话旁浏览未解决事件      |
| [Telegram Bot](telegram-bot/README.md)    | Bots          | 通过长轮询接入 Kettu Bots 双向 Telegram 渠道，无需公网 Webhook 或云端转发        |
| [Feishu / Lark Bot](feishu-bot/README.md) | Bots          | 通过飞书 / Lark 官方 WebSocket 长连接与交互卡片 2.0 接入 Kettu Bots 双向渠道     |
| [Discord Bot](discord-bot/README.md)      | Bots          | 通过本机直连 Discord 官方 Gateway 长连接接入 Kettu Bots 双向渠道，无需公网回调或云端中转 |
| [GitHub Bot](github-bot/README.md)        | Bots          | 双模式 GitHub Bot 渠道：支持 Kettu Cloud Connector（`@kettu-bots` 实时推送）与本机 PAT 直连条件轮询 |
| [Custom Bridge](custom-bridge/README.md)  | Bots          | 使用 `network.custom` 权限连接任意自托管 HTTP/WebSocket 网关的 Bot 渠道参考实现  |
| [S3 Cloud Sync](sync-s3/README.md)        | Productivity  | 基于 AWS S3、Cloudflare R2、MinIO、阿里云 OSS、腾讯云 COS 等 S3 兼容存储的零知识端到端加密云同步后端 |
| [WebDAV Cloud Sync](sync-webdav/README.md) | Productivity | 基于坚果云、Nextcloud、Alist / OpenList、群晖 NAS 等 WebDAV 服务的扁平零知识端到端加密云同步后端 |
| [Mem0 记忆](memory-mem0/README.md)        | Productivity  | 基于 Mem0 Cloud 或自托管 Mem0 服务的可插拔跨应用语义记忆后端，支持全局、项目与 Bot 层隔离 |
| [反向远程工作区](remote-workspace/README.md) | Development   | 让远端电脑（如 Mac Mini）上的 Claude Code 经 Kettu 中继或直连，以端到端加密双向同步与受控本地命令桥开发本机项目 |

## 官方原生插件（Tier 3）

Tier 3 原生插件为经 Ed25519 签名验证的独立平台二进制，通过独立发版频道在 Kettu 内按需安装与管理：

| 插件                                       | 支持平台        | 功能说明                                                                                           |
| :----------------------------------------- | :-------------- | :------------------------------------------------------------------------------------------------- |
| [灵动岛](dynamic-island/README.md)          | macOS           | 基于原生 Swift 的刘海屏 / 药丸屏顶部 HUD，实时展示会话进度、卡住提醒、套餐额度与交互式审批卡       |
| [远程桌面](remote-desktop/README.md)        | macOS、Windows  | 低延迟硬件 H.264 屏幕串流（`ScreenCaptureKit` + `VideoToolbox` / `DXGI`）、四档自适应码率与原生键鼠/中文输入注入 |

<a id="开发新插件"></a>

## 开发新插件

1. 在仓库根目录创建小写命名的插件文件夹，内含 `plugin.json` 与简短的纯文本 `README.md`（商店详情页按纯文本渲染，插件目录内的 README 请不要使用 Markdown 语法）。
2. 在 `plugin.json` 中遵循 Agent Plugins 规范，并在 `extensions["sh.kettu"]` 下声明 `format: 1`、`category`（`bots` / `development` / `notifications` 等）、入口脚本（`./sh.kettu/main.js`）、`api: 1`、配置项、工具、面板、通知渠道、`botChannels` 与最小权限集（`network:` 仅填写必要域名），所有标题与描述均需同时提供 `en` 与 `zh-CN`。
3. 在单个 JavaScript 文件中通过全局 `kettu` 对象编写逻辑，文件顶部添加 `// @ts-check`。脚本运行在 QuickJS WebAssembly 沙箱中，无本地文件、Shell 与任意网络访问权限，也没有 `URL`、`TextEncoder`、`btoa`、`crypto` 等全局对象（生成随机令牌请调用 `kettu.call('random.bytes', length)`）。
4. 运行 `npm run typecheck` 核对类型定义；`types/index.d.ts` 同步自 Kettu 主仓库的 [`packages/plugin-api/index.d.ts`](https://github.com/KettuAI/Kettu/tree/main/packages/plugin-api)（MIT 许可）。
5. 在 `test/` 下使用 `node:test` 配合假 `kettu` 测试框架编写单测，运行 `npm test` 验证。
6. 在 Kettu 应用内验证：让 Agent 对目录运行 `marketplace_check`，或通过 **Marketplace › Installed › Plugins › Add plugin** 从本地文件夹加载试跑。
7. 提交 Pull Request。

## 开源生态

| 仓库                                                            | 说明                                                                 |
| :-------------------------------------------------------------- | :------------------------------------------------------------------- |
| [**KettuAI/Kettu**](https://github.com/KettuAI/Kettu)           | 桌面工作台（macOS、Windows、Linux）、服务端无头 Daemon 与 Web 客户端 |
| [**KettuAI/ios**](https://github.com/KettuAI/ios)               | 原生 SwiftUI iPhone & iPad 应用（iOS 18+）                           |
| [**KettuAI/android**](https://github.com/KettuAI/android)       | 原生 Kotlin & Jetpack Compose Android 应用（Android 8.0+）           |
| [**KettuAI/relay**](https://github.com/KettuAI/relay)           | 轻量级 Go 自建中继服务（`kettu-relay`），用于端到端加密远程连接      |
| [**KettuAI/plugins**](https://github.com/KettuAI/plugins)       | 发布于 Kettu Marketplace（`@kettu-labs`）的官方沙箱插件 —— _本仓库_  |
| [**KettuAI/workflows**](https://github.com/KettuAI/workflows)   | 发布于 Kettu Marketplace 的官方多 Agent 工作流模板                   |
| [**KettuAI/themes**](https://github.com/KettuAI/themes)         | 官方与社区配色主题库                                                 |

## 社区与参与贡献

- **问题与投稿**：欢迎用任意语言提交 [Issue](https://github.com/KettuAI/plugins/issues/new) 或 Pull Request。
- **用户交流群**：加入 [Discord（`kettu.sh/discord`）](https://kettu.sh/discord)、[Telegram 群（`@KettuAI`）](https://t.me/KettuAI)，或访问 [kettu.sh/zh-CN/community](https://www.kettu.sh/zh-CN/community/) 获取最新微信交流群二维码。

## 许可证

采用 [MIT](./LICENSE) 开源许可。
