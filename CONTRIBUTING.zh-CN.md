# 参与 Kettu 官方插件

[English](./CONTRIBUTING.md)

这个仓库只放 Kettu 团队自己维护的官方插件（`@kettu-labs`，部分由 `@amigoer` 发布），**不接收团队以外的 Pull Request**。

你做的插件请放在自己的仓库里：代码归你管，什么时候发新版本由你定，并用你自己的 `@handle` 发布到 Kettu 市场。

## 发布你自己的插件

1. 为它建一个 GitHub 仓库。一个仓库可以放几个，每个各占一个文件夹。
2. 按[开发新插件](./README.zh-CN.md#开发新插件)制作。
3. 在 Kettu 里登录，打开**市场 › 发布**，选 **GitHub 仓库**，填仓库地址，比如 `owner/repo`，也可以是仓库里某个文件夹的链接。目前仓库需要是公开的；用电脑上的文件夹或 `.zip` 发布也可以。
4. Kettu 会先检查文件，并让你看到条目页的样子，你确认后才会提交。带脚本的插件审核通过后才会上架。

体积上限和检查内容见[发布指南](https://www.kettu.sh/zh-CN/docs/marketplace/publishing/)。

原生插件（像灵动岛和远程桌面那样自带程序的）目前还不能由社区发布到市场，但你可以先在自己的仓库里开发。

## 在官方插件的基础上改

你可以复制官方插件，在它的基础上改。沙箱插件用 [MIT 许可证](./LICENSE)；`dynamic-island/` 和 `remote-desktop/` 用 AGPL-3.0，基于它们做的东西也要用这个许可证。请保留许可证和版权声明，并换上你自己的名字和图标：Kettu 的名称和标志归 KettuAI 所有。

## 反馈问题和建议

- **问题和建议**：用任意语言提 [Issue](https://github.com/KettuAI/plugins/issues)。报问题时请写清做了什么、出现了什么，以及 Kettu 版本和系统。
- **安全问题**：请通过 GitHub Security Advisories 私下报告，不要写在公开的 Issue 里。
- **行为准则**：请遵守 [KettuAI 行为准则](https://github.com/KettuAI/.github/blob/main/CODE_OF_CONDUCT.md)。
