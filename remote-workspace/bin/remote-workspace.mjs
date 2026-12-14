#!/usr/bin/env node
// CLI for Kettu Remote Workspace — let Claude Code on a remote Mac Mini (or any paired computer)
// develop a project living on your local computer over Kettu Relay, Direct LAN/VPN, or Kettu Bus.

import os from 'node:os'
import path from 'node:path'
import { decodePairLink } from '../lib/crypto.mjs'
import {
  callMountIpc,
  defaultStateDir,
  listRegisteredMounts,
  WorkspaceMount,
  WorkspaceServer,
} from '../lib/session.mjs'

function printUsage() {
  console.log(`Kettu Remote Workspace CLI

Usage:
  remote-workspace serve <project-dir> [options]
      Share a local project directory so a remote computer (e.g. Mac Mini running Claude Code)
      can mount, edit, and optionally run commands in it over an end-to-end encrypted channel.

  remote-workspace mount <pair-link> [mirror-dir] [options]
      Mount a shared local workspace on the remote computer where Claude Code runs.
      Keeps files in real-time bidirectional sync and registers the mount for the MCP server.

  remote-workspace status
      List active mounted workspaces on this computer and probe live connection RTT.

Serve options:
  --relay <link>            Kettu Relay Protocol 1 link (e.g. https://relay.example.com#key=krk_...)
                            Also reads KETTU_RELAY_LINK environment variable.
  --relay-token <token>     Explicit relay token (overrides #key= from --relay).
  --listen <host:port>      Listen for Direct LAN/VPN WebSocket connections (e.g. 0.0.0.0:9876).
  --advertise <ws://...>    Explicit Direct WebSocket URL to embed in the pairing link.
  --kettu-bus [port]        Enable Kettu Plugin Stream Bus bridge on 127.0.0.1:<port> (official Relay).
  --kettu-bus-token <tok>   Bearer token shared with the Kettu plugin settings.
  --kettu-host-id <id>      Embed this computer's Kettu host ID in the pairing link for Kettu Bus.
  --exec-policy <mode>      Local command policy: off (default) | safe | all
  --allow-exec              Shortcut for --exec-policy all
  --worktree                Isolate remote edits inside a new local Git worktree branch
  --include-secrets         Allow syncing/reading .env and key files (excluded by default)
  --ignore <pattern>        Additional ignore pattern (repeatable)
  --name <label>            Display name embedded in the pairing link
  --json                    Print machine-readable startup JSON line

Mount options:
  --kettu-bus [port]        Enable Kettu Plugin Stream Bus bridge on 127.0.0.1:<port>
  --kettu-bus-token <tok>   Bearer token shared with the Kettu plugin settings
  --cleanup                 Delete mirror directory automatically when exiting
  --json                    Print machine-readable startup JSON line
`)
}

function parseArgs(argv) {
  const pos = []
  const flags = { ignore: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) {
      pos.push(a)
      continue
    }
    const key = a.slice(2)
    if (['allow-exec', 'worktree', 'include-secrets', 'cleanup', 'json', 'help'].includes(key)) {
      flags[key] = true
      continue
    }
    if (key === 'kettu-bus') {
      const next = argv[i + 1]
      if (next && /^\d+$/.test(next)) {
        flags.kettuBusPort = Number(next)
        i++
      } else {
        flags.kettuBusPort = 48720
      }
      continue
    }
    const val = argv[++i]
    if (val === undefined) throw new Error(`Missing value for --${key}`)
    if (key === 'ignore') flags.ignore.push(val)
    else flags[key] = val
  }
  return { pos, flags }
}

