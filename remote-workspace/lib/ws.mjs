// Zero-dependency RFC 6455 WebSocket client & server built on node:http / node:tls / node:crypto.
// Supports TLS SPKI SHA-256 certificate pinning (required by Kettu bare-IP relays), binary/text
// frames, fragmentation, ping/pong keepalive, and Relay custom close codes (4400-4429).

import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import net from 'node:net'
import tls from 'node:tls'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

const OPCODE_CONTINUATION = 0x0
const OPCODE_TEXT = 0x1
const OPCODE_BINARY = 0x2
const OPCODE_CLOSE = 0x8
const OPCODE_PING = 0x9
const OPCODE_PONG = 0xa

const DEFAULT_MAX_PAYLOAD = 1024 * 1024 // 1 MiB

/**
 * Computes the SPKI SHA-256 certificate pin (43-char unpadded base64url) from a TLS peer cert,
 * matching Kettu Relay Protocol 1's `&pin=` specification.
 */
export function computeCertSpkiPin(cert) {
  if (!cert || !cert.raw || !Buffer.isBuffer(cert.raw)) return null
  const x509 = new crypto.X509Certificate(cert.raw)
  const spkiDer = x509.publicKey.export({ type: 'spki', format: 'der' })
  return crypto.createHash('sha256').update(spkiDer).digest('base64url')
}

function constantTimeStringEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function encodeFrame(opcode, payload, mask) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload ?? '', 'utf8')
  const len = data.length
  let headerLen = 2
  if (len >= 126 && len < 65536) headerLen += 2
  else if (len >= 65536) headerLen += 8
  if (mask) headerLen += 4

  const frame = Buffer.allocUnsafe(headerLen + len)
  frame[0] = 0x80 | (opcode & 0x0f)
  let offset = 2
  if (len < 126) {
    frame[1] = (mask ? 0x80 : 0) | len
  } else if (len < 65536) {
    frame[1] = (mask ? 0x80 : 0) | 126
    frame.writeUInt16BE(len, 2)
    offset = 4
  } else {
    frame[1] = (mask ? 0x80 : 0) | 127
    frame.writeBigUInt64BE(BigInt(len), 2)
    offset = 10
  }

  if (mask) {
    const maskKey = crypto.randomBytes(4)
    maskKey.copy(frame, offset)
    offset += 4
    for (let i = 0; i < len; i++) {
      frame[offset + i] = data[i] ^ maskKey[i & 3]
    }
  } else {
    data.copy(frame, offset)
  }
  return frame
}

export class WebSocketConn extends EventEmitter {
  /**
   * @param {net.Socket | tls.TLSSocket} socket
   * @param {{ isClient: boolean; maxPayloadBytes?: number; initialBuffer?: Buffer }} options
   */
  constructor(socket, options) {
    super()
    this.socket = socket
    this.isClient = options.isClient
    this.maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD
    this.readyState = 'open'
    this._closed = false
    this._closeSent = false
    this._closeCode = 1006
    this._closeReason = ''
    this._buffer = Buffer.alloc(0)
    this._fragOpcode = null
    this._fragChunks = []
    this._fragBytes = 0
    this._earlyMessages = []

    this.on('newListener', (event) => {
      if (event === 'message' && this._earlyMessages.length > 0) {
        queueMicrotask(() => {
          while (this._earlyMessages.length > 0 && this.listenerCount('message') > 0 && !this._closed) {
            const [data, isBinary] = this._earlyMessages.shift()
            this.emit('message', data, isBinary)
          }
        })
      }
    })

    socket.setNoDelay(true)
    socket.on('data', (chunk) => this._onData(chunk))
    socket.on('error', (err) => {
      if (!this._closed) this.emit('error', err)
    })
    socket.on('close', () => {
      this._finishClose(this._closeCode, this._closeReason)
    })

    if (options.initialBuffer && options.initialBuffer.length > 0) {
      queueMicrotask(() => {
        if (!this._closed) this._onData(options.initialBuffer)
      })
    }
  }

  get open() {
    return this.readyState === 'open'
  }

  sendText(text) {
    if (this.readyState !== 'open') throw new Error('WebSocket is not open')
    const buf = Buffer.from(String(text), 'utf8')
    this.socket.write(encodeFrame(OPCODE_TEXT, buf, this.isClient))
  }

