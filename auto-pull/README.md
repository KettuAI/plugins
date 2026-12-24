Keep the repositories you choose up to date with their remotes, without ever touching your work.

What you get
- The branch you are on is pulled on a schedule, every 10 minutes unless you choose otherwise, so an agent starts from the newest code.
- A panel with each repository, its branch, what the last pull did, and buttons to pull one or all of them now.
- Folders with several repositories: the repositories right inside a project's folder can be added one by one.
- An optional notification when new commits came in.

Set it up
1. Install the plugin and open Auto-pull from the side panel's + menu.
2. Add the repositories to keep up to date. None are pulled until you add them.
3. On the plugin's page in the Marketplace you can change how often it pulls, and whether it waits while an agent works in the project.

How it pulls
Only by fast-forward. It never merges, rebases, stashes, switches branches or throws a change away. When a branch has gone its own way, has no remote branch, is in the middle of a merge or has conflicts, the repository is left as it is and the panel says why. With local changes, Git keeps them, and refuses the pull when it would overwrite one of them; you can also have those repositories skipped.

What it may do
It reads the state of the repositories in your projects and pulls the ones you added, with the sign-in Git already has on this computer. It looks at the folders in a project to find repositories, and at whether a session is running there. It cannot run other commands and does not push.

Keep in mind
- It pulls while Kettu runs, also in the background, and not while the computer sleeps.
- A repository whose remote asks for a password or a passphrase each time cannot be pulled by itself.
