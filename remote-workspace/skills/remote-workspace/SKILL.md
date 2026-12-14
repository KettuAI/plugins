---
name: remote-workspace
description: Guide for coding agents (such as Claude Code running on a Mac Mini) developing a project mirrored from a developer's local computer via Kettu Remote Workspace. Use when working inside a mounted remote workspace or when calling `local_exec`, `local_git_status`, `workspace_sync`, or `workspace_status`.
---

# Remote Workspace Development Workflow

When you are running on a remote machine (such as a Mac Mini) and editing a mirrored workspace mounted by Kettu Remote Workspace:

1. **Read, search, and edit files natively**
   - Use your built-in `Read`, `Edit`, `Write`, `Glob`, and `Grep` tools directly on the mirrored workspace directory.
   - Edits are synced back to the developer's local computer automatically in milliseconds over an end-to-end encrypted channel (Direct LAN/VPN, Kettu Relay, or Kettu Plugin Stream Bus).

2. **Check connection and sync state when starting**
   - Call `workspace_status` on the `remote-workspace` MCP server to confirm the mirror is connected, inspect the developer's local OS/architecture, and see the active `execPolicy` (`off`, `safe`, or `all`).

3. **Run project builds, tests, and Git on the developer's local machine**
   - `.git/` and heavy dependency/build directories (`node_modules`, `target`, `DerivedData`, `.venv`) stay on the developer's local machine by default.
   - Use `local_git_status` to inspect the real local branch, staged changes, and working tree status.
   - Use `local_exec` whenever you need the developer's local toolchain, dependencies, SDKs, or local services (`pnpm test`, `go test`, `cargo test`, `git diff`, etc.). `local_exec` automatically flushes your latest edits to the local machine before running and syncs any newly generated files back afterward.
   - If `local_exec` reports that execution is denied by policy, tell the developer which `--exec-policy safe` or `--allow-exec` flag they need to enable on `remote-workspace serve`.

4. **Read gitignored or local-only files**
   - Use `local_read_file` or `local_list_files` to inspect non-mirrored files on the local machine without syncing entire build folders across the relay.

5. **Flush before finishing**
   - Call `workspace_sync` before concluding a task to ensure every edit has landed cleanly on the developer's local computer.
