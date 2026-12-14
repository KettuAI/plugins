// Unified encrypted transport manager supporting all three Kettu transport paths:
//   1. Kettu Relay Protocol 1 (self-hosted kettu-relay or token-authenticated Kettu relay)
//   2. Direct LAN / VPN WebSocket (zero-hop lowest latency)
//   3. Kettu Plugin Stream Bus bridge (loopback WS to sh.kettu/main.js -> remote.stream.send/remote.message)
// All three run the exact same mutually authenticated X25519+PSK AES-256-GCM EncryptedChannel.

import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { EncryptedChannel } from './crypto.mjs'
import { connectViaRelay, RelayHostSession } from './relay-protocol.mjs'
import { connectWebSocket, createWebSocketServer } from './ws.mjs'

function safeTokenEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const ba = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  if (ba.length !== bb.length) return false
  return crypto.timingSafeEqual(ba, bb)
}

/**
 * Wraps a raw binary WebSocketConn with an EncryptedChannel.
 */
function attachEncryptedWebSocket(ws, channelOpts) {
  const ch = new EncryptedChannel({
    ...channelOpts,
    sendRaw: (buf) => {
      if (ws.open) ws.sendBinary(buf)
    },
    closeRaw: (code, reason) => ws.close(code ?? 1000, reason ?? ''),
  })

  ws.on('message', (data, isBinary) => {
    if (!isBinary) {
      if (data === 'ping') ws.sendText('pong')
      return
    }
    ch.handleRawFrame(data)
  })
  ws.on('close', (code, reason) => ch.close(code, reason))
  ws.on('error', (err) => ch.emit('error', err))

  return ch
}

/**
 * Loopback bridge server that connects this Node engine to Kettu's Tier 2 plugin script
 * (`sh.kettu/main.js`), letting the plugin tunnel encrypted binary chunks through Kettu's
 * built-in `remote.stream.send` / `remote.message` Data Lane (official Kettu Relay + Noise_IK).
 */
export class KettuBusBridge extends EventEmitter {
  /**
   * @param {{ port?: number; token?: string; host?: string }} [options]
   */
  constructor(options = {}) {
    super()
    this.port = options.port ?? 0
    this.host = options.host ?? '127.0.0.1'
    this.token = options.token ?? crypto.randomBytes(24).toString('base64url')
    this._wss = null
    this._pluginWs = null
    this._boundPort = null
    this._virtualPeers = new Map() // connId -> { sendRaw, emitFrame, emitClose }
  }

  get boundPort() {
    return this._boundPort
  }

  get connected() {
    return Boolean(this._pluginWs && this._pluginWs.open)
  }

  async start() {
    this._wss = createWebSocketServer({
      verifyClient: (req) => {
        const auth = String(req.headers.authorization ?? '')
        const expected = `Bearer ${this.token}`
        if (!safeTokenEqual(auth, expected)) {
          return { ok: false, status: 401, reason: 'Unauthorized' }
        }
        return { ok: true }
      },
    })

    this._wss.on('connection', (ws) => {
      if (this._pluginWs && this._pluginWs.open) {
        this._pluginWs.close(4409, 'Replaced by newer plugin connection')
      }
      this._pluginWs = ws
      this.emit('pluginConnected')

      ws.on('message', (data, isBinary) => {
        if (isBinary) return
        let msg
        try {
          msg = JSON.parse(data)
        } catch {
          return
        }
        if (msg.type === 'remote_frame' && typeof msg.connId === 'string' && typeof msg.b64 === 'string') {
          const buf = Buffer.from(msg.b64, 'base64')
          let peer = this._virtualPeers.get(msg.connId)
          if (!peer) {
            peer = this._createVirtualPeer(msg.connId, msg.fromHostId)
            this.emit('incoming', peer)
          }
          peer.emit('frame', buf)
        } else if (msg.type === 'remote_close' && typeof msg.connId === 'string') {
          const peer = this._virtualPeers.get(msg.connId)
          if (peer) {
            this._virtualPeers.delete(msg.connId)
            peer.emit('close', 1000, 'Peer closed')
          }
        } else if (msg.type === 'status_query') {
          this.emit('statusQuery', (statusObj) => {
            if (ws.open) ws.sendText(JSON.stringify({ type: 'status_reply', id: msg.id, status: statusObj }))
          })
        }
      })

      ws.on('close', () => {
        if (this._pluginWs === ws) this._pluginWs = null
        this.emit('pluginDisconnected')
      })
    })

    const addr = await this._wss.listen(this.port, this.host)
    this._boundPort = typeof addr === 'object' && addr ? addr.port : this.port
    return { host: this.host, port: this._boundPort, token: this.token }
  }

