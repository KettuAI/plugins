import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { loadPlugin } from '../test-support/harness.mjs'
import {
  decodePairLink,
  deriveHostId,
  ed25519PublicFromRaw,
  encodePairLink,
  EncryptedChannel,
  generateIdentity,
  generatePairingSecret,
  parseRelayLink,
  signRelayChallenge,
} from '../remote-workspace/lib/crypto.mjs'
import { checkExecPolicy, LocalExecBridge, shellInvocation } from '../remote-workspace/lib/exec-bridge.mjs'
import { createIgnoreMatcher, resolveContainedPath } from '../remote-workspace/lib/ignore.mjs'
import { discoverRelay } from '../remote-workspace/lib/relay-protocol.mjs'
import { WorkspaceMount, WorkspaceServer } from '../remote-workspace/lib/session.mjs'
import { createWebSocketServer } from '../remote-workspace/lib/ws.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const MCP_SERVER_BIN = path.join(ROOT, 'remote-workspace', 'bin', 'mcp-server.mjs')

async function makeTempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

async function waitFor(predicate, timeoutMs = 8_000, intervalMs = 50) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const res = await predicate()
    if (res) return res
    if (Date.now() >= deadline) throw new Error('Timed out waiting for condition')
    await new Promise((r) => setTimeout(r, intervalMs))
  }
}

/**
 * Minimal in-process Kettu Relay Protocol 1 server (exact wire format from PROTOCOL.md)
 * used for self-contained E2E tests verifying Ed25519 challenge-response, /accept/<token>,
 * /connect -> joined, and opaque 64 KiB binary frame forwarding.
 */
async function startMockKettuRelay(accessKey = 'krk_test_access_key_0123456789abcdef') {
  const hosts = new Map() // hostId -> { ws, waiting: Map<token, deviceWs> }
  const httpServer = http.createServer((req, res) => {
    if (req.url === '/v1') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          relay: 'kettu',
          protocol: 1,
          regions: [],
          features: ['access-key', 'drain'],
          version: '0.2.0-test',
        }),
      )
      return
    }
    res.writeHead(404)
    res.end('Not found')
  })

  const wss = createWebSocketServer({ server: httpServer, maxPayloadBytes: 64 * 1024 })
  let forwardedBytes = 0
  let forwardedFrames = 0
  let origin = ''

  wss.on('connection', (ws, req) => {
    const urlPath = req.url || ''
    const hostMatch = /^\/v1\/hosts\/([a-z2-7]{26})$/.exec(urlPath)
    if (hostMatch) {
      const hostId = hostMatch[1]
      const nonce = crypto.randomBytes(32).toString('base64url')
      ws.sendText(JSON.stringify({ type: 'challenge', nonce }))
      let authed = false
      ws.on('message', (data, isBinary) => {
        if (isBinary) return
        if (data === 'ping') {
          ws.sendText('pong')
          return
        }
        const msg = JSON.parse(data)
        if (!authed && msg.type === 'sign-in') {
          const pubRaw = Buffer.from(msg.publicKey, 'base64url')
          if (deriveHostId(pubRaw) !== hostId || msg.token !== accessKey) {
            ws.close(4401, 'unauthorized')
            return
          }
          const pubKey = ed25519PublicFromRaw(pubRaw)
          const signed = Buffer.from(`kettu-relay/1\n${origin}\n${hostId}\n${nonce}`, 'utf8')
          const ok = crypto.verify(null, signed, pubKey, Buffer.from(msg.signature, 'base64url'))
          if (!ok) {
            ws.close(4401, 'bad signature')
            return
          }
          authed = true
          hosts.set(hostId, { ws, waiting: new Map() })
          ws.sendText(JSON.stringify({ type: 'ready' }))
        }
      })
      ws.on('close', () => {
        if (hosts.get(hostId)?.ws === ws) hosts.delete(hostId)
      })
      return
    }

    const connectMatch = /^\/v1\/hosts\/([a-z2-7]{26})\/connect$/.exec(urlPath)
    if (connectMatch) {
      const hostId = connectMatch[1]
      ws.once('message', (data, isBinary) => {
        if (isBinary) return
        const msg = JSON.parse(data)
        if (msg.type !== 'connect') {
          ws.close(4400, 'malformed')
          return
        }
        const entry = hosts.get(hostId)
        if (!entry) {
          ws.close(4404, 'offline')
          return
        }
        const acceptToken = crypto.randomBytes(24).toString('base64url')
        entry.waiting.set(acceptToken, ws)
        entry.ws.sendText(JSON.stringify({ type: 'incoming', token: acceptToken }))
      })
      return
    }

    const acceptMatch = /^\/v1\/hosts\/([a-z2-7]{26})\/accept\/([^/]+)$/.exec(urlPath)
    if (acceptMatch) {
      const hostId = acceptMatch[1]
      const token = decodeURIComponent(acceptMatch[2])
      const entry = hosts.get(hostId)
      const deviceWs = entry?.waiting.get(token)
      if (!deviceWs) {
        ws.close(4404, 'unknown accept token')
        return
      }
      entry.waiting.delete(token)
      deviceWs.sendText(JSON.stringify({ type: 'joined' }))

      // Blindly forward binary frames in both directions (relay sees only ciphertext).
      ws.on('message', (data, isBinary) => {
        if (isBinary && deviceWs.open) {
          forwardedFrames++
          forwardedBytes += data.length
          deviceWs.sendBinary(data)
        }
      })
      deviceWs.on('message', (data, isBinary) => {
        if (isBinary && ws.open) {
          forwardedFrames++
          forwardedBytes += data.length
          ws.sendBinary(data)
        }
      })
      ws.on('close', () => deviceWs.close(1000))
      deviceWs.on('close', () => ws.close(1000))
    }
  })

  const addr = await wss.listen(0, '127.0.0.1')
  origin = `http://127.0.0.1:${addr.port}`
  return {
    origin,
    accessKey,
    relayLink: `${origin}#key=${accessKey}`,
    stats: () => ({ forwardedFrames, forwardedBytes }),
    close: () => wss.close(),
  }
}

