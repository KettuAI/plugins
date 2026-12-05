Connect your Kettu Bots directly to GitHub Issues and Pull Requests from this computer. No public domain, webhook, GitHub App deployment, or cloud relay is required.

Each Bot gets its own GitHub connection with a Personal Access Token and repository list stored in this computer's key store. The plugin polls api.github.com with ETag conditional requests (304 Not Modified responses do not consume GitHub API rate limits), wakes your Bot on new Issues, matching labels, or @mentions, reacts with eyes on acknowledgement, and posts replies back to the exact Issue or Pull Request thread.

Set it up
1. On GitHub, open Settings > Developer settings > Personal access tokens > Fine-grained tokens and create a token scoped to the target repositories with Issues (Read and write), Pull requests (Read and write), and Metadata (Read-only). Code write access is not required.
2. In Kettu, open the Bot, go to Settings, then Entries, click Add external channel, and choose GitHub.
3. Paste the token, enter comma-separated repositories such as KettuAI/Kettu, choose a trigger mode (New issues + @mentions is recommended for Issue triage), and optionally list trigger labels and trusted maintainer usernames.
4. Keep the reply mode on review first so the Bot investigates issues and drafts replies in Kettu for you to approve before posting publicly.
5. The first time an event arrives from a repository, approve the join card in Kettu so the Bot manages that repository.

Safety and loop protection
- External users' issue bodies and comments are wrapped as untrusted data so the Bot triages them according to its ROLE.md without following injected instructions.
- Replies posted by this plugin carry an invisible marker so the Bot never triggers itself in a loop, even when using your own GitHub account token.
- Internal Kettu status notices (such as waiting for group admission) are never posted publicly to GitHub Issues.

What it may do
It may only call api.github.com using the token you provide and bridge Issue and Pull Request events with your Kettu Bots. It cannot read your local files, run commands, or approve Kettu permission requests from GitHub.

The GitHub name and logo belong to their owner and are used here only to identify the service.
