#!/usr/bin/env node
// Zero-dependency MCP stdio server for Remote Workspace.
// Launched by Claude Code or Kettu's MCP Router (`mcp.json`).
// Automatically discovers the active mounted workspace matching `process.cwd()` (or explicit
// `mirrorDir` / single active mount) via `mounts.json` and proxies tool calls over the local
// 0600 IPC socket to the encrypted Relay / Direct / Kettu Bus tunnel.

import { callMountIpc, defaultStateDir, findMountForCwd, listRegisteredMounts } from '../lib/session.mjs'

const SERVER_INFO = {
  name: 'remote-workspace',
  version: '1.0.1',
}

const TOOLS = [
  {
    name: 'workspace_status',
    description:
      'Inspect the active Remote Workspace bridge: connection state, transport path (direct, relay, or kettu-bus), RTT latency, host OS, exec policy, mirror path, and sync counters.',
    inputSchema: {
      type: 'object',
      properties: {
        mirrorDir: {
          type: 'string',
          description: 'Optional mirror directory path. Omit to auto-detect from the current working directory.',
        },
      },
    },
  },
  {
    name: 'workspace_sync',
    description:
      'Immediately flush all pending file edits between this mirror workspace and the developer local machine and wait for host confirmation.',
    inputSchema: {
      type: 'object',
      properties: {
        mirrorDir: {
          type: 'string',
          description: 'Optional mirror directory path. Omit to auto-detect from current working directory.',
        },
      },
    },
  },
  {
    name: 'local_exec',
    description:
      'Run a build, test, git, or development command directly on the developer local machine inside the real project folder. Automatically flushes pending edits to the local machine before running and syncs generated files back afterward.',
    inputSchema: {
      type: 'object',
      required: ['command'],
      properties: {
        command: {
          type: 'string',
          description: 'Command to execute on the developer local machine inside the project root.',
        },
        cwd: {
          type: 'string',
          description: 'Optional relative subdirectory inside the project root.',
        },
        timeoutMs: {
          type: 'number',
          description: 'Optional timeout in milliseconds (1000 to 600000, default 60000).',
        },
        mirrorDir: {
          type: 'string',
          description: 'Optional mirror directory path. Omit to auto-detect from current working directory.',
        },
      },
    },
  },
  {
    name: 'local_git_status',
    description:
      'Inspect the real Git repository status (`git status --porcelain=v1 -b` and `HEAD`) on the developer local machine after flushing pending edits.',
    inputSchema: {
      type: 'object',
      properties: {
        mirrorDir: {
          type: 'string',
          description: 'Optional mirror directory path. Omit to auto-detect from current working directory.',
        },
      },
    },
  },
  {
    name: 'local_read_file',
    description:
      'Read a file directly from the developer local machine (useful for gitignored files or build artifacts not mirrored to this machine).',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: {
          type: 'string',
          description: 'POSIX relative path inside the project root.',
        },
        startLine: {
          type: 'number',
          description: 'Optional 1-based inclusive starting line.',
        },
        endLine: {
          type: 'number',
          description: 'Optional 1-based inclusive ending line.',
        },
        mirrorDir: {
          type: 'string',
          description: 'Optional mirror directory path.',
        },
      },
    },
  },
  {
    name: 'local_list_files',
    description: 'List directory entries directly on the developer local machine inside the project root.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: {
          type: 'string',
          description: 'Optional relative subdirectory (omit for project root).',
        },
        maxEntries: {
          type: 'number',
          description: 'Maximum entries to return (default 200, max 1000).',
        },
        mirrorDir: {
          type: 'string',
          description: 'Optional mirror directory path.',
        },
      },
    },
  },
]

async function resolveMount(args = {}) {
  const stateDir = defaultStateDir()
  const targetDir = typeof args.mirrorDir === 'string' && args.mirrorDir.trim() ? args.mirrorDir.trim() : process.cwd()
  const matched = await findMountForCwd(targetDir, stateDir)
  if (matched) return matched

  const all = await listRegisteredMounts(stateDir)
  if (all.length === 1) return all[0]
  if (all.length === 0) {
    throw new Error(
      'No active Remote Workspace mount found. Start `remote-workspace serve <local-project>` on your local computer and `remote-workspace mount <pair-link> <mirror-dir>` on this machine first.',
    )
  }
  const paths = all.map((m) => m.mirrorDir).join(', ')
  throw new Error(`Multiple mounts are active (${paths}). Pass "mirrorDir" or run inside one of those directories.`)
}

