Connect your Kettu Bots to GitHub Issues and Pull Requests in two flexible modes: Kettu Cloud Connector (@kettu-bots real-time push) or Direct Local PAT Polling (zero cloud dependency).

Two connection modes
1. Kettu Cloud Connector (@kettu-bots) — real-time push over an outbound WebSocket to connectors.kettu.sh (or a self-hosted connector). No GitHub PAT or public domain is required, replies are posted as kettu-bots[bot], and multiple Bots on this computer share one multiplexed WebSocket routed by @kettu-bots <handle> and repository scope. Your code and prompts never persist on the connector server.
2. Direct local PAT polling — polls api.github.com directly from this computer with ETag conditional requests (304 Not Modified responses do not consume GitHub API rate limits). Works offline from Kettu cloud, supports automatic triage for new external Issues, label triggers, maintainer allowlists, eyes reactions on acknowledgement, and direct replies with loop-prevention markers.

Set it up (Cloud Connector mode)
1. Sign in to your Kettu account, link your GitHub account, and install the kettu-bots GitHub App on your repositories.
2. In Kettu, open your Bot, go to Settings, then Entries, click Add external channel, and choose GitHub.
3. Keep Connection mode on Kettu Cloud Connector, enter comma-separated repositories such as KettuAI/Kettu, and test the connection.
4. Mention @kettu-bots <handle> <task> on any Issue or Pull Request in those repositories.

Set it up (Direct local PAT mode)
1. On GitHub, create a Fine-grained PAT scoped to the target repositories with Issues (Read and write), Pull requests (Read and write), and Metadata (Read-only).
2. Choose Direct local PAT polling, enter repositories and paste the token (kept only in this computer's key store).
3. Pick a trigger mode (New issues + @mentions is recommended for Issue triage), optional trigger labels, and maintainer usernames.

Safety and loop protection
- External users' issue bodies and comments in Direct mode are wrapped as untrusted data so the Bot triages them according to ROLE.md without following injected instructions.
- Replies posted in Direct mode carry an invisible marker so the Bot never triggers itself in a loop.
- Internal Kettu status notices (such as waiting for group admission) are never posted publicly to GitHub Issues.

What it may do
In Cloud mode it reads your Kettu Cloud Connector session token and connects to connectors.kettu.sh (or your custom connector URL). In Direct mode it only calls api.github.com with the token you provide. It cannot read local files, run commands, or approve Kettu permission requests from GitHub.

The GitHub name and logo belong to their owner and are used here only to identify the service.
