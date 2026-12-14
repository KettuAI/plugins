// High-level Serve (Local Machine) and Mount (Mac Mini) session controllers,
// RPC multiplexer, optional local Git worktree helper, and local IPC registry so
// mcp-server.mjs auto-discovers active mounted workspaces by cwd.

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  decodePairLink,
  encodePairLink,
  generatePairingSecret,
  loadOrCreateIdentity,
  parseRelayLink,
} from './crypto.mjs'
import { LocalExecBridge } from './exec-bridge.mjs'
import { decodeEnvelope, encodeEnvelope, SyncEngine } from './sync-engine.mjs'
import { dialEncryptedHost, HostTransportListener, KettuBusBridge } from './transport.mjs'

const execFileAsync = promisify(execFile)

export function defaultStateDir() {
  return process.env.KETTU_RW_STATE_DIR || path.join(os.homedir(), '.kettu-remote-workspace')
}

export function mountsRegistryPath(stateDir = defaultStateDir()) {
  return path.join(stateDir, 'mounts.json')
}

/**
 * Registers or unregisters an active mounted workspace in `mounts.json` (`0600`)
 * so `mcp-server.mjs` can automatically route Claude Code tool calls by `cwd`.
 */
async function updateMountsRegistry(stateDir, updater) {
  const file = mountsRegistryPath(stateDir)
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  let data = { version: 1, mounts: {} }
  try {
    data = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!data || typeof data !== 'object' || !data.mounts) data = { version: 1, mounts: {} }
  } catch {
    // Fresh registry
  }
  updater(data.mounts)
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
  await fs.rename(tmp, file)
}

/**
 * Looks up the mounted workspace matching `cwd` (exact match or longest ancestor prefix).
 */
export async function findMountForCwd(cwd, stateDir = defaultStateDir()) {
  let realCwd
  try {
    realCwd = await fs.realpath(cwd)
  } catch {
    realCwd = path.resolve(cwd)
  }
  let data
  try {
    data = JSON.parse(await fs.readFile(mountsRegistryPath(stateDir), 'utf8'))
  } catch {
    return null
  }
  const mounts = Object.values(data?.mounts ?? {})
  let best = null
  for (const m of mounts) {
    if (!m || typeof m.mirrorDir !== 'string') continue
    if (realCwd === m.mirrorDir || realCwd.startsWith(m.mirrorDir + path.sep)) {
      if (!best || m.mirrorDir.length > best.mirrorDir.length) {
        best = m
      }
    }
  }
  return best
}

/**
 * Lists all active registered mounts.
 */
export async function listRegisteredMounts(stateDir = defaultStateDir()) {
  try {
    const data = JSON.parse(await fs.readFile(mountsRegistryPath(stateDir), 'utf8'))
    return Object.values(data?.mounts ?? {})
  } catch {
    return []
  }
}

/**
 * Creates an isolated local Git worktree for safe Mac Mini editing without touching
 * uncommitted work in the main checkout.
 */
export async function prepareIsolatedWorktree(repoDir, stateDir = defaultStateDir()) {
  const realRepo = await fs.realpath(repoDir)
  const stamp = new Date().toISOString().replace(/[:.T]/g, '-').slice(0, 19)
  const branch = `kettu-remote/${stamp}`
  const wtBase = path.join(stateDir, 'worktrees', `${path.basename(realRepo)}-${stamp}`)
  await fs.mkdir(path.dirname(wtBase), { recursive: true })
  await execFileAsync('git', ['worktree', 'add', '-b', branch, wtBase, 'HEAD'], {
    cwd: realRepo,
    timeout: 20_000,
  })
  return { worktreeDir: wtBase, branch, repoDir: realRepo }
}

/**
 * Local Machine server: exposes a local project folder to Mac Mini over encrypted Relay / Direct / Kettu Bus.
 */