test('crypto: Ed25519 hostId, relay challenge signature, pairing link, and E2EE chunked handshake', async () => {
  const id = generateIdentity()
  assert.match(id.hostId, /^[a-z2-7]{26}$/)

  const sig = signRelayChallenge({
    ed25519PrivateKey: id.ed25519PrivateKey,
    origin: 'https://relay.example.com',
    hostId: id.hostId,
    nonce: 'nonce-123',
  })
  const verified = crypto.verify(
    null,
    Buffer.from(`kettu-relay/1\nhttps://relay.example.com\n${id.hostId}\nnonce-123`, 'utf8'),
    ed25519PublicFromRaw(id.ed25519PublicRaw),
    Buffer.from(sig, 'base64url'),
  )
  assert.equal(verified, true)

  const parsedRelay = parseRelayLink('https://203.0.113.7#key=krk_abc&pin=pin123')
  assert.deepEqual(parsedRelay, { origin: 'https://203.0.113.7', key: 'krk_abc', pin: 'pin123' })

  const secret = generatePairingSecret()
  const link = encodePairLink({
    hostId: id.hostId,
    x25519PublicRaw: id.x25519PublicRaw,
    secret,
    relayOrigin: 'https://relay.example.com',
    directUrl: 'ws://192.168.1.5:9876/ws',
    name: 'demo-app',
  })
  const decoded = decodePairLink(link)
  assert.equal(decoded.hostId, id.hostId)
  assert.equal(decoded.relayOrigin, 'https://relay.example.com')
  assert.equal(decoded.directUrl, 'ws://192.168.1.5:9876/ws')
  assert.equal(decoded.name, 'demo-app')

  // Full mutual handshake + large multi-chunk message (> 150 KiB, strictly < 64 KiB per wire frame)
  const wireFrames = []
  let serverCh
  const clientCh = new EncryptedChannel({
    role: 'initiator',
    hostId: id.hostId,
    secretBytes: decoded.secretBytes,
    peerX25519PublicRaw: decoded.x25519PublicRaw,
    sendRaw: (buf) => {
      assert.ok(buf.length < 64 * 1024, `wire frame ${buf.length} must stay under 64 KiB relay cap`)
      wireFrames.push(buf)
      queueMicrotask(() => serverCh.handleRawFrame(buf))
    },
  })
  serverCh = new EncryptedChannel({
    role: 'responder',
    hostId: id.hostId,
    secretBytes: decoded.secretBytes,
    localX25519PrivateKey: id.x25519PrivateKey,
    localX25519PublicRaw: id.x25519PublicRaw,
    sendRaw: (buf) => {
      assert.ok(buf.length < 64 * 1024)
      queueMicrotask(() => clientCh.handleRawFrame(buf))
    },
  })

  clientCh.startHandshake()
  await Promise.all([clientCh.ready, serverCh.ready])

  const received = []
  serverCh.on('message', (buf) => received.push(buf))
  const bigPayload = crypto.randomBytes(180 * 1024)
  clientCh.sendMessage(bigPayload)
  await waitFor(() => received.length === 1)
  assert.equal(Buffer.compare(received[0], bigPayload), 0)
  assert.ok(wireFrames.length >= 4, 'large payload should be split into multiple encrypted chunks')

  // Wrong pairing secret must fail authentication immediately
  const badSecret = Buffer.from(generatePairingSecret(), 'base64url')
  let rejectedServer
  const badClient = new EncryptedChannel({
    role: 'initiator',
    hostId: id.hostId,
    secretBytes: badSecret,
    peerX25519PublicRaw: decoded.x25519PublicRaw,
    sendRaw: (buf) => queueMicrotask(() => rejectedServer.handleRawFrame(buf)),
  })
  rejectedServer = new EncryptedChannel({
    role: 'responder',
    hostId: id.hostId,
    secretBytes: decoded.secretBytes,
    localX25519PrivateKey: id.x25519PrivateKey,
    localX25519PublicRaw: id.x25519PublicRaw,
    sendRaw: (buf) => queueMicrotask(() => badClient.handleRawFrame(buf)),
  })
  rejectedServer.on('error', () => {})
  badClient.on('error', () => {})
  badClient.startHandshake()
  await assert.rejects(rejectedServer.ready, /Authentication failed/)
})