  /** Opens an outbound virtual binary stream to a paired Kettu host via `sh.kettu/main.js`. */
  openOutbound(targetHostId) {
    if (!this.connected) {
      throw new Error('Kettu plugin bus is not connected; enable Remote Workspace in Kettu first')
    }
    const connId = crypto.randomBytes(12).toString('base64url')
    return this._createVirtualPeer(connId, targetHostId)
  }

  _createVirtualPeer(connId, peerHostId) {
    const peer = new EventEmitter()
    peer.connId = connId
    peer.peerHostId = peerHostId
    peer.sendBinary = (buf) => {
      if (!this._pluginWs || !this._pluginWs.open) return
      this._pluginWs.sendText(
        JSON.stringify({
          type: 'send_remote',
          hostId: peerHostId,
          connId,
          b64: Buffer.from(buf).toString('base64'),
        }),
      )
    }
    peer.close = () => {
      this._virtualPeers.delete(connId)
      if (this._pluginWs && this._pluginWs.open) {
        this._pluginWs.sendText(JSON.stringify({ type: 'close_remote', hostId: peerHostId, connId }))
      }
      peer.emit('close', 1000, 'Closed')
    }
    this._virtualPeers.set(connId, peer)
    return peer
  }

  async stop() {
    for (const peer of this._virtualPeers.values()) peer.emit('close', 1001, 'Bridge stopping')
    this._virtualPeers.clear()
    if (this._wss) {
      await this._wss.close()
      this._wss = null
    }
  }
}

/**
 * Host-side listener accepting encrypted peer connections over any combination of:
 *   - Kettu Relay Protocol 1
 *   - Direct WebSocket (LAN / VPN)
 *   - Kettu Plugin Stream Bus bridge
 * Emits `'channel'` `(channel: EncryptedChannel, meta: { via: 'relay' | 'direct' | 'kettu-bus' })`.
 */
export class HostTransportListener extends EventEmitter {
  /**
   * @param {{
   *   identity: { hostId: string; ed25519PrivateKey: any; ed25519PublicRaw: Buffer; x25519PrivateKey: any; x25519PublicRaw: Buffer };
   *   secretBytes: Buffer;
   *   relay?: { origin: string; token: string; pin?: string | null } | null;
   *   direct?: { host: string; port: number } | null;
   *   kettuBus?: { port?: number; token?: string } | null;
   * }} options
   */
  constructor(options) {
    super()
    this.identity = options.identity
    this.secretBytes = options.secretBytes
    this.relayConfig = options.relay ?? null
    this.directConfig = options.direct ?? null
    this.kettuBusConfig = options.kettuBus ?? null

    this._relaySession = null
    this._directWss = null
    this._kettuBus = null
    this.directAddress = null
    this.kettuBusInfo = null
  }

  get kettuBus() {
    return this._kettuBus
  }

  async start() {
    if (this.directConfig) {
      this._directWss = createWebSocketServer({
        verifyClient: (req) => (req.url === '/ws' ? { ok: true } : { ok: false, status: 404, reason: 'Not Found' }),
      })
      this._directWss.on('connection', (ws) => {
        const ch = attachEncryptedWebSocket(ws, {
          role: 'responder',
          hostId: this.identity.hostId,
          secretBytes: this.secretBytes,
          localX25519PrivateKey: this.identity.x25519PrivateKey,
          localX25519PublicRaw: this.identity.x25519PublicRaw,
        })
        ch.ready.then(
          () => this.emit('channel', ch, { via: 'direct' }),
          (err) => this.emit('authError', err, { via: 'direct' }),
        )
      })
      const addr = await this._directWss.listen(this.directConfig.port, this.directConfig.host)
      const boundPort = typeof addr === 'object' && addr ? addr.port : this.directConfig.port
      this.directAddress = { host: this.directConfig.host, port: boundPort }
    }

    if (this.relayConfig) {
      this._relaySession = new RelayHostSession({
        origin: this.relayConfig.origin,
        token: this.relayConfig.token,
        pin: this.relayConfig.pin,
        identity: this.identity,
      })
      this._relaySession.on('connection', (ws) => {
        const ch = attachEncryptedWebSocket(ws, {
          role: 'responder',
          hostId: this.identity.hostId,
          secretBytes: this.secretBytes,
          localX25519PrivateKey: this.identity.x25519PrivateKey,
          localX25519PublicRaw: this.identity.x25519PublicRaw,
        })
        ch.ready.then(
          () => this.emit('channel', ch, { via: 'relay' }),
          (err) => this.emit('authError', err, { via: 'relay' }),
        )
      })
      this._relaySession.on('error', (err) => this.emit('error', err))
      this._relaySession.on('drain', () => this.emit('drain'))
      await this._relaySession.start()
    }

    if (this.kettuBusConfig) {
      this._kettuBus = new KettuBusBridge(this.kettuBusConfig)
      this._kettuBus.on('incoming', (peer) => {
        const ch = new EncryptedChannel({
          role: 'responder',
          hostId: this.identity.hostId,
          secretBytes: this.secretBytes,
          localX25519PrivateKey: this.identity.x25519PrivateKey,
          localX25519PublicRaw: this.identity.x25519PublicRaw,
          sendRaw: (buf) => peer.sendBinary(buf),
          closeRaw: () => peer.close(),
        })
        peer.on('frame', (buf) => ch.handleRawFrame(buf))
        peer.on('close', (code, reason) => ch.close(code, reason))
        ch.ready.then(
          () => this.emit('channel', ch, { via: 'kettu-bus' }),
          (err) => this.emit('authError', err, { via: 'kettu-bus' }),
        )
      })
      this.kettuBusInfo = await this._kettuBus.start()
    }
  }

