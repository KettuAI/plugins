Remote Workspace Bridge lets Claude Code or another coding agent running on a remote computer (such as a Mac Mini) develop a project that lives on your local computer, without exposing your local machine to the public internet or opening public SSH.

How it works:
1. On your local computer (where the project lives), run the bundled CLI serve command to share one explicitly chosen project folder over a Kettu Relay Protocol 1 server, a direct LAN/VPN WebSocket, or Kettu's built-in Plugin Stream Bus.
2. On your remote computer (where Claude Code runs), run the mount command with the generated one-line end-to-end encrypted pairing link.
3. Source files stay in real-time bidirectional incremental sync while heavy build directories and secrets stay excluded by default. Claude Code uses its native file tools at local SSD speed on the mirror directory, and calls the bundled MCP tools (local_exec, local_git_status, local_read_file, workspace_sync) whenever it needs your local machine's Git repository, dependencies, or toolchain.

Security boundaries:
- End-to-end encrypted with X25519 ECDH, a 32-byte per-session pairing secret, and AES-256-GCM; relays only forward opaque ciphertext frames.
- Strict workspace containment blocks path traversal and symlinks escaping the shared folder.
- Local command execution is disabled by default (exec-policy off) and requires explicit opt-in via safe or all policy flags.
- Optional Git worktree isolation keeps remote edits on a dedicated branch away from uncommitted local work.

Configure optional Kettu Bus settings on this plugin page in Marketplace > Installed > Plugins to route traffic through Kettu's paired-host Data Lane.
