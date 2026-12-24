<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-horizontal-dark.svg">
    <img src="./assets/lockup-horizontal.svg" alt="Kettu" width="280">
  </picture>
  <br>
  Plugins
</h1>

<p>
  <a href="#official-plugins"><img src="https://img.shields.io/badge/plugins-45%20official-fa5615?style=flat-square&labelColor=3f3f46" alt="45 official plugins (43 Tier 2 + 2 Tier 3)"></a>
  <a href="#writing-a-plugin"><img src="https://img.shields.io/badge/runtime-QuickJS%20Wasm%20%2B%20Native-0f766e?style=flat-square&labelColor=3f3f46" alt="QuickJS Wasm sandbox and Native Tier 3"></a>
  <a href="#license"><img src="https://img.shields.io/badge/license-MIT%20%2F%20AGPL--3.0-71717a?style=flat-square&labelColor=3f3f46" alt="Dual License: MIT (Tier 2) / AGPL-3.0 (Tier 3)"></a>
</p>

<h3>Install once, use across every coding agent.</h3>

<p>
  Official plugins for the <b>Kettu Marketplace</b> (<code>@kettu-labs</code>) —<br>
  notifications, issue mentions, agent tools, Bot channels, a to-do board, file viewers, encrypted sync, semantic memory, remote workspace, and Tier 3 native extensions.
</p>

<p>
  <a href="#official-plugins"><b>Browse Plugins</b></a> ·
  <a href="#writing-a-plugin">Write a Plugin</a> ·
  <a href="https://github.com/KettuAI/Kettu">Desktop App</a> ·
  <a href="https://www.kettu.sh">Website</a> ·
  <a href="https://www.kettu.sh/docs/">Docs</a> ·
  <a href="https://kettu.sh/discord">Discord</a> ·
  <a href="https://t.me/KettuAI">Telegram</a> ·
  <a href="https://www.kettu.sh/community/">Community</a> ·
  <a href="./README.zh-CN.md">简体中文</a>
</p>

</div>