test('security: path containment blocks traversal and symlink escapes; ignore & exec policy enforce boundaries', async () => {
  const root = await makeTempDir('kettu-rw-sec-')
  const outside = await makeTempDir('kettu-rw-out-')
  try {
    const rootReal = await fs.realpath(root)
    await fs.writeFile(path.join(outside, 'secret.txt'), 'top-secret')
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(rootReal, 'escape-link'))

    await assert.rejects(resolveContainedPath(rootReal, '../etc/passwd'), /Unsafe path/)
    await assert.rejects(resolveContainedPath(rootReal, '/etc/passwd'), /Unsafe path/)
    await assert.rejects(resolveContainedPath(rootReal, 'a\\b'), /Unsafe path/)
    await assert.rejects(resolveContainedPath(rootReal, 'escape-link'), /Symlink access refused/)

    const okPath = await resolveContainedPath(rootReal, 'src/index.ts')
    assert.equal(okPath, path.join(rootReal, 'src', 'index.ts'))

    const matcher = createIgnoreMatcher({ gitignoreText: '*.log\nbuild-cache/\n' })
    assert.equal(matcher('node_modules/pkg/index.js'), true)
    assert.equal(matcher('.git/config'), true)
    assert.equal(matcher('.env'), true)
    assert.equal(matcher('certs/private.pem'), true)
    assert.equal(matcher('debug.log'), true)
    assert.equal(matcher('build-cache/out.bin'), true)
    assert.equal(matcher('src/app.ts'), false)

    assert.equal(checkExecPolicy('git status', 'off').allowed, false)
    assert.equal(checkExecPolicy('git status', 'safe').allowed, true)
    assert.equal(checkExecPolicy('git status && rm -rf /', 'safe').allowed, false)
    assert.equal(checkExecPolicy('rm -rf /tmp/foo', 'safe').allowed, false)
    assert.equal(checkExecPolicy('echo hello', 'all').allowed, true)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
    await fs.rm(outside, { recursive: true, force: true })
  }
})

test('local_exec: Windows gets the command verbatim inside one outer pair of quotes, other systems are unchanged', () => {
  const command = '"C:\\Program Files\\nodejs\\node.exe" -p "1 + 2" "notes with spaces.txt"'
  assert.deepEqual(shellInvocation(command, 'win32'), {
    file: 'cmd.exe',
    args: ['/s', '/c', `"${command}"`],
    options: { windowsVerbatimArguments: true },
  })
  for (const platform of ['darwin', 'linux']) {
    assert.deepEqual(shellInvocation(command, platform), { file: '/bin/sh', args: ['-lc', command], options: {} })
  }
})

