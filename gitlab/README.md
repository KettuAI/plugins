Work with the merge requests, issues and pipelines of GitLab from Kettu, on gitlab.com or on a server of your own.

What you get
- A panel beside the session that opens with your branch: its merge request and its latest pipeline. Below are the open merge requests, the issues, the pipelines, what waits for you in all projects, and your projects to switch between.
- A page for each pipeline with its jobs by stage. It follows a running one, reads the log of a job, runs failed jobs again and stops a pipeline.
- Merge requests and issues with their comments. Open a merge request from the branch you are on, as a draft if you like, or close an issue.
- Mention one: type @ in the message box and pick it. The agent reads its title, state, labels, text and comments.
- References: a gitlab.com address of an issue, a merge request or a pipeline in a reply is drawn as a link with its title and state.
- Tools for agents: list, read, create and change issues, list, read and open merge requests, add a comment, and find out why a pipeline failed from the end of its logs. Kettu asks you before an agent uses them, as it does for any tool.

Set it up
1. Open a project whose Git remote is on GitLab. Public projects can be read right away.
2. For private projects, for logs and comments, and to change anything, make a personal access token in GitLab under Preferences > Access tokens with the scope api, or read_api to read only. Paste it on the plugin's page in the Marketplace.
3. For a server of your own, enter its address there too, such as https://gitlab.example.com. An address in your own network works.
4. Optionally enter a default project, as group/project, for projects that are not on GitLab.

What it may do
It talks to one GitLab: gitlab.com, or the server you entered in its place. Your token goes there and nowhere else. It reads the remote and the branch of the project in front to know which project it is, and adds to a message only what you mention. It cannot run commands, change your files, push, merge or approve.

Keep in mind
- It sees and does what your token may.
- Push the branch before you open a merge request from it. The form says so when commits are missing on GitLab.
- Addresses of your own server are not drawn as links with a title; mentions and tools do work with them.

GitLab is a trademark of GitLab Inc. The name is used here only to identify the service.