Plugins for [Kettu](https://github.com/KettuAI/Kettu). A plugin is a self-contained folder that brings an external service into Kettu: notices to your phone or group chat, issues you can mention in prompts, tools for your agents, side panels beside a session, or bidirectional Bot channels. Install it once and every coding agent you use gets it.

These plugins are published to the Kettu Marketplace under `@kettu-labs`. Some of them are under `@amigoer` instead, and the Marketplace shows those as community plugins: Push notifications, Gitee, Auto-pull, System monitor, SQLite viewer, Notebook viewer, Docker, Compare models, Improve prompt, Databases, Model catalog, Service status, JSON and log viewer, Translate, Prompts, Dependency check, Send later, Jira, Work report, Toolbox, HTTP requests, GitLab, Notes, To-do board, Budget, Read aloud, Excalidraw and Quota bar. The Kettu team maintains them all, and their code is in this repository. Open **Marketplace › Discover › Plugins** in Kettu to install them, and manage installed plugins under **Marketplace › Installed › Plugins**. Every plugin runs in an isolated WebAssembly sandbox and declares the exact capabilities and network origins it needs before installation (and asks again whenever an update requests more).

<a id="official-plugins"></a>

## Official Plugins (43 Tier 2 · MIT)

| Plugin                                   | Category      | What it does                                                                                                                                         |
| :--------------------------------------- | :------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ntfy](ntfy/README.md)                   | Notifications | Sends the Kettu notices you pick to an ntfy topic on ntfy.sh, and lets you allow or deny a permission request with the buttons on the notification. |
| [Feishu / Lark](feishu/README.md)        | Notifications | Posts the Kettu notices you pick to a Feishu or Lark group as message cards, through a custom bot, with signature verification.                      |
| [GitHub Issues](github/README.md)        | Development   | Mention GitHub Issues and PRs, preview reference cards, browse open issues beside your session, and give Bots and agents structured triage tools.   |
| [Linear](linear/README.md)               | Development   | Mention Linear issues, see them as references in replies, let agents search, read, create and comment on issues, and list the issues assigned to you. |
| [Sentry](sentry/README.md)               | Development   | Mention Sentry issues, see them as references in replies, let agents list, read and resolve issues, and browse unresolved issues beside the session.  |
| [Telegram Bot](telegram-bot/README.md)   | Bots          | Bidirectional Telegram Bot channel for Kettu Bots over direct long polling — no public webhook or cloud relay needed.                                |
| [Feishu / Lark Bot](feishu-bot/README.md) | Bots          | Bidirectional Feishu / Lark Bot channel for Kettu Bots over the official WebSocket long connection with Interactive Card 2.0 replies.                |
| [Discord Bot](discord-bot/README.md)     | Bots          | Bidirectional Discord Bot channel for Kettu Bots over the official Gateway WebSocket — no public endpoint or cloud relay needed.                     |
| [GitHub Bot](github-bot/README.md)       | Bots          | Bidirectional GitHub Bot channel via direct local PAT conditional polling (plus optional Cloud Connector preview for linked accounts).               |
| [Custom Bridge](custom-bridge/README.md) | Bots          | Reference Bot channel plugin using `network.custom` to connect Kettu Bots to any self-hosted HTTP or WebSocket gateway.                              |
| [Custom Quota Source](custom-quota/README.md) | Productivity | Reference `quotaSource` plugin using `network.custom` and `providers.read` to display read-only Kettu v1 plan quotas with zero-PII SHA-256 dedup.    |
| [S3 Cloud Sync](sync-s3/README.md)       | Productivity  | Zero-knowledge E2EE Kettu cloud sync backend for AWS S3, Cloudflare R2, MinIO, Aliyun OSS, Tencent COS, and other S3-compatible object storage.      |
| [WebDAV Cloud Sync](sync-webdav/README.md) | Productivity | Zero-knowledge E2EE Kettu cloud sync backend for WebDAV services (Jianguoyun, Nextcloud, Alist / OpenList, Synology NAS) using a flat file layout.   |
| [Mem0 Memory](memory-mem0/README.md)     | Productivity  | Pluggable semantic cross-app memory backend for Kettu powered by Mem0 Cloud or a self-hosted Mem0 server across global, project, and Bot layers.    |
| [Remote Workspace Bridge](remote-workspace/README.md) | Development | Develop a local project using Claude Code on a remote machine (such as a Mac Mini) via E2EE real-time sync and controlled local_exec MCP over Kettu Relay. |
| [Push notifications](push/README.md) | Notifications | Sends the Kettu notices you pick to ServerChan, Bark, PushPlus, WeCom, DingTalk, Slack or a webhook of your own, each as its own channel. |
| [Gitee](gitee/README.md) | Development | Mention Gitee issues and pull requests, read them beside the session, open a pull request from your branch, and let agents list, read, create and comment. |
| [Auto-pull](auto-pull/README.md) | Development | Keeps the repositories you choose up to date with their remotes, by fast-forward only, so your own work is never touched. |
| [System monitor](system-monitor/README.md) | Development | Shows the load of the computer Kettu runs on, its processes, and which program holds which port, and stops the one in the way. |
| [SQLite viewer](sqlite-viewer/README.md) | Development | Opens SQLite databases in the Files panel, read-only: tables, rows, search and structure, however large the file is. |
| [Notebook viewer](notebook-viewer/README.md) | Development | Shows Jupyter notebooks in the Files panel as they were saved: text, formulas, code, plots, tables and errors. |
| [Docker](docker/README.md) | Development | Lists the Docker containers by project, follows their logs, starts, stops and removes them, and frees up the space of old images. |
| [Compare models](compare-models/README.md) | Productivity | Asks two to four models the same question at once, streams their answers side by side and shows where they contradict each other, what all of them say and what to check; also gets other models' opinions on a reply, for you or for an agent. |
| [Improve prompt](improve-prompt/README.md) | Productivity | Rewrites a rough draft in the composer into a clear prompt with file names and commands that exist in the project, and names what is still missing. |
| [Databases](databases/README.md) | Development | Browses the PostgreSQL and MySQL databases of your projects, runs SQL that stays read-only until you agree, and lets agents read tables but never change them. |
| [Model catalog](model-catalog/README.md) | Development | Finds and compares AI models by price, context size and abilities, with the ID each provider uses, and lets your agents look them up. |
| [Service status](service-status/README.md) | Development | Tells you when Claude, OpenAI, GitHub, npm and other services have an outage, and lets your agents check it. |
| [JSON and log viewer](json-log-viewer/README.md) | Development | Opens JSON as a tree or a sortable table and logs by their entries, with search, filters by level and stack traces kept together, also for large files. |
| [Translate](translate/README.md) | Productivity | Translate replies, selected text and your draft with a model you already use; code blocks stay untouched. |
| [Prompts](prompts/README.md) | Productivity | Save the prompts you reuse, by project, and call them with / or @, with parts to fill in. |
| [Dependency check](dependency-check/README.md) | Development | Finds the packages of a project with known vulnerabilities, checks what an agent has just added, and lets agents look a package up before they install it. |
| [Send later](send-later/README.md) | Productivity | Send a message at a time you pick, once a limit resets or when another session has finished; agents can set themselves a message too. |
| [Jira](jira/README.md) | Development | Shows Jira issues beside your sessions, on Jira Cloud or your own server, starts a session on one, and lets agents search, write and move them. |
| [Work report](work-report/README.md) | Productivity | Your day, week or month as a report you can send, put together from your sessions and commits; untick what does not belong, add what is missing, and let your model write it up. |
| [Toolbox](toolbox/README.md) | Development | JSON, encodings, tokens, timestamps, cron, regular expressions, comparing, hashes and more in one page, all worked out on your computer without any permission. |
| [HTTP requests](http-requests/README.md) | Development | Lists the requests in a project's .http files, sends them with their environments and variables, and shows the answers; tools for agents to send them too. |
| [GitLab](gitlab/README.md) | Development | Shows the merge requests, issues and pipelines of a GitLab project, on gitlab.com or your own server, reads failed job logs and runs jobs again. |
| [Notes](notes/README.md) | Productivity | Keeps Markdown notes for each project beside your sessions, saves what matters from a conversation, and gives a note to an agent. |
| [To-do board](todo-board/README.md) | Productivity | A board of cards in the sidebar. Collect them from conversations, drag them along, and hand one to an agent. |
| [Budget](budget/README.md) | Productivity | A daily and a monthly budget for your agents, with what is spent under the composer and a notification before it is all gone. |
| [Read aloud](read-aloud/README.md) | Productivity | Reads replies and selected text with the voices of your computer, and leaves out code, tables and links. |
| [Excalidraw](excalidraw/README.md) | Productivity | Shows `.excalidraw` drawings in the Files panel, and edits them in a tab beside the session. |
| [Quota bar](quota-bar/README.md) | Desktop UI | Keeps the 5-hour and weekly limits of the agent you talk to in sight under the composer. |

