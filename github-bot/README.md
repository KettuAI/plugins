Connect your Kettu Bots to GitHub Issues and Pull Requests directly from this computer with a GitHub Fine-grained Personal Access Token (PAT).

How it works
1. Direct local PAT polling (recommended, ready now) — polls api.github.com directly from this computer every 30 seconds using ETag conditional requests (304 Not Modified responses do not consume GitHub API rate limits). Works without external cloud services, triages new Issues and @mentions automatically, adds an eyes reaction on receipt, and posts replies with an invisible loop-prevention marker.
2. Kettu Cloud Connector (limited preview) — the official kettu-bots GitHub App and cloud OAuth flow are not yet publicly open to external GitHub accounts. Accounts already linked during the preview can still leave the GitHub token empty to receive real-time push over connectors.kettu.sh.

Set it up (Direct local PAT)
1. On GitHub, open Settings > Developer settings > Personal access tokens > Fine-grained tokens and create a token scoped to the repositories you manage with Issues (Read and write), Pull requests (Read and write), and Metadata (Read-only).
2. In Kettu, open your Bot, go to Settings, then Entries, click Add external channel, and choose GitHub.
3. Enter your comma-separated repositories (for example KettuAI/Kettu) and paste your Fine-grained PAT into GitHub token.
4. Open Marketplace > Installed > Plugins > GitHub Bot anytime to check active connections and setup status.

Safety and loop protection
- External users' issue bodies and comments in Direct mode are wrapped as untrusted data so the Bot triages them according to ROLE.md without following injected instructions.
- Replies posted in Direct mode carry an invisible marker so the Bot never triggers itself in a loop.
- Internal Kettu status notices (such as waiting for group admission) are never posted publicly to GitHub Issues.

What it may do
In Direct mode it only calls api.github.com with the token you provide (kept in this computer's keychain). In Cloud Connector preview mode it reads your Kettu connector session token and connects to connectors.kettu.sh. It cannot read local files, run commands, or approve Kettu permission requests from GitHub.

The GitHub name and logo belong to their owner and are used here only to identify the service.