function parseHostPort(spec) {
  const idx = spec.lastIndexOf(':')
  if (idx === -1) throw new Error(`Expected host:port, got "${spec}"`)
  const host = spec.slice(0, idx) || '127.0.0.1'
  const port = Number(spec.slice(idx + 1))
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port in "${spec}"`)
  }
  return { host, port }
}

async function runServe(pos, flags) {
  const projectDir = pos[1]
  if (!projectDir) {
    console.error('Error: serve requires <project-dir>')
    process.exit(1)
  }

  const relayLink = flags.relay || process.env.KETTU_RELAY_LINK || null
  const execPolicy = flags['allow-exec'] ? 'all' : flags['exec-policy'] || 'off'
  if (!['off', 'safe', 'all'].includes(execPolicy)) {
    throw new Error(`Invalid --exec-policy "${execPolicy}" (expected off, safe, or all)`)
  }

  let directListen = null
  if (flags.listen) {
    directListen = parseHostPort(flags.listen)
  } else if (!relayLink && flags.kettuBusPort === undefined) {
    // Default to a loopback/LAN WebSocket listener when no relay/bus was specified.
    directListen = { host: '0.0.0.0', port: 0 }
  }

  const server = new WorkspaceServer({
    projectDir,
    relayLink,
    relayToken: flags['relay-token'] || null,
    directListen,
    directAdvertiseUrl: flags.advertise || null,
    kettuBus:
      flags.kettuBusPort !== undefined
        ? {
            port: flags.kettuBusPort,
            token: flags['kettu-bus-token'],
            hostId: flags['kettu-host-id'],
          }
        : null,
    execPolicy,
    includeSecrets: Boolean(flags['include-secrets']),
    extraIgnore: flags.ignore,
    worktree: Boolean(flags.worktree),
    name: flags.name,
  })

  server.on('peerConnected', ({ via }) => {
    if (!flags.json) console.error(`[serve] Remote peer connected via ${via}`)
  })
  server.on('peerDisconnected', ({ via }) => {
    if (!flags.json) console.error(`[serve] Remote peer disconnected (${via})`)
  })
  server.on('conflict', (ev) => {
    console.error(`[serve] Conflict preserved: ${JSON.stringify(ev)}`)
  })
  server.on('authError', (err, { via }) => {
    console.error(`[serve] Rejected unauthorized peer (${via}): ${err.message}`)
  })
  server.on('error', (err) => {
    console.error(`[serve] Error: ${err.message}`)
  })

  const info = await server.start()
  if (flags.json) {
    console.log(JSON.stringify(info))
  } else {
    console.log(`Sharing local workspace: ${info.projectDir}`)
    if (info.worktree) {
      console.log(`Isolated Git worktree branch: ${info.worktree.branch}`)
    }
    console.log(`Exec policy: ${execPolicy}`)
    if (relayLink) console.log(`Relay connected: ${new URL(relayLink).origin}`)
    if (info.directAddress) {
      console.log(`Direct WebSocket listening: ${info.directAddress.host}:${info.directAddress.port}`)
    }
    if (info.kettuBus) {
      console.log(`Kettu Bus bridge: http://${info.kettuBus.host}:${info.kettuBus.port} (token: ${info.kettuBus.token})`)
    }
    console.log('')
    console.log('Run this command on your Mac Mini (where Claude Code runs):')
    console.log(`  node remote-workspace/bin/remote-workspace.mjs mount "${info.pairLink}"`)
    console.log('')
  }

  const shutdown = async () => {
    await server.stop()
    process.exit(0)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

async function runMount(pos, flags) {
  const pairLink = pos[1]
  if (!pairLink) {
    console.error('Error: mount requires <pair-link>')
    process.exit(1)
  }
  const decoded = decodePairLink(pairLink)
  const safeName = (decoded.name || decoded.hostId).replace(/[^a-zA-Z0-9._-]/g, '_')
  const mirrorDir = pos[2] || path.join(os.homedir(), 'kettu-remote-workspaces', safeName)

  const mount = new WorkspaceMount({
    pairLink,
    mirrorDir,
    kettuBus:
      flags.kettuBusPort !== undefined
        ? { port: flags.kettuBusPort, token: flags['kettu-bus-token'] }
        : null,
    cleanupOnStop: Boolean(flags.cleanup),
  })

  mount.on('connected', ({ via }) => {
    if (!flags.json) console.error(`[mount] Connected to local machine via ${via}`)
  })
  mount.on('disconnected', (code, reason) => {
    if (!flags.json) console.error(`[mount] Disconnected (${code} ${reason}); reconnecting...`)
  })
  mount.on('conflict', (ev) => {
    console.error(`[mount] Conflict preserved: ${JSON.stringify(ev)}`)
  })
  mount.on('error', (err) => {
    console.error(`[mount] Error: ${err.message}`)
  })

  const status = await mount.start()
  if (flags.json) {
    console.log(JSON.stringify(status))
  } else {
    console.log(`Mounted "${status.projectName}" at: ${status.mirrorDir}`)
    console.log(`Transport: ${status.via} (end-to-end encrypted)`)
    if (status.hostInfo) {
      console.log(
        `Local host: ${status.hostInfo.hostname} (${status.hostInfo.platform}/${status.hostInfo.arch}), exec policy: ${status.hostInfo.execPolicy}`,
      )
    }
    console.log('')
    console.log('Open Claude Code in the mirror directory:')
    console.log(`  cd "${status.mirrorDir}" && claude`)
    console.log('')
  }

  const shutdown = async () => {
    await mount.stop()
    process.exit(0)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

async function runStatus() {
  const mounts = await listRegisteredMounts(defaultStateDir())
  if (mounts.length === 0) {
    console.log('No active Remote Workspace mounts on this machine.')
    return
  }
  for (const m of mounts) {
    try {
      const live = await callMountIpc(m, 'workspace_status', {}, 5_000)
      console.log(
        `- ${live.projectName} (${live.mirrorDir}) | ${live.connected ? `connected via ${live.via}` : 'disconnected'} | RTT ${live.rttMs ?? '?'} ms | exec: ${live.hostInfo?.execPolicy ?? 'unknown'}`,
      )
    } catch (err) {
      console.log(`- ${m.projectName} (${m.mirrorDir}) | stale/offline (${err.message})`)
    }
  }
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2))
  const cmd = pos[0]
  if (!cmd || flags.help || cmd === 'help') {
    printUsage()
    return
  }
  if (cmd === 'serve') {
    await runServe(pos, flags)
  } else if (cmd === 'mount') {
    await runMount(pos, flags)
  } else if (cmd === 'status') {
    await runStatus()
  } else {
    console.error(`Unknown command: ${cmd}`)
    printUsage()
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
