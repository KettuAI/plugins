# Contributing to Kettu Official Plugins

[简体中文](./CONTRIBUTING.zh-CN.md)

This repository holds only the official plugins that the Kettu team maintains (`@kettu-labs`, and some under `@amigoer`). **It does not take pull requests from outside the team.**

Your own plugin belongs in a repository of your own. You keep the code, decide when to release, and publish it to the Kettu Marketplace under your own `@handle`.

## Publish your own plugin

1. Create a GitHub repository for it. One repository can hold several plugins, each in its own folder.
2. Build it by following [Writing a plugin](./README.md#writing-a-plugin).
3. In Kettu, sign in and open **Marketplace › Publish**. Choose **GitHub repo** and enter its address, such as `owner/repo` or a link to a folder in it. The repository has to be public for now; a folder on your computer or a `.zip` works too.
4. Kettu checks the files and shows you the listing page before anything is sent. Plugins with a script are reviewed before they are listed.

The [publishing guide](https://www.kettu.sh/docs/marketplace/publishing/) lists the size limits and what is checked.

Native plugins, which ship their own program as Dynamic Island and Remote Desktop do, cannot be published to the Marketplace by the community yet. You can still develop one in your own repository.

## Starting from an official plugin

You may copy an official plugin and build on it. Sandboxed plugins are under the [MIT License](./LICENSE); `dynamic-island/` and `remote-desktop/` are under AGPL-3.0, which also covers what you build from them. Keep the license and copyright notices, and give your version its own name and icon: the Kettu name and logo belong to KettuAI.

## Report a problem or suggest an idea

- **Problems and ideas**: open an [issue](https://github.com/KettuAI/plugins/issues) in any language. For a problem, say what you did, what happened, and your Kettu version and system.
- **Security problems**: report them privately through GitHub Security Advisories, never in a public issue.
- **Code of conduct**: everyone here follows the [KettuAI Code of Conduct](https://github.com/KettuAI/.github/blob/main/CODE_OF_CONDUCT.md).
