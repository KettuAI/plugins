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
  <a href="#官方插件"><img src="https://img.shields.io/badge/%E5%AE%98%E6%96%B9%E6%8F%92%E4%BB%B6-45%20%E6%AC%BE-fa5615?style=flat-square&labelColor=3f3f46" alt="45 款官方插件（43 款 Tier 2 + 2 款 Tier 3）"></a>
  <a href="#开发新插件"><img src="https://img.shields.io/badge/%E8%BF%90%E8%A1%8C%E6%97%B6-QuickJS%20Wasm%20%2B%20Native-0f766e?style=flat-square&labelColor=3f3f46" alt="QuickJS Wasm 沙箱与 Tier 3 原生扩展"></a>
  <a href="#许可证"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-MIT%20%2F%20AGPL--3.0-71717a?style=flat-square&labelColor=3f3f46" alt="双许可：MIT（Tier 2）/ AGPL-3.0（Tier 3）"></a>
</p>

<h3>装一次，所有编码 Agent 通用。</h3>

<p>
  发布于 <b>Kettu Marketplace</b>（<code>@kettu-labs</code>）的官方插件源码 ——<br>
  覆盖消息通知、Issue 提及、Agent 工具、Bot 外部渠道、待办看板、文件查看器、加密云同步、语义记忆、反向远程工作区与 Tier 3 原生扩展。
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

这些插件以 `@kettu-labs` 身份发布在 Kettu Marketplace 中。其中推送通知、Gitee、自动拉取、系统监控、SQLite 查看器、Notebook 查看器、Docker、多模型对比、优化提示词、数据库、模型目录、服务状态、JSON 与日志查看器、翻译、常用提示词、依赖检查、稍后发送、Jira、工作日报、工具箱、HTTP 请求、GitLab、笔记、待办看板、预算提醒、朗读、Excalidraw 白板和额度状态栏由 `@amigoer` 发布，在市场里显示为社区插件；它们同样由 Kettu 团队维护，源码都在本仓库。所有插件都可在 Kettu 的 **Marketplace › Discover › Plugins** 中一键安装，并在 **Marketplace › Installed › Plugins** 统一管理。所有插件运行在独立的 WebAssembly 沙箱中，安装前会明确列出所需权限与可访问域名；更新时如申请更多权限，会再次征求你的同意。

<a id="官方插件"></a>

