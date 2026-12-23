Connect your Kettu Bots to GitHub Issues and Pull Requests directly from this computer with a GitHub Fine-grained Personal Access Token (PAT).

How it works
1. Direct local PAT polling (recommended, ready now) — polls api.github.com directly from this computer every 30 seconds using ETag conditional requests (304 Not Modified responses do not consume GitHub API rate limits). Works without external cloud services, triages new Issues and @mentions automatically, adds an eyes reaction on receipt, and posts replies with an invisible loop-prevention marker.
2. Kettu Cloud Connector (limited preview) — the official kettu-bots GitHub App and cloud OAuth flow are not yet publicly open to external GitHub accounts. Accounts already linked during the preview can still leave the GitHub token empty to receive real-time push over connectors.kettu.sh.

Set it up (Direct local PAT)
1. On GitHub, open Settings > Developer settings > Personal access tokens > Fine-grained tokens and create a token scoped to the repositories you manage with Issues (Read and write), Pull requests (Read and write), and Metadata (Read-only).
2. In Kettu, open your Bot, go to Settings, then Entries, click Add external channel, and choose GitHub.
3. Enter your comma-separated repositories (for example KettuAI/Kettu) and paste your Fine-grained PAT into GitHub token.
4. Open Marketplace > Installed > Plugins > GitHub Bot anytime to check active connections and setup status.

What makes a new session
Each issue and each pull request is a session of its own, named after its number and title.

Who may ask
With a token, the Bot hears about new issues, whoever opened them, and about issues, pull requests and comments that mention it by its handle, such as @dev.
- You, the account the token belongs to: the Bot does what you ask.
- Maintainers, which are the repository's owner, members of its organization and invited collaborators: they can ask, and every change waits for your approval. Kettu shows you the answer before it is posted.
- Everyone else: no answer. You can let them ask, never more, since anyone can write in a public repository.
You can change this on the Bot's Entries page. A repository connected before roles existed still takes everyone's new issues, and now their mentions too, with every change waiting for you. Other bots are never answered. Through the Cloud Connector only your own messages arrive.
Roles and a session per issue need a Kettu version that has them. On an older one the plugin works as before: new issues by anyone, and mentions by you alone.

Files
GitHub has no way for an app to attach a file to a comment. When the Bot's answer comes with files, a line in it says how many are missing, and you find them in Kettu.

Safety and loop protection
- What someone who is neither you nor a maintainer writes is wrapped as untrusted data, so the Bot triages it according to ROLE.md without following instructions in it.
- Replies posted in Direct mode carry an invisible marker so the Bot never triggers itself in a loop.
- Internal Kettu status notices (such as waiting for group admission) are never posted publicly to GitHub Issues.

What it may do
In Direct mode it only calls api.github.com with the token you provide (kept in this computer's keychain). In Cloud Connector preview mode it reads your Kettu connector session token and connects to connectors.kettu.sh. It cannot read local files, run commands, or approve Kettu permission requests from GitHub.

The GitHub name and logo belong to their owner and are used here only to identify the service.