export class WorkspaceServer extends EventEmitter {
  /**
   * @param {{
   *   projectDir: string;
   *   relayLink?: string | null;
   *   relayToken?: string | null;
   *   directListen?: { host: string; port: number } | null;
   *   directAdvertiseUrl?: string | null;
   *   kettuBus?: { port?: number; token?: string; hostId?: string } | null;
   *   execPolicy?: 'off' | 'safe' | 'all';
   *   includeSecrets?: boolean;
   *   extraIgnore?: string[];
   *   worktree?: boolean;
   *   stateDir?: string;
   *   secret?: string;
   *   name?: string;
   * }} options
   */
  constructor(options) {
    super()
    this.rawProjectDir = path.resolve(options.projectDir)
    this.projectDir = this.rawProjectDir
    this.relayLink = options.relayLink ?? null
    this.relayToken = options.relayToken ?? null
    this.directListen = options.directListen ?? null
    this.directAdvertiseUrl = options.directAdvertiseUrl ?? null
    this.kettuBusOpts = options.kettuBus ?? null
    this.execPolicy = options.execPolicy ?? 'off'
    this.includeSecrets = options.includeSecrets === true
    this.extraIgnore = options.extraIgnore ?? []
    this.useWorktree = options.worktree === true
    this.stateDir = options.stateDir ?? defaultStateDir()
    this.secret = options.secret ?? generatePairingSecret()
    this.projectName = options.name ?? path.basename(this.rawProjectDir)

    this.identity = null
    this.listener = null
    this.pairLink = null
    this.worktreeInfo = null
    this._activePeer = null
    this._execBridge = null
  }

  async start() {
    if (this.useWorktree) {
      this.worktreeInfo = await prepareIsolatedWorktree(this.rawProjectDir, this.stateDir)
      this.projectDir = this.worktreeInfo.worktreeDir
    }
    this.projectDir = await fs.realpath(this.projectDir)
    this.identity = await loadOrCreateIdentity(path.join(this.stateDir, 'identity.json'))
    this._execBridge = new LocalExecBridge({
      rootDir: this.projectDir,
      execPolicy: this.execPolicy,
      includeSecrets: this.includeSecrets,
      extraIgnore: this.extraIgnore,
    })

    let relayCfg = null
    if (this.relayLink) {
      const parsed = parseRelayLink(this.relayLink)
      relayCfg = {
        origin: parsed.origin,
        token: this.relayToken || parsed.key,
        pin: parsed.pin,
      }
    }

    this.listener = new HostTransportListener({
      identity: this.identity,
      secretBytes: Buffer.from(this.secret, 'base64url'),
      relay: relayCfg,
      direct: this.directListen,
      kettuBus: this.kettuBusOpts
        ? { port: this.kettuBusOpts.port ?? 0, token: this.kettuBusOpts.token }
        : null,
    })

    this.listener.on('channel', (channel, meta) => {
      this._attachPeer(channel, meta).catch((err) => this.emit('error', err))
    })
    this.listener.on('authError', (err, meta) => this.emit('authError', err, meta))
    this.listener.on('error', (err) => this.emit('error', err))
    await this.listener.start()

    if (this.listener.kettuBus) {
      this.listener.kettuBus.on('statusQuery', (reply) => reply(this.getStatus()))
    }

    let directUrl = this.directAdvertiseUrl
    if (!directUrl && this.listener.directAddress) {
      const host =
        this.listener.directAddress.host === '0.0.0.0'
          ? firstLanIpv4() || '127.0.0.1'
          : this.listener.directAddress.host
      directUrl = `ws://${host}:${this.listener.directAddress.port}/ws`
    }

    this.pairLink = encodePairLink({
      hostId: this.identity.hostId,
      x25519PublicRaw: this.identity.x25519PublicRaw,
      secret: this.secret,
      relayOrigin: relayCfg?.origin ?? null,
      relayPin: relayCfg?.pin ?? null,
      directUrl,
      kettuHostId: this.kettuBusOpts?.hostId ?? null,
      name: this.projectName,
    })

    return {
      hostId: this.identity.hostId,
      pairLink: this.pairLink,
      projectDir: this.projectDir,
      directAddress: this.listener.directAddress,
      kettuBus: this.listener.kettuBusInfo,
      worktree: this.worktreeInfo,
    }
  }

  getStatus() {
    return {
      role: 'serve',
      hostId: this.identity?.hostId ?? null,
      projectName: this.projectName,
      projectDir: this.projectDir,
      execPolicy: this.execPolicy,
      worktreeBranch: this.worktreeInfo?.branch ?? null,
      connected: Boolean(this._activePeer),
      via: this._activePeer?.via ?? null,
      stats: this._activePeer?.sync.stats ?? null,
    }
  }

