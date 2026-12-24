Work with the issues and pull requests of Gitee from Kettu.

What you get
- A panel beside the session with the issues and pull requests of the project's repository. Open one to read it with its comments, and to close an issue.
- Mention an issue or a pull request: type @ in the message box and pick one. The agent reads its title, state, labels, author and text.
- References: a gitee.com address of an issue or a pull request in a reply is drawn as a link with its title and state, and shows its details when you point at it.
- Open a pull request from the branch you are on.
- Tools for agents: list, read, create and update issues, list, read and create pull requests, and add a comment. Kettu asks you before an agent uses them, as it does for any tool.

Set it up
1. Open a project whose Git remote is on gitee.com. Public repositories can be read right away.
2. For private repositories, and to create or comment on anything, make a personal access token at gitee.com under Settings > Personal access tokens, with issues, pull_requests, notes and projects. Paste it on the plugin's page in the Marketplace.
3. Optionally enter a default repository, as owner/repo, for projects that are not on Gitee.

What it may do
It may reach gitee.com, with your token when you entered one, and no other website. It reads the remotes and the branch of the project in front to know the repository. It adds to a message only what you mention. It cannot run commands, change your files or push.

Keep in mind
- It sees and does what your token may. Without a token, Gitee allows only a small number of requests an hour.
- Push the branch before you open a pull request from it.
- Only gitee.com is supported, not a Gitee server of your company.

The Gitee logo belongs to its owner and is used here only to identify the service.