  sendBinary(data) {
    if (this.readyState !== 'open') throw new Error('WebSocket is not open')
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
    this.socket.write(encodeFrame(OPCODE_BINARY, buf, this.isClient))
  }

  ping(data = Buffer.alloc(0)) {
    if (this.readyState !== 'open') return
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
    this.socket.write(encodeFrame(OPCODE_PING, buf.subarray(0, 125), this.isClient))
  }

  pong(data = Buffer.alloc(0)) {
    if (this.readyState !== 'open') return
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
    this.socket.write(encodeFrame(OPCODE_PONG, buf.subarray(0, 125), this.isClient))
  }

  close(code = 1000, reason = '') {
    if (this._closed || this._closeSent) return
    this._closeSent = true
    this.readyState = 'closing'
    this._closeCode = code
    this._closeReason = reason
    const reasonBuf = Buffer.from(String(reason), 'utf8').subarray(0, 123)
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length)
    payload.writeUInt16BE(code, 0)
    reasonBuf.copy(payload, 2)
    try {
      this.socket.write(encodeFrame(OPCODE_CLOSE, payload, this.isClient))
      this.socket.end()
    } catch {
      this.socket.destroy()
    }
  }

  terminate() {
    if (this._closed) return
    this.readyState = 'closed'
    this.socket.destroy()
  }

  _finishClose(code, reason) {
    if (this._closed) return
    this._closed = true
    this.readyState = 'closed'
    this.emit('close', code, reason)
  }

  _failProtocol(code, reason) {
    if (!this._closeSent) {
      this.close(code, reason)
    }
    this.socket.destroy()
  }

  _onData(chunk) {
    if (this._closed) return
    this._buffer = this._buffer.length === 0 ? chunk : Buffer.concat([this._buffer, chunk])

    while (this._buffer.length >= 2 && !this._closed) {
      const b0 = this._buffer[0]
      const b1 = this._buffer[1]
      const fin = (b0 & 0x80) !== 0
      const rsv = b0 & 0x70
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let payloadLen = b1 & 0x7f
      let offset = 2

      if (rsv !== 0) {
        this._failProtocol(1002, 'RSV bits unsupported')
        return
      }
      if (this.isClient && masked) {
        this._failProtocol(1002, 'Server frame must not be masked')
        return
      }
      if (!this.isClient && !masked) {
        this._failProtocol(1002, 'Client frame must be masked')
        return
      }

      if (payloadLen === 126) {
        if (this._buffer.length < 4) return
        payloadLen = this._buffer.readUInt16BE(2)
        offset = 4
      } else if (payloadLen === 127) {
        if (this._buffer.length < 10) return
        const bigLen = this._buffer.readBigUInt64BE(2)
        if (bigLen > BigInt(this.maxPayloadBytes)) {
          this._failProtocol(1009, 'Frame too large')
          return
        }
        payloadLen = Number(bigLen)
        offset = 10
      }

      if (payloadLen > this.maxPayloadBytes) {
        this._failProtocol(1009, 'Frame too large')
        return
      }

      const maskLen = masked ? 4 : 0
      const totalLen = offset + maskLen + payloadLen
      if (this._buffer.length < totalLen) return

      let payload
      if (masked) {
        const maskKey = this._buffer.subarray(offset, offset + 4)
        const raw = this._buffer.subarray(offset + 4, totalLen)
        payload = Buffer.allocUnsafe(payloadLen)
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = raw[i] ^ maskKey[i & 3]
        }
      } else {
        payload = Buffer.from(this._buffer.subarray(offset, totalLen))
      }

      this._buffer = this._buffer.subarray(totalLen)
      this._handleFrame(fin, opcode, payload)
    }
  }

  _handleFrame(fin, opcode, payload) {
    // Control frames (0x8 - 0xF) must not be fragmented and <= 125 bytes.
    if (opcode >= 0x8) {
      if (!fin || payload.length > 125) {
        this._failProtocol(1002, 'Invalid control frame')
        return
      }
      if (opcode === OPCODE_PING) {
        this.emit('ping', payload)
        this.pong(payload)
        return
      }
      if (opcode === OPCODE_PONG) {
        this.emit('pong', payload)
        return
      }
      if (opcode === OPCODE_CLOSE) {
        let code = 1005
        let reason = ''
        if (payload.length >= 2) {
          code = payload.readUInt16BE(0)
          reason = payload.subarray(2).toString('utf8')
        }
        this._closeCode = code
        this._closeReason = reason
        if (!this._closeSent) {
          this.close(code, reason)
        } else {
          this.socket.end()
        }
        return
      }
      this._failProtocol(1002, 'Unknown control opcode')
      return
    }

    // Data frames.
    if (opcode === OPCODE_CONTINUATION) {
      if (this._fragOpcode === null) {
        this._failProtocol(1002, 'Unexpected continuation frame')
        return
      }
      this._fragBytes += payload.length
      if (this._fragBytes > this.maxPayloadBytes) {
        this._failProtocol(1009, 'Message too large')
        return
      }
      this._fragChunks.push(payload)
      if (fin) {
        const full = Buffer.concat(this._fragChunks)
        const op = this._fragOpcode
        this._fragOpcode = null
        this._fragChunks = []
        this._fragBytes = 0
        this._deliverData(op, full)
      }
      return
    }

    if (opcode !== OPCODE_TEXT && opcode !== OPCODE_BINARY) {
      this._failProtocol(1002, 'Unknown data opcode')
      return
    }
    if (this._fragOpcode !== null) {
      this._failProtocol(1002, 'Interleaved data frame')
      return
    }
    if (fin) {
      this._deliverData(opcode, payload)
    } else {
      this._fragOpcode = opcode
      this._fragChunks = [payload]
      this._fragBytes = payload.length
    }
  }

  _deliverData(opcode, payload) {
    const isBinary = opcode === OPCODE_BINARY
    const data = isBinary ? payload : payload.toString('utf8')
    if (this.listenerCount('message') === 0) {
      if (this._earlyMessages.length < 128) this._earlyMessages.push([data, isBinary])
      return
    }
    this.emit('message', data, isBinary)
  }
}

