// Kettu Relay Protocol 1 client (host control socket + accept sockets + device connect socket).
// Spec-compliant with KettuAI/relay PROTOCOL.md:
//   - GET /v1 discovery
//   - Host control socket: /v1/hosts/<id> (challenge -> Ed25519 sign-in -> ready -> incoming)
//   - Host accept socket:  /v1/hosts/<id>/accept/<token>
//   - Device socket:       /v1/hosts/<id>/connect (connect -> joined -> binary E2EE frames)
//   - Text ping/pong keepalive, drain handling, SPKI TLS pinning, and backoff reconnect.

import { EventEmitter } from 'node:events'
import { signRelayChallenge } from './crypto.mjs'
import { connectWebSocket, httpGet } from './ws.mjs'

const RELAY_MAX_FRAME_BYTES = 64 * 1024
const PING_INTERVAL_MS = 25_000

function originToWsBase(origin) {
  const parsed = new URL(origin)
  const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${parsed.host}`
}

/**
 * Discovers a Kettu relay at `origin` via `GET /v1` and verifies Protocol 1 compatibility.
 * @param {string} origin
 * @param {{ pin?: string | null; timeoutMs?: number }} [options]
 */
export async function discoverRelay(origin, options = {}) {
  const { status, body } = await httpGet(`${origin.replace(/\/$/, '')}/v1`, {
    pin: options.pin,
    timeoutMs: options.timeoutMs ?? 8_000,
  })
  if (status !== 200) {
    throw new Error(`Relay discovery failed with HTTP ${status}`)
  }
  const info = JSON.parse(body)
  if (info.relay !== 'kettu' || info.protocol !== 1) {
    throw new Error(`Incompatible relay protocol: ${JSON.stringify(info)}`)
  }
  return info
}

/**
 * Host-side control socket maintaining sign-in to a Kettu Relay Protocol 1 server.
 * Emits:
 *   - 'ready'
 *   - 'connection' (ws: WebSocketConn) — an accepted binary socket joined with a peer device
 *   - 'drain'
 *   - 'disconnected' (code, reason)
 *   - 'error' (err)
 */
export class RelayHostSession extends EventEmitter {
  /**
   * @param {{
   *   origin: string;
   *   token: string;
   *   pin?: string | null;
   *   identity: { hostId: string; ed25519PrivateKey: any; ed25519PublicRaw: Buffer; x25519PublicRaw: Buffer };
   *   profileName?: string;
   *   reconnect?: boolean;
   * }} options
   */
  constructor(options) {
    super()
    this.origin = options.origin.replace(/\/$/, '')
    this.token = options.token
    this.pin = options.pin ?? null
    this.identity = options.identity
    this.profileName = options.profileName ?? null
    this.reconnect = options.reconnect !== false

    this._ws = null
    this._pingTimer = null
    this._reconnectTimer = null
    this._stopped = false
    this._backoffMs = 1_000
    this._ready = false
  }

  get ready() {
    return this._ready
  }

  async start() {
    this._stopped = false
    return this._connectOnce()
  }

  stop() {
    this._stopped = true
    this._ready = false
    clearInterval(this._pingTimer)
    clearTimeout(this._reconnectTimer)
    this._pingTimer = null
    this._reconnectTimer = null
    if (this._ws) {
      this._ws.close(1000, 'Host stopping')
      this._ws = null
    }
  }

  async _connectOnce() {
    const wsUrl = `${originToWsBase(this.origin)}/v1/hosts/${this.identity.hostId}`
    const ws = await connectWebSocket(wsUrl, {
      pin: this.pin,
      maxPayloadBytes: RELAY_MAX_FRAME_BYTES,
    })
    this._ws = ws

    return new Promise((resolve, reject) => {
      let settled = false
      const settle = (err) => {
        if (settled) return
        settled = true
        if (err) reject(err)
        else resolve()
      }

      ws.on('message', (data, isBinary) => {
        if (isBinary) return
        if (data === 'pong') return
        if (data === 'ping') {
          ws.sendText('pong')
          return
        }
        let msg
        try {
          msg = JSON.parse(data)
        } catch {
          return
        }

        if (msg.type === 'challenge' && typeof msg.nonce === 'string') {
          const signature = signRelayChallenge({
            ed25519PrivateKey: this.identity.ed25519PrivateKey,
            origin: this.origin,
            hostId: this.identity.hostId,
            nonce: msg.nonce,
          })
          ws.sendText(
            JSON.stringify({
              type: 'sign-in',
              publicKey: this.identity.ed25519PublicRaw.toString('base64url'),
              signature,
              token: this.token,
            }),
          )
          return
        }

        if (msg.type === 'ready') {
          this._ready = true
          this._backoffMs = 1_000
          clearInterval(this._pingTimer)
          this._pingTimer = setInterval(() => {
            if (this._ws && this._ws.open) {
              try {
                this._ws.sendText('ping')
              } catch {
                // ignore
              }
            }
          }, PING_INTERVAL_MS)
          this._pingTimer.unref?.()
          this.emit('ready')
          settle(null)
          return
        }

        if (msg.type === 'incoming' && typeof msg.token === 'string') {
          this._acceptIncoming(msg.token).catch((err) => this.emit('error', err))
          return
        }

        if (msg.type === 'drain') {
          this.emit('drain')
          return
        }

        if (msg.type === 'replaced') {
          this._stopped = true
          this.emit('error', new Error('Relay host session replaced by another connection with same hostId'))
        }
      })

      ws.on('error', (err) => {
        if (!settled) settle(err)
        else this.emit('error', err)
      })

      ws.on('close', (code, reason) => {
        clearInterval(this._pingTimer)
        this._pingTimer = null
        this._ready = false
        if (this._ws === ws) this._ws = null
        if (!settled) {
          settle(new Error(`Relay sign-in closed (${code} ${reason})`.trim()))
        } else {
          this.emit('disconnected', code, reason)
        }
        // Do not auto-reconnect on auth failure (4401) or replacement (4409).
        if (!this._stopped && this.reconnect && code !== 4401 && code !== 4409) {
          this._scheduleReconnect()
        }
      })
    })
  }

  async _acceptIncoming(acceptToken) {
    const wsUrl = `${originToWsBase(this.origin)}/v1/hosts/${this.identity.hostId}/accept/${encodeURIComponent(acceptToken)}`
    const pairWs = await connectWebSocket(wsUrl, {
      pin: this.pin,
      maxPayloadBytes: RELAY_MAX_FRAME_BYTES,
    })
    this.emit('connection', pairWs)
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
}

/**
 * Device-side connect to a host signed into a Kettu Relay Protocol 1 server.
 * Resolves with a live binary-ready `WebSocketConn` once the relay replies `{"type":"joined"}`.
 *
 * @param {{
 *   origin: string;
 *   hostId: string;
 *   token?: string | null;
 *   pin?: string | null;
 *   timeoutMs?: number;
 * }} options
 */
export async function connectViaRelay(options) {
  const origin = options.origin.replace(/\/$/, '')
  const wsUrl = `${originToWsBase(origin)}/v1/hosts/${options.hostId}/connect`
  const ws = await connectWebSocket(wsUrl, {
    pin: options.pin ?? null,
    timeoutMs: options.timeoutMs ?? 15_000,
    maxPayloadBytes: RELAY_MAX_FRAME_BYTES,
  })

  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      ws.close(1000, 'Join timeout')
      reject(new Error('Timed out waiting for host to join via relay'))
    }, options.timeoutMs ?? 15_000)

    const finish = (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      ws.removeListener('message', onMsg)
      ws.removeListener('close', onClose)
      ws.removeListener('error', onErr)
      if (err) reject(err)
      else resolve(ws)
    }

    const onMsg = (data, isBinary) => {
      if (isBinary) return
      if (data === 'pong') return
      let msg
      try {
        msg = JSON.parse(data)
      } catch {
        return
      }
      if (msg.type === 'joined') {
        finish(null)
      } else if (msg.type === 'drain') {
        ws.emit('drain')
      }
    }
    const onClose = (code, reason) => {
      finish(new Error(`Relay connect closed before join (${code} ${reason})`.trim()))
    }
    const onErr = (err) => finish(err)

    ws.on('message', onMsg)
    ws.on('close', onClose)
    ws.on('error', onErr)

    const connectMsg = {
      type: 'connect',
      features: ['drain'],
      ...(options.token ? { token: options.token } : {}),
    }
    ws.sendText(JSON.stringify(connectMsg))
  })
}
