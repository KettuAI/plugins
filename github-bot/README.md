Connect your Kettu Bots to GitHub Issues and Pull Requests in seconds with just two fields: Repositories and an optional GitHub token.

Two automatic modes
1. Kettu Cloud Connector (leave token empty) — real-time push over an outbound WebSocket to connectors.kettu.sh. Replies are posted as kettu-bots[bot], and multiple Bots on this computer share one multiplexed WebSocket routed by @kettu-bots <handle> and repository scope.
2. Direct local PAT polling (paste a GitHub token) — polls api.github.com directly from this computer every 30 seconds using ETag conditional requests (304 Not Modified responses do not consume GitHub API rate limits). Works offline from Kettu cloud, triages new Issues and @mentions automatically, adds an eyes reaction on receipt, and posts replies with an invisible loop-prevention marker.

Set it up
1. In Kettu, open your Bot, go to Settings, then Entries, click Add external channel, and choose GitHub.
2. Enter your comma-separated repositories (for example KettuAI/Kettu).
3. Leave GitHub token empty to use @kettu-bots real-time push (open Marketplace > Installed > Plugins > GitHub Bot to link your GitHub account via OAuth and install the kettu-bots GitHub App), or paste a Fine-grained PAT with Issues and Pull requests read/write access to start direct local polling immediately without Kettu cloud or the GitHub App.

Safety and loop protection
- External users' issue bodies and comments in Direct mode are wrapped as untrusted data so the Bot triages them according to ROLE.md without following injected instructions.
- Replies posted in Direct mode carry an invisible marker so the Bot never triggers itself in a loop.
- Internal Kettu status notices (such as waiting for group admission) are never posted publicly to GitHub Issues.

What it may do
In Cloud mode it reads your Kettu Cloud Connector session token and connects to connectors.kettu.sh. In Direct mode it only calls api.github.com with the token you provide. It cannot read local files, run commands, or approve Kettu permission requests from GitHub.

The GitHub name and logo belong to their owner and are used here only to identify the service.