## 官方插件（43 款 Tier 2 · MIT）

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
| [GitHub Bot](github-bot/README.md)        | Bots          | 双向 GitHub Bot 渠道：推荐使用本机 PAT 直连条件轮询（零云端依赖），已关联内测账号亦支持 Cloud Connector |
| [Custom Bridge](custom-bridge/README.md)  | Bots          | 使用 `network.custom` 权限连接任意自托管 HTTP/WebSocket 网关的 Bot 渠道参考实现  |
| [Custom Quota Source](custom-quota/README.md) | Productivity | 使用 `network.custom` 与 `providers.read` 接入任意自建/本机 Kettu v1 外部额度源（含零 PII SHA-256 去重与模型 API 自动关联）的参考实现 |
| [S3 Cloud Sync](sync-s3/README.md)        | Productivity  | 基于 AWS S3、Cloudflare R2、MinIO、阿里云 OSS、腾讯云 COS 等 S3 兼容存储的零知识端到端加密云同步后端 |
| [WebDAV Cloud Sync](sync-webdav/README.md) | Productivity | 基于坚果云、Nextcloud、Alist / OpenList、群晖 NAS 等 WebDAV 服务的扁平零知识端到端加密云同步后端 |
| [Mem0 记忆](memory-mem0/README.md)        | Productivity  | 基于 Mem0 Cloud 或自托管 Mem0 服务的可插拔跨应用语义记忆后端，支持全局、项目与 Bot 层隔离 |
| [反向远程工作区](remote-workspace/README.md) | Development   | 让远端电脑（如 Mac Mini）上的 Claude Code 经 Kettu 中继或直连，以端到端加密双向同步与受控本地命令桥开发本机项目 |
| [推送通知](push/README.md) | Notifications | 把选定的 Kettu 通知发到 Server酱、Bark、PushPlus、企业微信、钉钉、Slack 或自定义 Webhook，每个服务都是单独的渠道 |
| [Gitee](gitee/README.md) | Development | 提及 Gitee 的 Issue 和 Pull Request，在会话旁阅读，从当前分支创建 Pull Request，并让智能体查看、创建和评论 |
| [自动拉取](auto-pull/README.md) | Development | 让选中的仓库自动跟上远端，只做快进，不动你正在做的改动 |
| [系统监控](system-monitor/README.md) | Development | 查看运行 Kettu 的电脑的负载、进程，以及哪个程序占用了哪个端口，并可停止它 |
| [SQLite 查看器](sqlite-viewer/README.md) | Development | 在文件面板里只读打开 SQLite 数据库：浏览表和数据、搜索、查看结构，大文件也可以 |
| [Notebook 查看器](notebook-viewer/README.md) | Development | 在文件面板里按保存时的样子查看 Jupyter Notebook：文字、公式、代码、图表、表格和报错 |
| [Docker](docker/README.md) | Development | 按项目查看 Docker 容器、跟踪日志，启动、停止和删除容器，并清理旧镜像释放空间 |
| [多模型对比](compare-models/README.md) | Productivity | 同一个问题同时问两到四个模型，并排显示回答，指出互相矛盾、一致和需要核实的地方；也能就一条回复征求其他模型的意见，你和智能体都能用。 |
| [优化提示词](improve-prompt/README.md) | Productivity | 把输入框里的草稿改写成清楚的提示词，用上项目里真实存在的文件名和命令，并提醒还缺少什么信息。 |
| [数据库](databases/README.md) | Development | 浏览项目里的 PostgreSQL 和 MySQL 数据库，执行 SQL（确认之前始终只读），智能体可以读取数据表但不能修改。 |
| [模型目录](model-catalog/README.md) | Development | 按价格、上下文和能力查找、对比 AI 模型，附各服务商的模型 ID，智能体也能查询。 |
| [服务状态](service-status/README.md) | Development | Claude、OpenAI、GitHub、npm 等服务出故障时提醒你，智能体也能自己查询。 |
| [JSON 与日志查看器](json-log-viewer/README.md) | Development | 用树或可排序的表格打开 JSON，按条目查看日志，支持查找和按级别筛选，异常堆栈归在一起，大文件也能打开。 |
| [翻译](translate/README.md) | Productivity | 用你已有的模型翻译回复、选中的文字和草稿，代码块原样保留。 |
| [常用提示词](prompts/README.md) | Productivity | 按项目保存常用的提示词，输入 / 或 @ 就能取用，还能留出要填的内容。 |
| [依赖检查](dependency-check/README.md) | Development | 查出项目里有已知漏洞的包，核对智能体刚加的包，也让智能体在安装前先查一查。 |
| [稍后发送](send-later/README.md) | Productivity | 到你选的时间、额度重置后或另一个会话做完后再发送消息；智能体也能给自己定时。 |
| [Jira](jira/README.md) | Development | 在会话旁处理 Jira 事项，支持 Jira Cloud 和自建服务器；可以用事项新建会话，智能体也能搜索、编写和流转事项。 |
| [工作日报](work-report/README.md) | Productivity | 把一天、一周或一个月的会话和提交整理成能直接交的报告；不要的取消勾选，缺的自己补充，也可以让模型写成正文。 |
| [工具箱](toolbox/README.md) | Development | 一个页面里的 JSON、编码、令牌、时间戳、Cron、正则、对比和哈希等小工具，全部在本机计算，不需要任何权限。 |
| [HTTP 请求](http-requests/README.md) | Development | 列出项目 .http 文件里的请求，带上环境和变量发送，并显示响应；也有给智能体发送请求的工具。 |
| [GitLab](gitlab/README.md) | Development | 查看 GitLab 项目的合并请求、议题和流水线，支持 gitlab.com 和自建服务器；可以读失败任务的日志并重新运行。 |
| [笔记](notes/README.md) | Productivity | 在会话旁边为每个项目记 Markdown 笔记，保存对话里的重要内容，也能把笔记交给智能体 |
| [待办看板](todo-board/README.md) | Productivity | 侧边栏里的卡片看板：从对话里收集待办，拖动推进，也可以直接交给智能体 |
| [预算提醒](budget/README.md) | Productivity | 给智能体设每日和每月预算，在输入框下方显示已花多少，用完之前通知你 |
| [朗读](read-aloud/README.md) | Productivity | 用电脑自带的语音朗读回复或选中的文字，跳过代码、表格和链接 |
| [Excalidraw 白板](excalidraw/README.md) | Productivity | 在文件面板里查看 `.excalidraw` 白板，并在会话旁的标签页里直接画 |
| [额度状态栏](quota-bar/README.md) | Desktop UI | 在输入框下方显示当前智能体的 5 小时额度和每周额度 |