  async stop() {
    if (this._relaySession) {
      this._relaySession.stop()
      this._relaySession = null
    }
    if (this._directWss) {
      await this._directWss.close()
      this._directWss = null
    }
    if (this._kettuBus) {
      await this._kettuBus.stop()
      this._kettuBus = null
    }
  }
}

/**
 * Client-side (Mac Mini) dialer connecting to the Local Machine via the fastest available path:
 * Direct LAN/VPN (first when present) -> Kettu Relay Protocol 1 -> Kettu Plugin Stream Bus.
 *
 * @param {{
 *   hostId: string;
 *   x25519PublicRaw: Buffer;
 *   secretBytes: Buffer;
 *   directUrl?: string | null;
 *   relayOrigin?: string | null;
 *   relayPin?: string | null;
 *   relayToken?: string | null;
 *   kettuHostId?: string | null;
 *   kettuBus?: KettuBusBridge | null;
 *   timeoutMs?: number;
 * }} target
 * @returns {Promise<{ channel: EncryptedChannel; via: 'direct' | 'relay' | 'kettu-bus' }>}
 */
export async function dialEncryptedHost(target) {
  const errors = []

  // 1. Direct LAN/VPN WebSocket (lowest latency)
  if (target.directUrl) {
    try {
      const ws = await connectWebSocket(target.directUrl, {
        timeoutMs: Math.min(target.timeoutMs ?? 5_000, 5_000),
      })
      const ch = attachEncryptedWebSocket(ws, {
        role: 'initiator',
        hostId: target.hostId,
        secretBytes: target.secretBytes,
        peerX25519PublicRaw: target.x25519PublicRaw,
      })
      ch.startHandshake()
      await ch.ready
      return { channel: ch, via: 'direct' }
    } catch (err) {
      errors.push(`direct: ${err.message}`)
    }
  }

  // 2. Kettu Relay Protocol 1
  if (target.relayOrigin) {
    try {
      const ws = await connectViaRelay({
        origin: target.relayOrigin,
        hostId: target.hostId,
        token: target.relayToken,
        pin: target.relayPin,
        timeoutMs: target.timeoutMs ?? 15_000,
      })
      const ch = attachEncryptedWebSocket(ws, {
        role: 'initiator',
        hostId: target.hostId,
        secretBytes: target.secretBytes,
        peerX25519PublicRaw: target.x25519PublicRaw,
      })
      ch.startHandshake()
      await ch.ready
      return { channel: ch, via: 'relay' }
    } catch (err) {
      errors.push(`relay: ${err.message}`)
    }
  }

  // 3. Kettu Plugin Stream Bus (official Kettu Relay / Data Lane via sh.kettu/main.js)
  if (target.kettuHostId && target.kettuBus && target.kettuBus.connected) {
    try {
      const peer = target.kettuBus.openOutbound(target.kettuHostId)
      const ch = new EncryptedChannel({
        role: 'initiator',
        hostId: target.hostId,
        secretBytes: target.secretBytes,
        peerX25519PublicRaw: target.x25519PublicRaw,
        sendRaw: (buf) => peer.sendBinary(buf),
        closeRaw: () => peer.close(),
      })
      peer.on('frame', (buf) => ch.handleRawFrame(buf))
      peer.on('close', (code, reason) => ch.close(code, reason))
      ch.startHandshake()
      await ch.ready
      return { channel: ch, via: 'kettu-bus' }
    } catch (err) {
      errors.push(`kettu-bus: ${err.message}`)
    }
  }

  throw new Error(`Unable to connect to host ${target.hostId} (${errors.join('; ') || 'no transport configured'})`)
}