/**
 * Connects a WebSocket client to a `ws://` or `wss://` URL.
 * Supports optional SPKI SHA-256 certificate pin (`options.pin`) for IP-based relays.
 *
 * @param {string} targetUrl
 * @param {{
 *   headers?: Record<string, string>;
 *   pin?: string | null;
 *   timeoutMs?: number;
 *   maxPayloadBytes?: number;
 *   ca?: string | Buffer;
 * }} [options]
 * @returns {Promise<WebSocketConn>}
 */
export function connectWebSocket(targetUrl, options = {}) {
  const parsed = new URL(targetUrl)
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return Promise.reject(new Error(`Unsupported WebSocket scheme: ${parsed.protocol}`))
  }

  const secure = parsed.protocol === 'wss:'
  const host = parsed.hostname
  const port = parsed.port ? Number(parsed.port) : secure ? 443 : 80
  const pathWithQuery = `${parsed.pathname || '/'}${parsed.search || ''}`
  const wsKey = crypto.randomBytes(16).toString('base64')
  const expectedAccept = crypto.createHash('sha1').update(wsKey + WS_GUID).digest('base64')
  const timeoutMs = options.timeoutMs ?? 15_000

  return new Promise((resolve, reject) => {
    let settled = false
    const fail = (err, sock) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (sock) sock.destroy()
      reject(err)
    }

    const timer = setTimeout(() => {
      fail(new Error(`WebSocket connect timeout (${timeoutMs}ms) to ${parsed.origin}`), socket)
    }, timeoutMs)

    const socket = secure
      ? tls.connect({
          host,
          port,
          servername: net.isIP(host) ? undefined : host,
          rejectUnauthorized: !options.pin,
          ca: options.ca,
        })
      : net.connect({ host, port })

    socket.on('error', (err) => fail(err, socket))

    const onConnected = () => {
      if (secure && options.pin) {
        const peerCert = /** @type {tls.TLSSocket} */ (socket).getPeerCertificate(true)
        const actualPin = computeCertSpkiPin(peerCert)
        if (!actualPin || !constantTimeStringEqual(actualPin, options.pin)) {
          fail(new Error('Relay TLS certificate pin mismatch'), socket)
          return
        }
      }

      const hostHeader = parsed.port ? `${host}:${parsed.port}` : host
      const headerLines = [
        `GET ${pathWithQuery} HTTP/1.1`,
        `Host: ${hostHeader}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
      ]
      for (const [k, v] of Object.entries(options.headers ?? {})) {
        if (/[\r\n]/.test(k) || /[\r\n]/.test(v)) {
          fail(new Error(`Invalid header: ${k}`), socket)
          return
        }
        headerLines.push(`${k}: ${v}`)
      }
      headerLines.push('', '')
      socket.write(headerLines.join('\r\n'))
    }

    socket.once(secure ? 'secureConnect' : 'connect', onConnected)

    let headBuf = Buffer.alloc(0)
    const onHeadData = (chunk) => {
      headBuf = headBuf.length === 0 ? chunk : Buffer.concat([headBuf, chunk])
      if (headBuf.length > 32 * 1024) {
        fail(new Error('WebSocket handshake response too large'), socket)
        return
      }
      const marker = headBuf.indexOf('\r\n\r\n')
      if (marker === -1) return

      socket.removeListener('data', onHeadData)
      const headText = headBuf.subarray(0, marker).toString('latin1')
      const remainder = headBuf.subarray(marker + 4)
      const lines = headText.split('\r\n')
      const statusMatch = /^HTTP\/1\.1 (\d{3})\s*(.*)$/.exec(lines[0] ?? '')
      if (!statusMatch) {
        fail(new Error('Malformed HTTP upgrade response'), socket)
        return
      }
      const status = Number(statusMatch[1])
      const headers = new Map()
      for (let i = 1; i < lines.length; i++) {
        const colon = lines[i].indexOf(':')
        if (colon === -1) continue
        const key = lines[i].slice(0, colon).trim().toLowerCase()
        const val = lines[i].slice(colon + 1).trim()
        headers.set(key, val)
      }
      if (status !== 101) {
        const err = new Error(`WebSocket upgrade failed with HTTP ${status} ${statusMatch[2]}`.trim())
        /** @type {any} */ (err).statusCode = status
        /** @type {any} */ (err).retryAfter = headers.get('retry-after')
        fail(err, socket)
        return
      }
      const accept = headers.get('sec-websocket-accept') ?? ''
      if (!constantTimeStringEqual(accept, expectedAccept)) {
        fail(new Error('Invalid Sec-WebSocket-Accept header'), socket)
        return
      }

      if (settled) return
      settled = true
      clearTimeout(timer)
      const conn = new WebSocketConn(socket, {
        isClient: true,
        maxPayloadBytes: options.maxPayloadBytes,
        initialBuffer: remainder,
      })
      resolve(conn)
    }
    socket.on('data', onHeadData)
  })
}

/**
 * Lightweight zero-dependency WebSocket server attached to a Node http.Server.
 *
 * @param {{
 *   server?: http.Server;
 *   maxPayloadBytes?: number;
 *   verifyClient?: (req: http.IncomingMessage) => boolean | { ok: boolean; status?: number; reason?: string };
 * }} [options]
 */
export function createWebSocketServer(options = {}) {
  const emitter = new EventEmitter()
  const server = options.server ?? http.createServer((_req, res) => {
    res.writeHead(426, { 'Content-Type': 'text/plain' })
    res.end('Upgrade Required')
  })

  const clients = new Set()

  server.on('upgrade', (req, socket, head) => {
    const upgradeHeader = String(req.headers.upgrade ?? '').toLowerCase()
    const key = req.headers['sec-websocket-key']
    const version = req.headers['sec-websocket-version']
    if (upgradeHeader !== 'websocket' || typeof key !== 'string' || version !== '13') {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }

    if (options.verifyClient) {
      const verdict = options.verifyClient(req)
      const ok = typeof verdict === 'boolean' ? verdict : verdict?.ok === true
      if (!ok) {
        const status = typeof verdict === 'object' && verdict?.status ? verdict.status : 403
        const reason = typeof verdict === 'object' && verdict?.reason ? verdict.reason : 'Forbidden'
        socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n\r\n`)
        socket.destroy()
        return
      }
    }

    const accept = crypto.createHash('sha1').update(key.trim() + WS_GUID).digest('base64')
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n'),
    )

    const conn = new WebSocketConn(socket, {
      isClient: false,
      maxPayloadBytes: options.maxPayloadBytes,
      initialBuffer: head,
    })
    clients.add(conn)
    conn.on('close', () => clients.delete(conn))
    emitter.emit('connection', conn, req)
  })

  return Object.assign(emitter, {
    server,
    clients,
    /**
     * @param {number} port
     * @param {string} [host]
     */
    listen(port, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.removeListener('error', reject)
          const addr = server.address()
          resolve(addr)
        })
      })
    },
    close() {
      for (const client of clients) client.close(1001, 'Server shutting down')
      clients.clear()
      return new Promise((resolve) => server.close(() => resolve()))
    },
  })
}