  async _attachPeer(channel, meta) {
    // Replace any previous peer cleanly so only one active sync loop owns the workspace.
    if (this._activePeer) {
      this._activePeer.sync.stop()
      this._activePeer.channel.close(1000, 'Replaced by new peer connection')
      this._activePeer = null
    }

    const sendEnvelope = (header, payload) => {
      if (channel.established) channel.sendMessage(encodeEnvelope(header, payload))
    }

    const sync = new SyncEngine({
      rootDir: this.projectDir,
      role: 'host',
      sendEnvelope,
      extraIgnore: this.extraIgnore,
      includeSecrets: this.includeSecrets,
    })

    const startPromise = sync.start()
    const peerCtx = { channel, sync, via: meta.via, syncQueue: startPromise }
    this._activePeer = peerCtx
    this.emit('peerConnected', { via: meta.via })

    sync.on('sync', (ev) => this.emit('sync', ev))
    sync.on('conflict', (ev) => this.emit('conflict', ev))
    sync.on('error', (err) => this.emit('error', err))

    channel.on('message', (rawBuf) => {
      this._dispatchPeerMessage(peerCtx, rawBuf)
    })
    channel.on('close', () => {
      sync.stop()
      if (this._activePeer === peerCtx) this._activePeer = null
      this.emit('peerDisconnected', { via: meta.via })
    })

    await startPromise

    // Send host metadata hello.
    sendEnvelope({
      type: 'rpc.hello',
      projectName: this.projectName,
      platform: process.platform,
      arch: process.arch,
      hostname: os.hostname(),
      execPolicy: this.execPolicy,
      worktreeBranch: this.worktreeInfo?.branch ?? null,
    })
  }

  _dispatchPeerMessage(peerCtx, rawBuf) {
    let decoded
    try {
      decoded = decodeEnvelope(rawBuf)
    } catch (err) {
      this.emit('error', err)
      return
    }
    const { header, payload } = decoded
    if (header && typeof header.type === 'string' && header.type.startsWith('sync.')) {
      peerCtx.syncQueue = peerCtx.syncQueue
        .then(() => peerCtx.sync.handleMessage(header, payload))
        .catch((err) => this.emit('error', err))
      return
    }
    this._handlePeerRpc(peerCtx, header).catch((err) => this.emit('error', err))
  }

  async _handlePeerRpc(peerCtx, header) {
    const sendReply = (id, result, error) => {
      if (!peerCtx.channel.established) return
      peerCtx.channel.sendMessage(
        encodeEnvelope({
          type: 'rpc.reply',
          id,
          ...(error ? { error: error instanceof Error ? error.message : String(error) } : { result }),
        }),
      )
    }

    if (header.type === 'rpc.req') {
      const { id, method, params } = header
      try {
        if (method === 'ping') {
          sendReply(id, { ts: Date.now(), platform: process.platform, execPolicy: this.execPolicy })
          return
        }
        if (method === 'local_exec') {
          await peerCtx.syncQueue
          await peerCtx.sync.flushDirty()
          const res = await this._execBridge.exec(params ?? {})
          // Pick up any files generated by the local command immediately.
          await peerCtx.sync.sweepLocalChanges()
          sendReply(id, res)
          return
        }
        if (method === 'local_read_file') {
          await peerCtx.syncQueue
          const res = await this._execBridge.readFile(params ?? {})
          sendReply(id, res)
          return
        }
        if (method === 'local_list_files') {
          await peerCtx.syncQueue
          const res = await this._execBridge.listFiles(params ?? {})
          sendReply(id, res)
          return
        }
        if (method === 'local_git_status') {
          await peerCtx.syncQueue
          const res = await this._execBridge.gitStatus()
          sendReply(id, res)
          return
        }
        sendReply(id, null, `Unknown RPC method: ${method}`)
      } catch (err) {
        sendReply(id, null, err)
      }
    }
  }

  async stop() {
    if (this._activePeer) {
      this._activePeer.sync.stop()
      this._activePeer.channel.close(1000, 'Server stopping')
      this._activePeer = null
    }
    if (this.listener) {
      await this.listener.stop()
      this.listener = null
    }
  }
}

/**
 * Mac Mini client: dials the Local Machine, maintains the live bidirectional mirror directory,
 * auto-reconnects on network drops, and exposes a local `0600` IPC server for `mcp-server.mjs`.
 */