## Official Native Plugins (2 Tier 3 · AGPL-3.0)

Tier 3 native plugins are signed, platform-specific binaries distributed via independent Ed25519-verified release channels and managed directly inside Kettu:

| Plugin                                        | Platforms       | License                                     | What it does                                                                                                                                      |
| :-------------------------------------------- | :-------------- | :------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Dynamic Island](dynamic-island/README.md)    | macOS           | [AGPL-3.0](dynamic-island/LICENSE)          | Native Swift HUD anchored to the macOS notch, floating pill cutout, or menu bar showing live turn progress, alerts, and interactive approvals.    |
| [Remote Desktop](remote-desktop/README.md)    | macOS, Windows  | [AGPL-3.0](remote-desktop/LICENSE)          | Low-latency hardware H.264 screen streaming (`ScreenCaptureKit` + `VideoToolbox` / `DXGI`), adaptive quality control, and native input injection. |

<a id="writing-a-plugin"></a>

## Writing a Plugin

1. In a repository of your own, make a folder named for the plugin, in lowercase, with `plugin.json` at its top and a short `README.md` beside it. The listing page renders each plugin's `README.md` as plain text, so leave out Markdown syntax inside individual plugin READMEs.
2. In `plugin.json`, use the Agent Plugins format and put Kettu's metadata under `extensions["sh.kettu"]`: `format: 1`, `category` (`bots`, `development`, `notifications`, etc.), the script (`./sh.kettu/main.js`), `api: 1`, the settings, tools, views, channels, `botChannels`, and `permissions`. Request only what the plugin uses, with the narrowest origins under `network:`, and provide every title and description in both `en` and `zh-CN`.
3. Write the script as one JavaScript file (up to 256 KiB) that talks to Kettu through the global `kettu`. It runs in a QuickJS WebAssembly sandbox with no files, shell commands, or network access of its own — only the host APIs its permissions allow. The sandbox has no `URL`, `TextEncoder`, `btoa`, or `crypto` globals; use the zero-permission host calls `kettu.call('random.bytes', length)`, `crypto.sha256`, `crypto.hmacSha256`, `encoding.base64Encode`, and `encoding.base64Decode`. Start the file with `// @ts-check`.
4. Type-check against the plugin API: copy `types/index.d.ts` into your repository. It mirrors [`packages/plugin-api/index.d.ts`](https://github.com/KettuAI/Kettu/tree/main/packages/plugin-api) (MIT licensed) from the Kettu repository.
5. Add unit tests with `node:test`. The fake `kettu` in this repository's `test-support/harness.mjs` is MIT licensed, so you can copy it. `test-support/plugin-api/` is Kettu's own harness, which also has files, processes, Git, slots and pages; plugins for Kettu 0.1.98 and newer are tested with it.
6. Verify inside Kettu: ask an agent to run `marketplace_check` on the folder, or test via **Marketplace › Installed › Plugins › Add plugin** (from folder).
7. Publish it from your own GitHub repository: in Kettu, open **Marketplace › Publish**, choose **GitHub repo** and enter the address. This repository does not take new plugins or outside pull requests; see [Contributing](./CONTRIBUTING.md).

## Open-Source Ecosystem

| Repository                                                      | Description                                                                                    |
| :-------------------------------------------------------------- | :--------------------------------------------------------------------------------------------- |
| [**KettuAI/Kettu**](https://github.com/KettuAI/Kettu)           | Desktop workbench (macOS, Windows, Linux), headless daemon, and web client                     |
| [**KettuAI/ios**](https://github.com/KettuAI/ios)               | Native SwiftUI app for iPhone and iPad (iOS 18+)                                               |
| [**KettuAI/android**](https://github.com/KettuAI/android)       | Native Kotlin & Jetpack Compose app for Android (Android 8.0+)                                 |
| [**KettuAI/relay**](https://github.com/KettuAI/relay)           | Lightweight Go self-hosted relay server (`kettu-relay`) for end-to-end encrypted remote access |
| [**KettuAI/plugins**](https://github.com/KettuAI/plugins)       | Official sandboxed plugins for the Kettu Marketplace (`@kettu-labs`) — _this repository_       |
| [**KettuAI/workflows**](https://github.com/KettuAI/workflows)   | Official multi-agent workflow definitions for the Kettu Marketplace                            |
| [**KettuAI/themes**](https://github.com/KettuAI/themes)         | Community and official color themes catalog                                                    |

## Community & Contributing

- **Issues**: Report a problem or suggest an idea in an [issue](https://github.com/KettuAI/plugins/issues/new), in any language. This repository does not take outside pull requests; see [Contributing](./CONTRIBUTING.md).
- **Community**: Join [Discord (`kettu.sh/discord`)](https://kettu.sh/discord), the [Telegram group (`@KettuAI`)](https://t.me/KettuAI), or get the latest WeChat group QR code at [kettu.sh/community](https://www.kettu.sh/community/).

<a id="license"></a>

## License

This repository uses dual licensing by plugin tier:

- **Tier 2 sandboxed plugins, API type definitions, test harness, and repository tooling**: [MIT License](./LICENSE).
- **Tier 3 native plugins** (`dynamic-island/` and `remote-desktop/`): **GNU Affero General Public License v3.0 (AGPL-3.0)** — see [dynamic-island/LICENSE](./dynamic-island/LICENSE) and [remote-desktop/LICENSE](./remote-desktop/LICENSE).