// Runs in the system's own shell, so on Windows it covers cmd.exe itself.
test('local_exec: quoted program paths and arguments reach the program intact', async () => {
  const root = await makeTempDir('kettu-rw-exec-')
  try {
    const script = path.join(root, 'dir with spaces', 'print args.cjs')
    await fs.mkdir(path.dirname(script))
    await fs.writeFile(script, 'console.log(JSON.stringify(process.argv.slice(2)))\n')
    const bridge = new LocalExecBridge({ rootDir: root, execPolicy: 'all' })

    const sum = await bridge.exec({ command: `"${process.execPath}" -p "1 + 2"` })
    assert.equal(sum.stdout.trim(), '3', sum.stderr)

    const args = await bridge.exec({ command: `"${process.execPath}" "${script}" "notes with spaces.txt" plain` })
    assert.equal(args.ok, true, args.stderr)
    assert.deepEqual(JSON.parse(args.stdout), ['notes with spaces.txt', 'plain'])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('E2E via Kettu Relay Protocol 1: bidirectional sync, conflict preservation, and MCP stdio local_exec', async () => {
  const relay = await startMockKettuRelay()
  const localDir = await makeTempDir('kettu-rw-local-')
  const mirrorDir = await makeTempDir('kettu-rw-mirror-')
  const stateDir = await makeTempDir('kettu-rw-state-')
  let server
  let mount
  let mcpChild

  try {
    const info = await discoverRelay(relay.origin)
    assert.equal(info.relay, 'kettu')
    assert.equal(info.protocol, 1)

    // Initialize a real git repo in localDir with normal files, .env, and node_modules.
    execFileSync('git', ['init', '-b', 'main'], { cwd: localDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: localDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: localDir, stdio: 'ignore' })
    await fs.mkdir(path.join(localDir, 'src'), { recursive: true })
    await fs.mkdir(path.join(localDir, 'node_modules', 'dep'), { recursive: true })
    await fs.writeFile(path.join(localDir, 'src', 'app.js'), 'export const answer = 41\n')
    await fs.writeFile(path.join(localDir, '.env'), 'SECRET_TOKEN=must-not-sync\n')
    await fs.writeFile(path.join(localDir, 'node_modules', 'dep', 'index.js'), 'ignored\n')
    execFileSync('git', ['add', 'src/app.js'], { cwd: localDir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: localDir, stdio: 'ignore' })

    server = new WorkspaceServer({
      projectDir: localDir,
      relayLink: relay.relayLink,
      execPolicy: 'all',
      stateDir,
      name: 'demo-repo',
    })
    const serveInfo = await server.start()
    assert.ok(serveInfo.pairLink.startsWith('kettu-rw://v1#'))

    mount = new WorkspaceMount({
      pairLink: serveInfo.pairLink,
      mirrorDir,
      stateDir,
    })
    const mountStatus = await mount.start()
    assert.equal(mountStatus.via, 'relay')
    assert.equal(mountStatus.connected, true)

    // 1. Initial sync landed src/app.js on Mac Mini mirror, but excluded .env and node_modules.
    assert.equal(await fs.readFile(path.join(mirrorDir, 'src', 'app.js'), 'utf8'), 'export const answer = 41\n')
    await assert.rejects(fs.access(path.join(mirrorDir, '.env')))
    await assert.rejects(fs.access(path.join(mirrorDir, 'node_modules')))

    // 2. Reverse edit: Mac Mini (Claude Code) modifies src/app.js and creates src/helper.js -> syncs to Local Machine!
    await fs.writeFile(path.join(mirrorDir, 'src', 'app.js'), 'export const answer = 42\n')
    await fs.writeFile(path.join(mirrorDir, 'src', 'helper.js'), 'export const ok = true\n')
    await mount.flushSync()

    assert.equal(await fs.readFile(path.join(localDir, 'src', 'app.js'), 'utf8'), 'export const answer = 42\n')
    assert.equal(await fs.readFile(path.join(localDir, 'src', 'helper.js'), 'utf8'), 'export const ok = true\n')

    // 3. Forward edit: Local Machine edits src/helper.js -> syncs back to Mac Mini!
    await fs.writeFile(path.join(localDir, 'src', 'helper.js'), 'export const ok = "from-local"\n')
    await waitFor(async () => {
      const content = await fs.readFile(path.join(mirrorDir, 'src', 'helper.js'), 'utf8').catch(() => '')
      return content === 'export const ok = "from-local"\n'
    })

    // 4. Spawn real bundled MCP server (`bin/mcp-server.mjs`) running with cwd = mirrorDir!
    mcpChild = spawn(process.execPath, [MCP_SERVER_BIN], {
      cwd: mirrorDir,
      env: { ...process.env, KETTU_RW_STATE_DIR: stateDir },
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    let stdoutBuf = ''
    const rpcWaiters = new Map()
    mcpChild.stdout.setEncoding('utf8')
    mcpChild.stdout.on('data', (chunk) => {
      stdoutBuf += chunk
      let nl
      while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, nl).trim()
        stdoutBuf = stdoutBuf.slice(nl + 1)
        if (!line) continue
        const msg = JSON.parse(line)
        const waiter = rpcWaiters.get(msg.id)
        if (waiter) {
          rpcWaiters.delete(msg.id)
          waiter(msg)
        }
      }
    })

    const mcpCall = (id, method, params = {}) =>
      new Promise((resolve) => {
        rpcWaiters.set(id, resolve)
        mcpChild.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })

    const initRes = await mcpCall(1, 'initialize', { protocolVersion: '2025-06-18' })
    assert.equal(initRes.result.serverInfo.name, 'remote-workspace')

    const toolsRes = await mcpCall(2, 'tools/list')
    const toolNames = toolsRes.result.tools.map((t) => t.name)
    assert.ok(toolNames.includes('local_exec'))
    assert.ok(toolNames.includes('local_git_status'))
    assert.ok(toolNames.includes('workspace_sync'))

    // Call local_git_status via MCP -> sees modified src/app.js and untracked src/helper.js on Local Machine!
    const gitRes = await mcpCall(3, 'tools/call', { name: 'local_git_status', arguments: {} })
    const gitData = JSON.parse(gitRes.result.content[0].text)
    assert.equal(gitData.isGitRepo, true)
    assert.match(gitData.status, /M src\/app\.js/)
    assert.match(gitData.status, /\?\? src\/helper\.js/)

    // Edit on Mac Mini, immediately call local_exec -> auto-flushes before executing and syncs generated output back!
    await fs.writeFile(path.join(mirrorDir, 'src', 'app.js'), 'export const answer = 99\n')
    const execRes = await mcpCall(4, 'tools/call', {
      name: 'local_exec',
      arguments: {
        command: 'node -e "const fs=require(\'fs\'); const t=fs.readFileSync(\'src/app.js\',\'utf8\'); fs.writeFileSync(\'generated.txt\', t.trim()); console.log(\'LOCAL_READ:\' + t.trim())"',
      },
    })
    const execData = JSON.parse(execRes.result.content[0].text)
    assert.equal(execData.ok, true)
    assert.match(execData.stdout, /LOCAL_READ:export const answer = 99/)
    assert.equal(await fs.readFile(path.join(mirrorDir, 'generated.txt'), 'utf8'), 'export const answer = 99')

    // Reading .env directly via local_read_file must still be blocked by default!
    const secretRes = await mcpCall(5, 'tools/call', {
      name: 'local_read_file',
      arguments: { path: '.env' },
    })
    assert.equal(secretRes.result.isError, true)
    assert.match(secretRes.result.content[0].text, /blocked/)

    // Verify relay actually carried encrypted frames.
    assert.ok(relay.stats().forwardedFrames > 4)
  } finally {
    mcpChild?.kill()
    await mount?.stop()
    await server?.stop()
    await relay.close()
    await fs.rm(localDir, { recursive: true, force: true })
    await fs.rm(mirrorDir, { recursive: true, force: true })
    await fs.rm(stateDir, { recursive: true, force: true })
  }
})

test('Kettu Tier 2 plugin script: status page, tools, and bidirectional Kettu Bus remote.stream bridging', async () => {
  const plugin = loadPlugin('remote-workspace', {
    settings: { bridgeUrl: 'http://127.0.0.1:48720', relayLink: 'https://relay.example.com' },
    secrets: { bridgeToken: 'secret-bus-tok' },
    remoteHosts: () => [
      { id: 'host-mini', name: 'Mac Mini', platform: 'darwin', online: true },
      { id: 'host-dev', name: 'Linux Box', platform: 'linux', online: false },
    ],
  })

  // Status detail view renders paired hosts and quick-start commands.
  const view = await plugin.hook('view.data', { view: 'status' })
  assert.equal(view.kind, 'detail')
  assert.ok(view.fields.some((f) => f.value.includes('Mac Mini')))
  assert.ok(view.fields.some((f) => f.value.includes('https://relay.example.com')))

  // Action connects the loopback WebSocket with Bearer auth.
  const actRes = await plugin.hook('action.run', { action: 'reconnect_bus' })
  assert.match(actRes.notice, /Connected/)
  const [sockId, sock] = [...plugin.wsSockets.entries()][0]
  assert.equal(sock.url, 'ws://127.0.0.1:48720/kettu-bus')
  assert.equal(sock.headers.Authorization, 'Bearer secret-bus-tok')

  await plugin.emit('network.ws.open', { id: sockId })

  // Local daemon asks plugin to send encrypted frame to paired host via Kettu `remote.stream.send`.
  await plugin.emit('network.ws.message', {
    id: sockId,
    encoding: 'text',
    data: JSON.stringify({ type: 'send_remote', hostId: 'host-mini', connId: 'c1', b64: 'AQID' }),
  })
  assert.equal(plugin.remoteSent.length, 1)
  assert.deepEqual(plugin.remoteSent[0], {
    hostId: 'host-mini',
    channel: 'ws-bridge',
    payload: { type: 'frame', connId: 'c1', b64: 'AQID' },
  })

  // Inbound `remote.message` from Mac Mini gets forwarded back over loopback WS to local daemon.
  await plugin.emit('remote.message', {
    fromHostId: 'host-mini',
    channel: 'ws-bridge',
    payload: { type: 'frame', connId: 'c1', b64: 'BAUG' },
  })
  const forwarded = plugin.wsSent.find((f) => f.data.includes('"remote_frame"'))
  assert.ok(forwarded)
  assert.deepEqual(JSON.parse(forwarded.data), {
    type: 'remote_frame',
    fromHostId: 'host-mini',
    connId: 'c1',
    b64: 'BAUG',
  })

  // Tools return accurate status and paired hosts.
  const statusTool = await plugin.tool('bridge_status', {})
  assert.equal(statusTool.busState, 'connected')
  assert.equal(statusTool.forwardedOut, 1)
  assert.equal(statusTool.forwardedIn, 1)

  const hostsTool = await plugin.tool('bridge_hosts', {})
  assert.equal(hostsTool.hosts.length, 2)
})

test('E2E via Kettu Bus (remote.stream) + conflict preservation + Git worktree isolation', async () => {
  const localDir = await makeTempDir('kettu-rw-bus-local-')
  const mirrorDir = await makeTempDir('kettu-rw-bus-mirror-')
  const stateDir = await makeTempDir('kettu-rw-bus-state-')
  let server
  let mount
  let wsLocalToPlugin
  let wsMiniToPlugin

  try {
    // Init local git repo with dirty file in main checkout to verify --worktree isolation.
    execFileSync('git', ['init', '-b', 'main'], { cwd: localDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: localDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: localDir, stdio: 'ignore' })
    await fs.writeFile(path.join(localDir, 'shared.txt'), 'v1\n')
    execFileSync('git', ['add', 'shared.txt'], { cwd: localDir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: localDir, stdio: 'ignore' })
    await fs.writeFile(path.join(localDir, 'uncommitted-local.txt'), 'do-not-touch\n')

    server = new WorkspaceServer({
      projectDir: localDir,
      kettuBus: { port: 0, token: 'tok-local', hostId: 'kettu-host-local' },
      execPolicy: 'safe',
      worktree: true,
      stateDir,
    })
    const serveInfo = await server.start()
    assert.ok(serveInfo.worktree?.branch?.startsWith('kettu-remote/'))

    // Mount configured with kettuBus bridge (no relay, no direct -> must traverse kettu-bus!).
    mount = new WorkspaceMount({
      pairLink: serveInfo.pairLink,
      mirrorDir,
      kettuBus: { port: 0, token: 'tok-mini' },
      stateDir,
    })

    // Start local kettuBus on mount before connecting, then wire both loopback buses together
    // just as two Kettu hosts' `sh.kettu/main.js` scripts relay `remote.stream.send` <-> `remote.message`.
    const { KettuBusBridge } = await import('../remote-workspace/lib/transport.mjs')
    const { connectWebSocket } = await import('../remote-workspace/lib/ws.mjs')
    mount.kettuBus = new KettuBusBridge({ port: 0, token: 'tok-mini' })
    const miniBusInfo = await mount.kettuBus.start()
    mount.kettuBusOpts = null // already started

    wsLocalToPlugin = await connectWebSocket(`ws://127.0.0.1:${serveInfo.kettuBus.port}/kettu-bus`, {
      headers: { Authorization: 'Bearer tok-local' },
    })
    wsMiniToPlugin = await connectWebSocket(`ws://127.0.0.1:${miniBusInfo.port}/kettu-bus`, {
      headers: { Authorization: 'Bearer tok-mini' },
    })

    // Simulate Kettu Data Lane `remote.stream` relay between Host A (local) and Host B (Mac Mini).
    wsMiniToPlugin.on('message', (data) => {
      const msg = JSON.parse(data)
      if (msg.type === 'send_remote') {
        wsLocalToPlugin.sendText(
          JSON.stringify({ type: 'remote_frame', fromHostId: 'kettu-host-mini', connId: msg.connId, b64: msg.b64 }),
        )
      }
    })
    wsLocalToPlugin.on('message', (data) => {
      const msg = JSON.parse(data)
      if (msg.type === 'send_remote') {
        wsMiniToPlugin.sendText(
          JSON.stringify({ type: 'remote_frame', fromHostId: 'kettu-host-local', connId: msg.connId, b64: msg.b64 }),
        )
      }
    })

    const status = await mount.start()
    assert.equal(status.via, 'kettu-bus')
    assert.equal(status.connected, true)

    // Worktree isolation: mirror sees committed shared.txt, NOT main checkout's dirty uncommitted-local.txt.
    assert.equal(await fs.readFile(path.join(mirrorDir, 'shared.txt'), 'utf8'), 'v1\n')
    await assert.rejects(fs.access(path.join(mirrorDir, 'uncommitted-local.txt')))

    // Safe exec policy allows `git status` and blocks shell chaining.
    const okExec = await mount.callRpc('local_exec', { command: 'git status --short' })
    assert.equal(okExec.ok, true)
    const deniedExec = await mount.callRpc('local_exec', { command: 'git status && echo hacked' })
    assert.equal(deniedExec.denied, true)

    // Conflict preservation: mutate the same file on BOTH sides concurrently before sync arrives!
    // Pause watch-driven push by directly modifying worktree file and mirror file before pushing.
    const conflicts = []
    server.on('conflict', (ev) => conflicts.push(ev))
    await fs.writeFile(path.join(serveInfo.projectDir, 'shared.txt'), 'local-concurrent-edit\n')
    await fs.writeFile(path.join(mirrorDir, 'shared.txt'), 'mini-concurrent-edit\n')
    // Push mirror's edit while server's worktree already diverged from baseline v1.
    await mount.sync._pushFile('shared.txt', mount.sync._lastSynced.get('shared.txt')?.sha256 ?? null)
    await waitFor(() => conflicts.length > 0)

    // Original local concurrent edit MUST remain intact, and remote edit is saved in `.conflict-*`!
    assert.equal(await fs.readFile(path.join(serveInfo.projectDir, 'shared.txt'), 'utf8'), 'local-concurrent-edit\n')
    const worktreeFiles = await fs.readdir(serveInfo.projectDir)
    const conflictFile = worktreeFiles.find((f) => f.startsWith('shared.conflict-') && f.endsWith('.txt'))
    assert.ok(conflictFile, `expected conflict copy in ${worktreeFiles.join(', ')}`)
    assert.equal(await fs.readFile(path.join(serveInfo.projectDir, conflictFile), 'utf8'), 'mini-concurrent-edit\n')

    // Main checkout remains untouched by all remote work!
    assert.equal(await fs.readFile(path.join(localDir, 'shared.txt'), 'utf8'), 'v1\n')
    assert.equal(await fs.readFile(path.join(localDir, 'uncommitted-local.txt'), 'utf8'), 'do-not-touch\n')
  } finally {
    wsLocalToPlugin?.close(1000)
    wsMiniToPlugin?.close(1000)
    await mount?.stop()
    await server?.stop()
    await fs.rm(localDir, { recursive: true, force: true })
    await fs.rm(mirrorDir, { recursive: true, force: true })
    await fs.rm(stateDir, { recursive: true, force: true })
  }
})

