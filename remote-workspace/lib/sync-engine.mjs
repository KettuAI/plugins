// Bidirectional real-time incremental workspace sync engine over an EncryptedChannel.
// Features:
//   - Binary framed envelope: [headerLen(4B BE), headerJsonUtf8, optionalGzippedPayload]
//   - Content-addressed SHA-256 workspace scanner respecting .gitignore & heavy-artifact excludes
//   - 3-way reconciliation with conflict preservation (`<stem>.conflict-<ts><ext>`)
//   - Echo-loop suppression so applied remote edits are never bounced back
//   - Atomic writes via temp-file + rename preserving executable permissions
//   - Debounced real-time fs.watch + periodic reconciliation safety sweep

import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import { loadIgnoreMatcher, normalizeRelPath, resolveContainedPath } from './ignore.mjs'

export const DEFAULT_MAX_FILE_BYTES = 16 * 1024 * 1024 // 16 MiB per synced file
const ECHO_SUPPRESS_MS = 2_000
const WATCH_DEBOUNCE_MS = 120
const SAFETY_SWEEP_MS = 15_000

/**
 * Encodes a multiplexed envelope: [headerLen(4B BE), headerJsonUtf8, binaryPayload].
 * @param {Record<string, unknown>} header
 * @param {Buffer} [payload]
 */
export function encodeEnvelope(header, payload) {
  const headBuf = Buffer.from(JSON.stringify(header), 'utf8')
  const bodyBuf = payload ? (Buffer.isBuffer(payload) ? payload : Buffer.from(payload)) : Buffer.alloc(0)
  const out = Buffer.allocUnsafe(4 + headBuf.length + bodyBuf.length)
  out.writeUInt32BE(headBuf.length, 0)
  headBuf.copy(out, 4)
  if (bodyBuf.length > 0) bodyBuf.copy(out, 4 + headBuf.length)
  return out
}

/**
 * Decodes an envelope produced by `encodeEnvelope`.
 * @param {Buffer} buf
 */
export function decodeEnvelope(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) throw new Error('Truncated envelope')
  const headLen = buf.readUInt32BE(0)
  if (4 + headLen > buf.length) throw new Error('Invalid envelope header length')
  const header = JSON.parse(buf.subarray(4, 4 + headLen).toString('utf8'))
  const payload = buf.subarray(4 + headLen)
  return { header, payload }
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function normalizedExecMode(mode) {
  return (mode & 0o111) !== 0 ? 0o755 : 0o644
}

function conflictPathFor(relPosixPath) {
  const parsed = path.posix.parse(relPosixPath)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const name = `${parsed.name}.conflict-${stamp}${parsed.ext}`
  return parsed.dir ? `${parsed.dir}/${name}` : name
}

/**
 * Scans `rootDir` and returns a map of POSIX relative paths -> `{ sha256, size, mode, mtimeMs }`.
 * Skips symlinks, ignored paths, and files exceeding `maxFileBytes`.
 */