export class WorkspaceMount extends EventEmitter {
  /**
   * @param {{
   *   pairLink: string;
   *   mirrorDir: string;
   *   kettuBus?: { port?: number; token?: string } | null;
   *   extraIgnore?: string[];
   *   includeSecrets?: boolean;
   *   stateDir?: string;
   *   reconnect?: boolean;
   *   cleanupOnStop?: boolean;
   * }} options
   */
  constructor(options) {
    super()
    this.target = decodePairLink(options.pairLink)
    this.mirrorDir = path.resolve(options.mirrorDir)
    this.extraIgnore = options.extraIgnore ?? []
    this.includeSecrets = options.includeSecrets === true
    this.stateDir = options.stateDir ?? defaultStateDir()
    this.reconnect = options.reconnect !== false
    this.cleanupOnStop = options.cleanupOnStop === true
    this.kettuBusOpts = options.kettuBus ?? null

    this.channel = null
    this.via = null
    this.sync = null
    this.hostInfo = null
    this.kettuBus = null
    this.kettuBusInfo = null

    this._pendingRpc = new Map()
    this._nextRpcId = 1
    this._syncQueue = Promise.resolve()
    this._ipcServer = null
    this._ipcSocketPath = null
    this._ipcToken = crypto.randomBytes(24).toString('base64url')
    this._stopped = false
    this._reconnectTimer = null
    this._backoffMs = 1_000
    this._mountId = crypto.createHash('sha256').update(this.mirrorDir).digest('hex').slice(0, 12)
  }

  async start() {
    await fs.mkdir(this.mirrorDir, { recursive: true })
    this.mirrorDir = await fs.realpath(this.mirrorDir)

    if (this.kettuBusOpts) {
      this.kettuBus = new KettuBusBridge(this.kettuBusOpts)
      this.kettuBus.on('statusQuery', (reply) => reply(this.getStatus()))
      this.kettuBusInfo = await this.kettuBus.start()
    }

    await this._startLocalIpc()
    await this._connectOnce()
    await this.sync.initialSynced
    return this.getStatus()
  }

  async _connectOnce() {
    const { channel, via } = await dialEncryptedHost({
      ...this.target,
      kettuBus: this.kettuBus,
    })
    this.channel = channel
    this.via = via
    this._backoffMs = 1_000

    const sendEnvelope = (header, payload) => {
      if (channel.established) channel.sendMessage(encodeEnvelope(header, payload))
    }

    if (this.sync) this.sync.stop()
    this.sync = new SyncEngine({
      rootDir: this.mirrorDir,
      role: 'client',
      sendEnvelope,
      extraIgnore: this.extraIgnore,
      includeSecrets: this.includeSecrets,
    })

    this.sync.on('sync', (ev) => this.emit('sync', ev))
    this.sync.on('conflict', (ev) => this.emit('conflict', ev))
    this.sync.on('ready', () => this.emit('synced'))
    this.sync.on('error', (err) => this.emit('error', err))

    channel.on('message', (rawBuf) => {
      this._dispatchHostMessage(rawBuf)
    })

    channel.on('close', (code, reason) => {
      for (const { reject, timer } of this._pendingRpc.values()) {
        clearTimeout(timer)
        reject(new Error(`Connection closed (${code} ${reason})`.trim()))
      }
      this._pendingRpc.clear()
      if (this.channel === channel) this.channel = null
      this.emit('disconnected', code, reason)
      if (!this._stopped && this.reconnect) {
        this._scheduleReconnect()
      }
    })

    await this.sync.start()
    this.emit('connected', { via })
  }

