Manage GitHub Issues and Pull Requests from Kettu, for both regular sessions and local Bots.

What you get
- Structured tools for Bots and agents: list issues, search for duplicates, read an issue with its recent comments, list repository labels, create or update issues, manage labels, and add comments.
- Protected labels guardrail: configure labels such as ready in plugin settings so automated tools refuse to add or remove them without manual maintainer action.
- Mention an issue: type @ in the message box and pick an open GitHub issue or PR to inject its context into the conversation.
- Reference cards: github.com issue and pull request URLs in replies render as structured reference cards with live state, labels, author, and comment count.
- Side panel view: browse open issues in your default repository (or assigned to you), inspect full discussions, and close or reopen issues directly.

Set it up
1. On GitHub, open Settings > Developer settings > Personal access tokens > Fine-grained tokens and create a token scoped to the repositories you manage with Issues (Read and write) and Metadata (Read-only).
2. Open GitHub Issues in Marketplace, paste your token, and set your default repository (such as KettuAI/Kettu).
3. Keep protected labels set to ready (or add any other approval-gated labels) so unattended agents never flip them automatically.

What it may do
It may reach api.github.com with your token and recognize github.com issue and pull request links in replies. Your token is only ever sent to api.github.com. It cannot run local commands or read your files.

The GitHub name and logo belong to their owner and are used here only to identify the service.