export async function scanWorkspace(rootDir, matcher, options = {}) {
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
  const rootReal = await fsp.realpath(rootDir)
  /** @type {Map<string, { sha256: string; size: number; mode: number; mtimeMs: number }>} */
  const entries = new Map()

  async function walk(absDir, relPrefix) {
    let dirEntries
    try {
      dirEntries = await fsp.readdir(absDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const d of dirEntries) {
      const rel = relPrefix ? `${relPrefix}/${d.name}` : d.name
      if (d.isSymbolicLink()) continue
      if (d.isDirectory()) {
        if (matcher(rel, true)) continue
        await walk(path.join(absDir, d.name), rel)
        continue
      }
      if (!d.isFile()) continue
      if (matcher(rel, false)) continue
      const full = path.join(absDir, d.name)
      let st
      try {
        st = await fsp.lstat(full)
      } catch {
        continue
      }
      if (!st.isFile() || st.isSymbolicLink() || st.size > maxFileBytes) continue
      try {
        const content = await fsp.readFile(full)
        entries.set(rel, {
          sha256: sha256Hex(content),
          size: content.length,
          mode: normalizedExecMode(st.mode),
          mtimeMs: Math.round(st.mtimeMs),
        })
      } catch {
        // File may have vanished mid-scan
      }
    }
  }

  await walk(rootReal, '')
  return entries
}

/**
 * Bidirectional sync state machine attached to one side of an EncryptedChannel.
 * - `role: 'host'` runs on Local Machine (authoritative on initial mirror populate)
 * - `role: 'client'` runs on Mac Mini (mirror directory)
 */
export class SyncEngine extends EventEmitter {
  /**
   * @param {{
   *   rootDir: string;
   *   role: 'host' | 'client';
   *   sendEnvelope: (header: Record<string, unknown>, payload?: Buffer) => void;
   *   extraIgnore?: string[];
   *   includeSecrets?: boolean;
   *   maxFileBytes?: number;
   *   watch?: boolean;
   * }} options
   */
  constructor(options) {
    super()
    this.rootDir = path.resolve(options.rootDir)
    this.role = options.role
    this._sendEnvelope = options.sendEnvelope
    this.extraIgnore = options.extraIgnore ?? []
    this.includeSecrets = options.includeSecrets === true
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
    this.enableWatch = options.watch !== false

    this._rootReal = null
    this._matcher = null
    /** @type {Map<string, { sha256: string; mode: number }>} */
    this._lastSynced = new Map()
    /** @type {Map<string, { sha256: string | null; until: number }>} */
    this._suppressed = new Map()
    /** @type {Set<string>} */
    this._dirtyPaths = new Set()
    this._debounceTimer = null
    this._sweepTimer = null
    this._watchers = []
    this._stopped = false
    this._initialDone = false
    this._initialResolve = null
    this.initialSynced = new Promise((resolve) => {
      this._initialResolve = resolve
    })
    this.stats = {
      filesSent: 0,
      filesReceived: 0,
      deletesSent: 0,
      deletesReceived: 0,
      conflicts: 0,
      bytesSent: 0,
      bytesReceived: 0,
      lastSyncAt: null,
    }
  }

  async start() {
    await fsp.mkdir(this.rootDir, { recursive: true })
    this._rootReal = await fsp.realpath(this.rootDir)
    this._matcher = await loadIgnoreMatcher(this._rootReal, {
      extraPatterns: this.extraIgnore,
      includeSecrets: this.includeSecrets,
    })

    if (this.enableWatch) {
      await this._startWatchers()
    }

    this._sweepTimer = setInterval(() => {
      if (!this._stopped && this._initialDone) {
        this.sweepLocalChanges().catch((err) => this.emit('error', err))
      }
    }, SAFETY_SWEEP_MS)
    this._sweepTimer.unref?.()

    // Client initiates the manifest handshake on connect.
    if (this.role === 'client') {
      await this._sendManifest('sync.manifest_req')
    }
  }

  stop() {
    this._stopped = true
    clearTimeout(this._debounceTimer)
    clearInterval(this._sweepTimer)
    this._debounceTimer = null
    this._sweepTimer = null
    for (const w of this._watchers) {
      try {
        w.close()
      } catch {
        // ignore
      }
    }
    this._watchers = []
  }

  /**
   * Handles incoming sync-namespace messages (`sync.*`).
   * Returns `true` if handled.
   */
  async handleMessage(header, payload) {
    if (!header || typeof header.type !== 'string' || !header.type.startsWith('sync.')) {
      return false
    }
    if (!this._rootReal) {
      await this.start()
    }

    switch (header.type) {
      case 'sync.manifest_req':
        await this._onManifestRequest(header.files ?? {})
        return true
      case 'sync.manifest_done':
        this._markInitialDone()
        return true
      case 'sync.put':
        await this._onRemotePut(header, payload)
        return true
      case 'sync.del':
        await this._onRemoteDelete(header)
        return true
      case 'sync.flush_req':
        await this.flushDirty()
        this._sendEnvelope({ type: 'sync.flush_ack', id: header.id })
        return true
      default:
        return false
    }
  }

  /** Forces an immediate scan and pushes any local changes to peer. */
  async sweepLocalChanges() {
    if (this._stopped || !this._rootReal) return
    // Reload .gitignore in case it changed.
    this._matcher = await loadIgnoreMatcher(this._rootReal, {
      extraPatterns: this.extraIgnore,
      includeSecrets: this.includeSecrets,
    })
    const current = await scanWorkspace(this._rootReal, this._matcher, {
      maxFileBytes: this.maxFileBytes,
    })

    // Detect additions & modifications.
    for (const [rel, meta] of current.entries()) {
      const prev = this._lastSynced.get(rel)
      if (!prev || prev.sha256 !== meta.sha256 || prev.mode !== meta.mode) {
        await this._pushFile(rel, prev?.sha256 ?? null)
      }
    }

    // Detect deletions.
    for (const [rel, prev] of [...this._lastSynced.entries()]) {
      if (!current.has(rel)) {
        this._lastSynced.delete(rel)
        this._sendEnvelope({
          type: 'sync.del',
          path: rel,
          baseHash: prev.sha256,
        })
        this.stats.deletesSent += 1
        this.stats.lastSyncAt = Date.now()
        this.emit('sync', { op: 'del', dir: 'out', path: rel })
      }
    }
  }

  /** Flushes any queued fs.watch paths immediately. */
  async flushDirty() {
    clearTimeout(this._debounceTimer)
    this._debounceTimer = null
    if (this._dirtyPaths.size === 0) return
    const batch = [...this._dirtyPaths]
    this._dirtyPaths.clear()

    if (batch.includes('__FULL_SWEEP__')) {
      await this.sweepLocalChanges()
      return
    }
    for (const rel of batch) {
      await this._syncSingleLocalPath(rel)
    }
  }

  _markInitialDone() {
    if (this._initialDone) return
    this._initialDone = true
    this.stats.lastSyncAt = Date.now()
    this._initialResolve()
    this.emit('ready')
  }

  async _sendManifest(type) {
    const entries = await scanWorkspace(this._rootReal, this._matcher, {
      maxFileBytes: this.maxFileBytes,
    })
    const files = {}
    for (const [rel, meta] of entries.entries()) {
      files[rel] = { sha256: meta.sha256, mode: meta.mode, size: meta.size }
    }
    this._sendEnvelope({ type, files })
  }

  async _onManifestRequest(clientFiles) {
    const hostEntries = await scanWorkspace(this._rootReal, this._matcher, {
      maxFileBytes: this.maxFileBytes,
    })

    // Host is authoritative on initial mount: push everything missing or differing on client.
    for (const [rel, meta] of hostEntries.entries()) {
      const peer = clientFiles[rel]
      if (!peer || peer.sha256 !== meta.sha256 || peer.mode !== meta.mode) {
        await this._pushFile(rel, peer?.sha256 ?? null, true)
      } else {
        this._lastSynced.set(rel, { sha256: meta.sha256, mode: meta.mode })
      }
    }

    // Remove stale mirror files that do not exist on host.
    for (const rel of Object.keys(clientFiles)) {
      if (!hostEntries.has(rel)) {
        try {
          const norm = normalizeRelPath(rel)
          if (!this._matcher(norm, false)) {
            this._sendEnvelope({
              type: 'sync.del',
              path: norm,
              baseHash: clientFiles[rel]?.sha256 ?? null,
              force: true,
            })
            this.stats.deletesSent += 1
          }
        } catch {
          // ignore unsafe path from peer
        }
      }
    }

    this._sendEnvelope({ type: 'sync.manifest_done' })
    this._markInitialDone()
  }

  async _pushFile(rel, baseHash, force = false) {
    const abs = await resolveContainedPath(this._rootReal, rel)
    let st
    let content
    try {
      st = await fsp.lstat(abs)
      if (!st.isFile() || st.isSymbolicLink() || st.size > this.maxFileBytes) return
      content = await fsp.readFile(abs)
    } catch {
      return
    }
    const sha256 = sha256Hex(content)
    const mode = normalizedExecMode(st.mode)
    const compressed = zlib.gzipSync(content, { level: 6 })

    this._lastSynced.set(rel, { sha256, mode })
    this._sendEnvelope(
      {
        type: 'sync.put',
        path: rel,
        sha256,
        mode,
        size: content.length,
        encoding: 'gzip',
        baseHash,
        force,
      },
      compressed,
    )
    this.stats.filesSent += 1
    this.stats.bytesSent += compressed.length
    this.stats.lastSyncAt = Date.now()
    this.emit('sync', { op: 'put', dir: 'out', path: rel, size: content.length })
  }

  async _onRemotePut(header, payload) {
    const rel = normalizeRelPath(header.path)
    if (this._matcher(rel, false)) return

    const content = header.encoding === 'gzip' ? zlib.gunzipSync(payload) : payload
    if (content.length > this.maxFileBytes) {
      throw new Error(`Incoming file exceeds limit: ${rel}`)
    }
    const actualHash = sha256Hex(content)
    if (header.sha256 && actualHash !== header.sha256) {
      throw new Error(`SHA-256 mismatch for incoming file: ${rel}`)
    }

    const abs = await resolveContainedPath(this._rootReal, rel)
    const mode = normalizedExecMode(typeof header.mode === 'number' ? header.mode : 0o644)

    // Check for concurrent local modification (conflict preservation).
    let targetRel = rel
    let targetAbs = abs
    if (!header.force) {
      try {
        const existingBuf = await fsp.readFile(abs)
        const existingHash = sha256Hex(existingBuf)
        if (existingHash === actualHash) {
          this._lastSynced.set(rel, { sha256: actualHash, mode })
          return
        }
        const prevSynced = this._lastSynced.get(rel)?.sha256 ?? null
        const expectedBase = header.baseHash ?? prevSynced
        if (expectedBase !== null && existingHash !== expectedBase) {
          // Both sides edited concurrently: save incoming copy alongside without clobbering!
          targetRel = conflictPathFor(rel)
          targetAbs = await resolveContainedPath(this._rootReal, targetRel)
          this.stats.conflicts += 1
          this.emit('conflict', { path: rel, conflictPath: targetRel })
        }
      } catch (err) {
        if (!err || err.code !== 'ENOENT') throw err
      }
    }

    await fsp.mkdir(path.dirname(targetAbs), { recursive: true })
    const tmpName = `.kettu-rw-tmp-${crypto.randomBytes(6).toString('hex')}`
    const tmpAbs = path.join(path.dirname(targetAbs), tmpName)
    await fsp.writeFile(tmpAbs, content, { mode })
    await fsp.chmod(tmpAbs, mode)
    await fsp.rename(tmpAbs, targetAbs)

    const now = Date.now()
    this._suppressed.set(targetRel, { sha256: actualHash, until: now + ECHO_SUPPRESS_MS })
    if (targetRel === rel) {
      this._lastSynced.set(rel, { sha256: actualHash, mode })
    }
    this.stats.filesReceived += 1
    this.stats.bytesReceived += payload.length
    this.stats.lastSyncAt = now
    this.emit('sync', { op: 'put', dir: 'in', path: targetRel, size: content.length })
  }

  async _onRemoteDelete(header) {
    const rel = normalizeRelPath(header.path)
    if (this._matcher(rel, false)) return
    const abs = await resolveContainedPath(this._rootReal, rel)

    try {
      if (!header.force && header.baseHash) {
        const existingBuf = await fsp.readFile(abs)
        const existingHash = sha256Hex(existingBuf)
        if (existingHash !== header.baseHash) {
          // Local side modified the file after peer's baseline; keep local file instead of deleting!
          this.stats.conflicts += 1
          this.emit('conflict', { path: rel, reason: 'delete_vs_modify' })
          return
        }
      }
      await fsp.unlink(abs)
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err
    }

    const now = Date.now()
    this._suppressed.set(rel, { sha256: null, until: now + ECHO_SUPPRESS_MS })
    this._lastSynced.delete(rel)
    this.stats.deletesReceived += 1
    this.stats.lastSyncAt = now
    this.emit('sync', { op: 'del', dir: 'in', path: rel })

    // Clean up empty parent directories inside root (best effort).
    let dir = path.dirname(abs)
    while (dir.length > this._rootReal.length && dir.startsWith(this._rootReal + path.sep)) {
      try {
        await fsp.rmdir(dir)
        dir = path.dirname(dir)
      } catch {
        break
      }
    }
  }

  async _startWatchers() {
    // Recursive fs.watch is natively supported on macOS and Windows (and Linux in Node 22+).
    try {
      const watcher = fs.watch(this._rootReal, { recursive: true }, (_eventType, filename) => {
        if (this._stopped) return
        if (!filename) {
          this._queueDirty('__FULL_SWEEP__')
          return
        }
        const rel = filename.toString().split(path.sep).join('/')
        if (this._matcher(rel, false)) return
        if (rel === '.gitignore') {
          this._queueDirty('__FULL_SWEEP__')
          return
        }
        this._queueDirty(rel)
      })
      watcher.on('error', () => {
        // Fallback: periodic safety sweep still catches all changes.
      })
      this._watchers.push(watcher)
    } catch {
      // Fallback: rely on periodic safety sweep.
    }
  }

  _queueDirty(rel) {
    this._dirtyPaths.add(rel)
    if (this._debounceTimer) clearTimeout(this._debounceTimer)
    this._debounceTimer = setTimeout(() => {
      this._debounceTimer = null
      this.flushDirty().catch((err) => this.emit('error', err))
    }, WATCH_DEBOUNCE_MS)
    this._debounceTimer.unref?.()
  }

  async _syncSingleLocalPath(rel) {
    let norm
    try {
      norm = normalizeRelPath(rel)
    } catch {
      return
    }
    if (this._matcher(norm, false)) return

    let abs
    try {
      abs = await resolveContainedPath(this._rootReal, norm)
    } catch {
      return
    }

    const sup = this._suppressed.get(norm)
    const now = Date.now()
    if (sup && sup.until < now) this._suppressed.delete(norm)

    let st
    try {
      st = await fsp.lstat(abs)
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        if (sup && sup.until >= now && sup.sha256 === null) return
        const prev = this._lastSynced.get(norm)
        if (!prev) return
        this._lastSynced.delete(norm)
        this._sendEnvelope({ type: 'sync.del', path: norm, baseHash: prev.sha256 })
        this.stats.deletesSent += 1
        this.stats.lastSyncAt = now
        this.emit('sync', { op: 'del', dir: 'out', path: norm })
      }
      return
    }

    if (st.isDirectory()) {
      // New subdirectory may contain multiple files; sweep to pick them all up.
      await this.sweepLocalChanges()
      return
    }
    if (!st.isFile() || st.isSymbolicLink() || st.size > this.maxFileBytes) return

    let content
    try {
      content = await fsp.readFile(abs)
    } catch {
      return
    }
    const sha256 = sha256Hex(content)
    const mode = normalizedExecMode(st.mode)

    if (sup && sup.until >= now && sup.sha256 === sha256) {
      return
    }
    const prev = this._lastSynced.get(norm)
    if (prev && prev.sha256 === sha256 && prev.mode === mode) return

    await this._pushFile(norm, prev?.sha256 ?? null)
  }
}