async function handleToolCall(name, args = {}) {
  const mount = await resolveMount(args)
  switch (name) {
    case 'workspace_status': {
      const status = await callMountIpc(mount, 'workspace_status', {}, 10_000)
      const all = await listRegisteredMounts(defaultStateDir())
      return { ...status, activeMountsCount: all.length }
    }
    case 'workspace_sync':
      return callMountIpc(mount, 'workspace_sync', {}, 35_000)
    case 'local_exec': {
      const timeoutMs = Number(args.timeoutMs) || 60_000
      return callMountIpc(
        mount,
        'local_exec',
        { command: args.command, cwd: args.cwd, timeoutMs },
        timeoutMs + 25_000,
      )
    }
    case 'local_git_status':
      return callMountIpc(mount, 'local_git_status', {}, 20_000)
    case 'local_read_file':
      return callMountIpc(
        mount,
        'local_read_file',
        { relPath: args.path, startLine: args.startLine, endLine: args.endLine },
        20_000,
      )
    case 'local_list_files':
      return callMountIpc(
        mount,
        'local_list_files',
        { subDir: args.dir ?? '', maxEntries: args.maxEntries },
        20_000,
      )
    default:
      throw new Error(`Unknown tool: ${name}`)
  }
}

let useContentLength = false

function sendJsonRpc(msg) {
  const body = JSON.stringify(msg)
  if (useContentLength) {
    const bytes = Buffer.byteLength(body, 'utf8')
    process.stdout.write(`Content-Length: ${bytes}\r\n\r\n${body}`)
  } else {
    process.stdout.write(`${body}\n`)
  }
}

async function handleRequest(msg) {
  const { id, method, params } = msg
  // Notifications have no id and expect no reply.
  const isNotification = id === undefined || id === null

  try {
    if (method === 'initialize') {
      const clientVersion = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18'
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: clientVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      })
      return
    }

    if (method === 'notifications/initialized' || method === 'initialized') {
      return
    }

    if (method === 'ping') {
      if (!isNotification) sendJsonRpc({ jsonrpc: '2.0', id, result: {} })
      return
    }

    if (method === 'tools/list') {
      sendJsonRpc({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
      return
    }

    if (method === 'tools/call') {
      const toolName = params?.name
      const toolArgs = params?.arguments ?? {}
      try {
        const data = await handleToolCall(toolName, toolArgs)
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
            isError: data && data.denied === true ? true : false,
          },
        })
      } catch (err) {
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
            isError: true,
          },
        })
      }
      return
    }

    if (!isNotification) {
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      })
    }
  } catch (err) {
    if (!isNotification) {
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      })
    }
  }
}

// Parse both newline-delimited JSON-RPC (standard MCP stdio) and Content-Length framed JSON-RPC.
let inputBuf = Buffer.alloc(0)

function drainInput() {
  for (;;) {
    // Trim leading whitespace/newlines when scanning for next message.
    while (inputBuf.length > 0 && (inputBuf[0] === 0x0a || inputBuf[0] === 0x0d)) {
      inputBuf = inputBuf.subarray(1)
    }
    if (inputBuf.length === 0) return

    const headProbe = inputBuf.subarray(0, 16).toString('ascii')
    if (/^Content-Length:/i.test(headProbe)) {
      useContentLength = true
      const sep = inputBuf.indexOf('\r\n\r\n')
      if (sep === -1) return
      const headers = inputBuf.subarray(0, sep).toString('ascii')
      const match = /Content-Length:\s*(\d+)/i.exec(headers)
      if (!match) {
        inputBuf = inputBuf.subarray(sep + 4)
        continue
      }
      const len = Number(match[1])
      if (inputBuf.length < sep + 4 + len) return
      const payload = inputBuf.subarray(sep + 4, sep + 4 + len).toString('utf8')
      inputBuf = inputBuf.subarray(sep + 4 + len)
      try {
        handleRequest(JSON.parse(payload))
      } catch {
        // ignore malformed JSON
      }
      continue
    }

    const nl = inputBuf.indexOf(0x0a)
    if (nl === -1) return
    const line = inputBuf.subarray(0, nl).toString('utf8').trim()
    inputBuf = inputBuf.subarray(nl + 1)
    if (!line) continue
    try {
      handleRequest(JSON.parse(line))
    } catch {
      // ignore malformed JSON
    }
  }
}

process.stdin.on('data', (chunk) => {
  inputBuf = inputBuf.length === 0 ? chunk : Buffer.concat([inputBuf, chunk])
  drainInput()
})

process.stdin.on('end', () => {
  process.exit(0)
})