## 官方原生插件（2 款 Tier 3 · AGPL-3.0）

Tier 3 原生插件为经 Ed25519 签名验证的独立平台二进制，通过独立发版频道在 Kettu 内按需安装与管理：

| 插件                                       | 支持平台        | 许可证                             | 功能说明                                                                                           |
| :----------------------------------------- | :-------------- | :--------------------------------- | :------------------------------------------------------------------------------------------------- |
| [灵动岛](dynamic-island/README.md)          | macOS           | [AGPL-3.0](dynamic-island/LICENSE) | 基于原生 Swift 的刘海屏 / 药丸屏顶部 HUD，实时展示会话进度、卡住提醒、套餐额度与交互式审批卡       |
| [远程桌面](remote-desktop/README.md)        | macOS、Windows  | [AGPL-3.0](remote-desktop/LICENSE) | 低延迟硬件 H.264 屏幕串流（`ScreenCaptureKit` + `VideoToolbox` / `DXGI`）、四档自适应码率与原生键鼠/中文输入注入 |

<a id="开发新插件"></a>

## 开发新插件

1. 在你自己的仓库里创建小写命名的插件文件夹，内含 `plugin.json` 与简短的纯文本 `README.md`（商店详情页按纯文本渲染，插件目录内的 README 请不要使用 Markdown 语法）。
2. 在 `plugin.json` 中遵循 Agent Plugins 规范，并在 `extensions["sh.kettu"]` 下声明 `format: 1`、`category`（`bots` / `development` / `notifications` 等）、入口脚本（`./sh.kettu/main.js`）、`api: 1`、配置项、工具、面板、通知渠道、`botChannels` 与最小权限集（`network:` 仅填写必要域名），所有标题与描述均需同时提供 `en` 与 `zh-CN`。
3. 在单个 JavaScript 文件（不超过 256 KiB）中通过全局 `kettu` 对象编写逻辑，文件顶部添加 `// @ts-check`。脚本运行在 QuickJS WebAssembly 沙箱中，无本地文件、Shell 与任意网络访问权限，也没有 `URL`、`TextEncoder`、`btoa`、`crypto` 等全局对象；可直接调用零权限宿主原语 `kettu.call('random.bytes', length)`、`crypto.sha256`、`crypto.hmacSha256`、`encoding.base64Encode` 与 `encoding.base64Decode`。
4. 把 `types/index.d.ts` 复制到你的仓库里，用它核对类型；它同步自 Kettu 主仓库的 [`packages/plugin-api/index.d.ts`](https://github.com/KettuAI/Kettu/tree/main/packages/plugin-api)（MIT 许可）。
5. 用 `node:test` 编写单测。本仓库 `test-support/harness.mjs` 里的假 `kettu` 是 MIT 许可，可以直接复制过去用。`test-support/plugin-api/` 是 Kettu 自己的测试框架，还支持文件、进程、Git、插槽和页面，面向 Kettu 0.1.98 及以上版本的插件用它测试。
6. 在 Kettu 应用内验证：让 Agent 对目录运行 `marketplace_check`，或通过 **Marketplace › Installed › Plugins › Add plugin** 从本地文件夹加载试跑。
7. 从你自己的 GitHub 仓库发布：在 Kettu 里打开**市场 › 发布**，选 **GitHub 仓库**，填上地址。本仓库不接收新插件，也不接收外部 Pull Request，详见[参与说明](./CONTRIBUTING.zh-CN.md)。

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

- **问题与建议**：欢迎用任意语言提交 [Issue](https://github.com/KettuAI/plugins/issues/new)。本仓库不接收外部 Pull Request，详见[参与说明](./CONTRIBUTING.zh-CN.md)。
- **用户交流群**：加入 [Discord（`kettu.sh/discord`）](https://kettu.sh/discord)、[Telegram 群（`@KettuAI`）](https://t.me/KettuAI)，或访问 [kettu.sh/zh-CN/community](https://www.kettu.sh/zh-CN/community/) 获取最新微信交流群二维码。

<a id="许可证"></a>

## 许可证

本仓库按插件层级采用双许可模式：

- **Tier 2 沙箱插件、类型定义、测试框架与仓库根目录脚本**：采用 [MIT 许可证](./LICENSE)。
- **Tier 3 原生插件**（`dynamic-island/` 与 `remote-desktop/`）：采用 **GNU Affero General Public License v3.0（AGPL-3.0）**，详见 [dynamic-island/LICENSE](./dynamic-island/LICENSE) 与 [remote-desktop/LICENSE](./remote-desktop/LICENSE)。