/**
 * Simple HTTPS/HTTP JSON GET helper that also supports TLS SPKI certificate pinning.
 *
 * @param {string} targetUrl
 * @param {{ headers?: Record<string, string>; pin?: string | null; timeoutMs?: number; ca?: string | Buffer }} [options]
 * @returns {Promise<{ status: number; body: string }>}
 */
export function httpGet(targetUrl, options = {}) {
  const parsed = new URL(targetUrl)
  const secure = parsed.protocol === 'https:'
  const host = parsed.hostname
  const port = parsed.port ? Number(parsed.port) : secure ? 443 : 80
  const pathWithQuery = `${parsed.pathname || '/'}${parsed.search || ''}`
  const timeoutMs = options.timeoutMs ?? 10_000

  return new Promise((resolve, reject) => {
    let settled = false
    const done = (err, res) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve(res)
    }

    const socket = secure
      ? tls.connect({
          host,
          port,
          servername: net.isIP(host) ? undefined : host,
          rejectUnauthorized: !options.pin,
          ca: options.ca,
        })
      : net.connect({ host, port })

    const timer = setTimeout(() => {
      socket.destroy()
      done(new Error(`HTTP GET timeout (${timeoutMs}ms) to ${targetUrl}`))
    }, timeoutMs)

    socket.on('error', (err) => done(err))

    socket.once(secure ? 'secureConnect' : 'connect', () => {
      if (secure && options.pin) {
        const peerCert = /** @type {tls.TLSSocket} */ (socket).getPeerCertificate(true)
        const actualPin = computeCertSpkiPin(peerCert)
        if (!actualPin || !constantTimeStringEqual(actualPin, options.pin)) {
          socket.destroy()
          done(new Error('Relay TLS certificate pin mismatch'))
          return
        }
      }
      const hostHeader = parsed.port ? `${host}:${parsed.port}` : host
      const lines = [
        `GET ${pathWithQuery} HTTP/1.1`,
        `Host: ${hostHeader}`,
        'Connection: close',
        'Accept: application/json',
      ]
      for (const [k, v] of Object.entries(options.headers ?? {})) {
        lines.push(`${k}: ${v}`)
      }
      lines.push('', '')
      socket.write(lines.join('\r\n'))
    })

    const chunks = []
    let total = 0
    socket.on('data', (chunk) => {
      total += chunk.length
      if (total > 512 * 1024) {
        socket.destroy()
        done(new Error('HTTP response too large'))
        return
      }
      chunks.push(chunk)
    })
    socket.on('end', () => {
      const raw = Buffer.concat(chunks)
      const sep = raw.indexOf('\r\n\r\n')
      if (sep === -1) {
        done(new Error('Malformed HTTP response'))
        return
      }
      const head = raw.subarray(0, sep).toString('latin1')
      const bodyRaw = raw.subarray(sep + 4)
      const lines = head.split('\r\n')
      const match = /^HTTP\/1\.[01] (\d{3})/.exec(lines[0] ?? '')
      if (!match) {
        done(new Error('Invalid HTTP status line'))
        return
      }
      const status = Number(match[1])
      const isChunked = lines.some((line) => /^transfer-encoding:\s*chunked$/i.test(line.trim()))
      const body = isChunked ? decodeChunked(bodyRaw).toString('utf8') : bodyRaw.toString('utf8')
      done(null, { status, body })
    })
  })
}

function decodeChunked(buf) {
  const out = []
  let pos = 0
  while (pos < buf.length) {
    const crlf = buf.indexOf('\r\n', pos)
    if (crlf === -1) break
    const sizeHex = buf.subarray(pos, crlf).toString('ascii').split(';')[0].trim()
    const size = parseInt(sizeHex, 16)
    if (!Number.isFinite(size) || size === 0) break
    const start = crlf + 2
    out.push(buf.subarray(start, start + size))
    pos = start + size + 2
  }
  return Buffer.concat(out)
}