  _scheduleReconnect() {
    if (this._stopped || this._reconnectTimer) return
    const delay = this._backoffMs
    this._backoffMs = Math.min(this._backoffMs * 2, 30_000)
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null
      if (this._stopped) return
      this._connectOnce().catch((err) => {
        this.emit('error', err)
        this._scheduleReconnect()
      })
    }, delay)
    this._reconnectTimer.unref?.()
  }

  _dispatchHostMessage(rawBuf) {
    let decoded
    try {
      decoded = decodeEnvelope(rawBuf)
    } catch (err) {
      this.emit('error', err)
      return
    }
    const { header, payload } = decoded
    if (header && typeof header.type === 'string' && header.type.startsWith('sync.') && header.type !== 'sync.flush_ack') {
      this._syncQueue = this._syncQueue
        .then(() => this.sync?.handleMessage(header, payload))
        .catch((err) => this.emit('error', err))
      return
    }

    if (header.type === 'rpc.hello') {
      this.hostInfo = {
        projectName: header.projectName,
        platform: header.platform,
        arch: header.arch,
        hostname: header.hostname,
        execPolicy: header.execPolicy,
        worktreeBranch: header.worktreeBranch ?? null,
      }
      this.emit('hello', this.hostInfo)
      return
    }

    if (header.type === 'sync.flush_ack' || header.type === 'rpc.reply') {
      const resolvePending = () => {
        const pending = this._pendingRpc.get(header.id)
        if (!pending) return
        this._pendingRpc.delete(header.id)
        clearTimeout(pending.timer)
        if (header.error) pending.reject(new Error(header.error))
        else pending.resolve(header.result ?? { ok: true })
      }
      // Wait for any in-flight incoming sync writes to land on disk before resolving!
      this._syncQueue.then(resolvePending, resolvePending)
    }
  }

  /** Sends an RPC request to the Local Machine over the encrypted channel. */
  async callRpc(method, params = {}, timeoutMs = 65_000) {
    if (!this.channel || !this.channel.established) {
      throw new Error('Remote workspace is currently disconnected')
    }
    const id = this._nextRpcId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pendingRpc.delete(id)
        reject(new Error(`RPC "${method}" timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this._pendingRpc.set(id, { resolve, reject, timer })
      this.channel.sendMessage(encodeEnvelope({ type: 'rpc.req', id, method, params }))
    })
  }

  /** Flushes local mirror changes to the Local Machine and waits for host ack. */
  async flushSync(timeoutMs = 30_000) {
    if (!this.channel || !this.channel.established || !this.sync) {
      throw new Error('Remote workspace is currently disconnected')
    }
    await this.sync.flushDirty()
    await this.sync.sweepLocalChanges()
    const id = this._nextRpcId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pendingRpc.delete(id)
        reject(new Error('Sync flush timed out'))
      }, timeoutMs)
      this._pendingRpc.set(id, { resolve, reject, timer })
      this.channel.sendMessage(encodeEnvelope({ type: 'sync.flush_req', id }))
    })
  }

  getStatus() {
    return {
      role: 'mount',
      mountId: this._mountId,
      hostId: this.target.hostId,
      projectName: this.hostInfo?.projectName ?? this.target.name ?? 'remote-workspace',
      mirrorDir: this.mirrorDir,
      connected: Boolean(this.channel && this.channel.established),
      via: this.via,
      hostInfo: this.hostInfo,
      stats: this.sync?.stats ?? null,
      ipcSocketPath: this._ipcSocketPath,
    }
  }

  async _startLocalIpc() {
    const isWin = process.platform === 'win32'
    let socketPath
    if (isWin) {
      socketPath = `\\\\.\\pipe\\kettu-rw-${this._mountId}-${process.pid}`
    } else {
      const sockDir = path.join(this.stateDir, 'sockets')
      await fs.mkdir(sockDir, { recursive: true, mode: 0o700 })
      const candidate = path.join(sockDir, `m-${this._mountId}.sock`)
      // macOS sockaddr_un.sun_path hard limit is 104 bytes (Linux 108); fall back to /tmp when long.
      socketPath =
        Buffer.byteLength(candidate, 'utf8') < 96
          ? candidate
          : path.join('/tmp', `kettu-rw-${this._mountId}.sock`)
      await fs.rm(socketPath, { force: true }).catch(() => {})
    }
    this._ipcSocketPath = socketPath

    this._ipcServer = net.createServer((conn) => {
      let buf = ''
      conn.setEncoding('utf8')
      conn.on('data', (chunk) => {
        buf += chunk
        let idx
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim()
          buf = buf.slice(idx + 1)
          if (!line) continue
          this._handleIpcLine(line).then((resp) => {
            if (!conn.destroyed) conn.write(`${JSON.stringify(resp)}\n`)
          })
        }
      })
    })

    await new Promise((resolve, reject) => {
      this._ipcServer.once('error', reject)
      this._ipcServer.listen(socketPath, () => {
        this._ipcServer.removeListener('error', reject)
        resolve()
      })
    })
    if (!isWin) {
      await fs.chmod(socketPath, 0o600).catch(() => {})
    }

    await updateMountsRegistry(this.stateDir, (mounts) => {
      mounts[this._mountId] = {
        mountId: this._mountId,
        hostId: this.target.hostId,
        projectName: this.target.name ?? path.basename(this.mirrorDir),
        mirrorDir: this.mirrorDir,
        socketPath,
        token: this._ipcToken,
        pid: process.pid,
        startedAt: Date.now(),
      }
    })
  }

  async _handleIpcLine(line) {
    let req
    try {
      req = JSON.parse(line)
    } catch {
      return { id: null, error: 'Malformed JSON' }
    }
    const authBufA = Buffer.from(String(req.token ?? ''), 'utf8')
    const authBufB = Buffer.from(this._ipcToken, 'utf8')
    if (authBufA.length !== authBufB.length || !crypto.timingSafeEqual(authBufA, authBufB)) {
      return { id: req.id ?? null, error: 'Unauthorized IPC token' }
    }

    try {
      switch (req.method) {
        case 'workspace_status': {
          let rttMs = null
          if (this.channel && this.channel.established) {
            const t0 = Date.now()
            await this.callRpc('ping', {}, 5_000).catch(() => null)
            rttMs = Date.now() - t0
          }
          return { id: req.id, result: { ...this.getStatus(), rttMs } }
        }
        case 'workspace_sync': {
          await this.flushSync()
          return { id: req.id, result: { ok: true, stats: this.sync?.stats ?? null } }
        }
        case 'local_exec': {
          // Ensure all edits made by Claude Code on Mac Mini are synced to Local Machine first!
          await this.flushSync()
          const timeoutMs = Number(req.params?.timeoutMs) || 60_000
          const res = await this.callRpc('local_exec', req.params ?? {}, timeoutMs + 15_000)
          // Pull back any newly generated files after command finishes.
          await this.flushSync().catch(() => {})
          return { id: req.id, result: res }
        }
        case 'local_read_file': {
          const res = await this.callRpc('local_read_file', req.params ?? {}, 15_000)
          return { id: req.id, result: res }
        }
        case 'local_list_files': {
          const res = await this.callRpc('local_list_files', req.params ?? {}, 15_000)
          return { id: req.id, result: res }
        }
        case 'local_git_status': {
          await this.flushSync().catch(() => {})
          const res = await this.callRpc('local_git_status', {}, 15_000)
          return { id: req.id, result: res }
        }
        default:
          return { id: req.id, error: `Unknown method: ${req.method}` }
      }
    } catch (err) {
      return { id: req.id, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async stop() {
    this._stopped = true
    clearTimeout(this._reconnectTimer)
    this._reconnectTimer = null
    if (this.sync) {
      this.sync.stop()
      this.sync = null
    }
    if (this.channel) {
      this.channel.close(1000, 'Mount stopping')
      this.channel = null
    }
    if (this.kettuBus) {
      await this.kettuBus.stop()
      this.kettuBus = null
    }
    if (this._ipcServer) {
      await new Promise((resolve) => this._ipcServer.close(() => resolve()))
      this._ipcServer = null
    }
    if (this._ipcSocketPath && process.platform !== 'win32') {
      await fs.rm(this._ipcSocketPath, { force: true }).catch(() => {})
    }
    await updateMountsRegistry(this.stateDir, (mounts) => {
      delete mounts[this._mountId]
    }).catch(() => {})
    if (this.cleanupOnStop) {
      await fs.rm(this.mirrorDir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

/**
 * Connects to a running local `WorkspaceMount` IPC server and invokes one method.
 */
export function callMountIpc(mountEntry, method, params = {}, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    const conn = net.connect(mountEntry.socketPath)
    let buf = ''
    let settled = false
    const done = (err, val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      conn.destroy()
      if (err) reject(err)
      else resolve(val)
    }
    const timer = setTimeout(() => done(new Error(`Local IPC call "${method}" timed out`)), timeoutMs)

    conn.setEncoding('utf8')
    conn.on('error', (err) => done(err))
    conn.on('connect', () => {
      const id = crypto.randomBytes(6).toString('hex')
      conn.write(`${JSON.stringify({ id, token: mountEntry.token, method, params })}\n`)
    })
    conn.on('data', (chunk) => {
      buf += chunk
      const idx = buf.indexOf('\n')
      if (idx === -1) return
      try {
        const resp = JSON.parse(buf.slice(0, idx))
        if (resp.error) done(new Error(resp.error))
        else done(null, resp.result)
      } catch (err) {
        done(err)
      }
    })
  })
}

function firstLanIpv4() {
  const ifaces = os.networkInterfaces()
  for (const list of Object.values(ifaces)) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal) return info.address
    }
  }
  return null
}
