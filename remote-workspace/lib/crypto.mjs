// Zero-dependency cryptographic primitives for Kettu Remote Workspace:
// - Ed25519 host identity and Kettu Relay Protocol 1 hostId + challenge signing
// - Authenticated X25519 ECDH + PSK handshake (HKDF-SHA256 transcript binding, zero MITM)
// - Chunked AES-256-GCM encrypted binary framing (<= 52 KiB chunks, safely under Relay 64 KiB cap)
// - Periodic HKDF key ratcheting and pairing link encoding/decoding

import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'

// ASN.1 SPKI DER prefixes for raw 32-byte Ed25519 and X25519 public keys.
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

const HS_CLIENT_HELLO = 0x01
const HS_SERVER_HELLO = 0x02
const FRAME_DATA = 0x10
const FRAME_REKEY = 0x11

// Keep each encrypted binary WebSocket message comfortably below Kettu Relay's 64 KiB hard limit.
export const MAX_PLAINTEXT_CHUNK_BYTES = 48 * 1024
export const MAX_REASSEMBLED_MESSAGE_BYTES = 32 * 1024 * 1024 // 32 MiB
const REKEY_BYTES_THRESHOLD = 512 * 1024 * 1024 // 512 MiB
const REKEY_FRAMES_THRESHOLD = 500_000

/**
 * Encodes a byte buffer to lowercase unpadded RFC 4648 base32 (`a-z2-7`).
 * @param {Buffer | Uint8Array} bytes
 */
export function encodeBase32(bytes) {
  let bits = 0
  let value = 0
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]
    bits += 8
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  }
  return out
}

/**
 * Computes Kettu Relay Protocol 1 host ID: first 16 bytes of SHA-256(raw32 Ed25519 public key)
 * encoded in lowercase unpadded base32 (26 chars of `a-z2-7`).
 * @param {Buffer} ed25519PublicRaw
 */
export function deriveHostId(ed25519PublicRaw) {
  if (!Buffer.isBuffer(ed25519PublicRaw) || ed25519PublicRaw.length !== 32) {
    throw new Error('Ed25519 public key must be 32 raw bytes')
  }
  const digest = crypto.createHash('sha256').update(ed25519PublicRaw).digest()
  return encodeBase32(digest.subarray(0, 16))
}

function publicKeyToRaw(publicKey) {
  const der = publicKey.export({ type: 'spki', format: 'der' })
  return Buffer.from(der.subarray(der.length - 32))
}

export function x25519PublicFromRaw(raw32) {
  const buf = Buffer.isBuffer(raw32) ? raw32 : Buffer.from(raw32)
  if (buf.length !== 32) throw new Error('X25519 public key must be 32 raw bytes')
  return crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, buf]),
    format: 'der',
    type: 'spki',
  })
}

export function ed25519PublicFromRaw(raw32) {
  const buf = Buffer.isBuffer(raw32) ? raw32 : Buffer.from(raw32)
  if (buf.length !== 32) throw new Error('Ed25519 public key must be 32 raw bytes')
  return crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, buf]),
    format: 'der',
    type: 'spki',
  })
}

/**
 * Generates a fresh host identity containing Ed25519 (for Kettu Relay sign-in) and X25519
 * (for end-to-end encrypted channel authentication).
 */
export function generateIdentity() {
  const ed = crypto.generateKeyPairSync('ed25519')
  const x = crypto.generateKeyPairSync('x25519')
  const edPublicRaw = publicKeyToRaw(ed.publicKey)
  const xPublicRaw = publicKeyToRaw(x.publicKey)
  return {
    hostId: deriveHostId(edPublicRaw),
    ed25519PrivateKey: ed.privateKey,
    ed25519PublicRaw: edPublicRaw,
    x25519PrivateKey: x.privateKey,
    x25519PublicRaw: xPublicRaw,
  }
}

/**
 * Loads or generates a persistent host identity stored with `0600` permissions.
 * @param {string} filePath
 */
export async function loadOrCreateIdentity(filePath) {
  try {
    const raw = JSON.parse(await fs.readFile(filePath, 'utf8'))
    const ed25519PrivateKey = crypto.createPrivateKey({
      key: Buffer.from(raw.ed25519PrivatePkcs8, 'base64url'),
      format: 'der',
      type: 'pkcs8',
    })
    const x25519PrivateKey = crypto.createPrivateKey({
      key: Buffer.from(raw.x25519PrivatePkcs8, 'base64url'),
      format: 'der',
      type: 'pkcs8',
    })
    const ed25519PublicRaw = publicKeyToRaw(crypto.createPublicKey(ed25519PrivateKey))
    const x25519PublicRaw = publicKeyToRaw(crypto.createPublicKey(x25519PrivateKey))
    return {
      hostId: deriveHostId(ed25519PublicRaw),
      ed25519PrivateKey,
      ed25519PublicRaw,
      x25519PrivateKey,
      x25519PublicRaw,
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err
  }

  const id = generateIdentity()
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const payload = JSON.stringify(
    {
      version: 1,
      hostId: id.hostId,
      ed25519PrivatePkcs8: id.ed25519PrivateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
      x25519PrivatePkcs8: id.x25519PrivateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
    },
    null,
    2,
  )
  await fs.writeFile(filePath, payload, { mode: 0o600 })
  return id
}

/**
 * Signs a Kettu Relay Protocol 1 host challenge.
 * Exact signed text (four lines joined by `\n`, no trailing newline):
 *   kettu-relay/1
 *   <relay origin>
 *   <hostId>
 *   <nonce>
 */
export function signRelayChallenge({ ed25519PrivateKey, origin, hostId, nonce }) {
  const message = Buffer.from(`kettu-relay/1\n${origin}\n${hostId}\n${nonce}`, 'utf8')
  return crypto.sign(null, message, ed25519PrivateKey).toString('base64url')
}

/**
 * Parses a Kettu self-hosted relay link such as:
 *   https://relay.example.com#key=krk_...
 *   https://203.0.113.7#key=krk_...&pin=...
 *   http://127.0.0.1:8080#key=krk_...
 */
export function parseRelayLink(raw) {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) throw new Error('Relay link cannot be empty')
  const parsed = new URL(trimmed)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported relay URL scheme: ${parsed.protocol}`)
  }
  const hash = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : ''
  const params = new URLSearchParams(hash)
  const key = params.get('key') || ''
  const pin = params.get('pin') || null
  const origin = parsed.origin
  return { origin, key, pin }
}

/**
 * Generates a 32-byte random pairing secret (base64url).
 */
export function generatePairingSecret() {
  return crypto.randomBytes(32).toString('base64url')
}

/**
 * Encodes a single-line copyable pairing link containing everything Mac Mini needs to mount
 * the local workspace over Relay, Direct LAN/VPN, or Kettu Plugin Stream Bus.
 */
export function encodePairLink({
  hostId,
  x25519PublicRaw,
  secret,
  relayOrigin,
  relayPin,
  relayToken,
  directUrl,
  kettuHostId,
  name,
}) {
  const params = new URLSearchParams()
  params.set('h', hostId)
  params.set('k', Buffer.from(x25519PublicRaw).toString('base64url'))
  params.set('s', secret)
  if (relayOrigin) params.set('r', relayOrigin)
  if (relayPin) params.set('pin', relayPin)
  if (relayToken) params.set('rt', relayToken)
  if (directUrl) params.set('d', directUrl)
  if (kettuHostId) params.set('b', kettuHostId)
  if (name) params.set('n', name)
  return `kettu-rw://v1#${params.toString()}`
}

/**
 * Decodes a `kettu-rw://v1#...` pairing link.
 */
export function decodePairLink(raw) {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed.startsWith('kettu-rw://v1#')) {
    throw new Error('Invalid pairing link: expected kettu-rw://v1#...')
  }
  const params = new URLSearchParams(trimmed.slice('kettu-rw://v1#'.length))
  const hostId = params.get('h') || ''
  const pubKeyB64 = params.get('k') || ''
  const secret = params.get('s') || ''
  if (!/^[a-z2-7]{26}$/.test(hostId)) throw new Error('Invalid hostId in pairing link')
  const x25519PublicRaw = Buffer.from(pubKeyB64, 'base64url')
  if (x25519PublicRaw.length !== 32) throw new Error('Invalid peer public key in pairing link')
  const secretBytes = Buffer.from(secret, 'base64url')
  if (secretBytes.length !== 32) throw new Error('Invalid pairing secret in pairing link')
  return {
    hostId,
    x25519PublicRaw,
    secret,
    secretBytes,
    relayOrigin: params.get('r') || null,
    relayPin: params.get('pin') || null,
    relayToken: params.get('rt') || null,
    directUrl: params.get('d') || null,
    kettuHostId: params.get('b') || null,
    name: params.get('n') || null,
  }
}

function hkdf(ikm, salt, info, length) {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, length))
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest()
}

function makeNonce(seq) {
  const nonce = Buffer.alloc(12, 0)
  nonce.writeBigUInt64BE(BigInt(seq), 4)
  return nonce
}

function ratchetKey(key) {
  return hkdf(key, Buffer.from('kettu-rw-rekey/1', 'utf8'), Buffer.from('next', 'utf8'), 32)
}

/**
 * End-to-end encrypted, mutually authenticated, chunked binary message channel.
 * Works identically on top of Kettu Relay v1, Direct WebSocket, or Kettu Plugin Stream Bus.
 *
 * Wire framing:
 *   Handshake:
 *     Initiator -> Responder: [0x01, E_i(32), mac_i(32)]  (65 bytes)
 *     Responder -> Initiator: [0x02, E_r(32), mac_r(32)]  (65 bytes)
 *   Encrypted transport frames (each <= 54 KiB, well under Relay's 64 KiB limit):
 *     [type(1=0x10), seq(8B BE), tag(16B), ciphertext(...)]
 *     where plaintext is: [msgId(4B), chunkIdx(2B), totalChunks(2B), payload(...)]
 *   Rekey frame:
 *     [type(1=0x11), seq(8B BE), tag(16B), encrypted_empty(0B)] -> rotates sender key & resets seq
 */
export class EncryptedChannel extends EventEmitter {
  /**
   * @param {{
   *   role: 'initiator' | 'responder';
   *   hostId: string;
   *   secretBytes: Buffer;
   *   peerX25519PublicRaw?: Buffer;
   *   localX25519PrivateKey?: crypto.KeyObject;
   *   localX25519PublicRaw?: Buffer;
   *   sendRaw: (buf: Buffer) => void;
   *   closeRaw?: (code?: number, reason?: string) => void;
   * }} options
   */
  constructor(options) {
    super()
    this.role = options.role
    this.hostId = options.hostId
    this.secretBytes = options.secretBytes
    this.peerX25519PublicRaw = options.peerX25519PublicRaw ?? null
    this.localX25519PrivateKey = options.localX25519PrivateKey ?? null
    this.localX25519PublicRaw = options.localX25519PublicRaw ?? null
    this._sendRaw = options.sendRaw
    this._closeRaw = options.closeRaw ?? (() => {})

    this._state = 'init'
    this._sendKey = null
    this._recvKey = null
    this._sendSeq = 0
    this._recvSeq = 0
    this._sendBytesSinceRekey = 0
    this._sendFramesSinceRekey = 0
    this._nextMsgId = 1
    this._inflight = new Map()
    this._earlyMessages = []
    this._ephemeral = null
    this._dhEs = null
    this._readyResolve = null
    this._readyReject = null
    this.ready = new Promise((resolve, reject) => {
      this._readyResolve = resolve
      this._readyReject = reject
    })
    // Prevent unhandled rejection if caller doesn't await immediately.
    this.ready.catch(() => {})

    this.on('newListener', (event) => {
      if (event === 'message' && this._earlyMessages.length > 0) {
        queueMicrotask(() => {
          while (this._earlyMessages.length > 0 && this.listenerCount('message') > 0) {
            this.emit('message', this._earlyMessages.shift())
          }
        })
      }
    })
  }

  get established() {
    return this._state === 'ready'
  }

  /** Starts the handshake on the initiator side (Mac Mini). */
  startHandshake() {
    if (this.role !== 'initiator') throw new Error('Only initiator calls startHandshake()')
    if (this._state !== 'init') return
    if (!this.peerX25519PublicRaw) throw new Error('Initiator requires peerX25519PublicRaw')

    this._state = 'handshaking'
    this._ephemeral = crypto.generateKeyPairSync('x25519')
    const ePub = publicKeyToRaw(this._ephemeral.publicKey)
    const peerPub = x25519PublicFromRaw(this.peerX25519PublicRaw)
    this._dhEs = crypto.diffieHellman({ privateKey: this._ephemeral.privateKey, publicKey: peerPub })

    const hsKey = hkdf(
      Buffer.concat([this._dhEs, this.secretBytes]),
      Buffer.from('kettu-rw-hs1/1', 'utf8'),
      Buffer.concat([ePub, this.peerX25519PublicRaw, Buffer.from(this.hostId, 'utf8')]),
      32,
    )
    const macI = hmacSha256(
      hsKey,
      Buffer.concat([
        Buffer.from('client', 'utf8'),
        ePub,
        this.peerX25519PublicRaw,
        Buffer.from(this.hostId, 'utf8'),
      ]),
    )
    const hello = Buffer.concat([Buffer.from([HS_CLIENT_HELLO]), ePub, macI])
    this._sendRaw(hello)
  }

  /** Feeds a received binary WebSocket frame into the channel. */
  handleRawFrame(frame) {
    const buf = Buffer.isBuffer(frame) ? frame : Buffer.from(frame)
    if (this._state === 'closed') return
    try {
      if (this._state !== 'ready') {
        this._handleHandshakeFrame(buf)
        return
      }
      this._handleEncryptedFrame(buf)
    } catch (err) {
      this._fail(err)
    }
  }

  /** Sends an arbitrary-size binary application message (automatically chunked & encrypted). */
  sendMessage(payload) {
    if (this._state !== 'ready') throw new Error('EncryptedChannel is not ready')
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
    if (data.length > MAX_REASSEMBLED_MESSAGE_BYTES) {
      throw new Error(`Message exceeds ${MAX_REASSEMBLED_MESSAGE_BYTES} byte limit`)
    }
    const msgId = this._nextMsgId++ >>> 0
    const totalChunks = Math.max(1, Math.ceil(data.length / MAX_PLAINTEXT_CHUNK_BYTES))
    if (totalChunks > 65535) throw new Error('Message requires too many chunks')

    for (let idx = 0; idx < totalChunks; idx++) {
      const start = idx * MAX_PLAINTEXT_CHUNK_BYTES
      const slice = data.subarray(start, start + MAX_PLAINTEXT_CHUNK_BYTES)
      const plain = Buffer.allocUnsafe(8 + slice.length)
      plain.writeUInt32BE(msgId, 0)
      plain.writeUInt16BE(idx, 4)
      plain.writeUInt16BE(totalChunks, 6)
      slice.copy(plain, 8)
      this._sendEncryptedRecord(FRAME_DATA, plain)
    }

    if (
      this._sendBytesSinceRekey >= REKEY_BYTES_THRESHOLD ||
      this._sendFramesSinceRekey >= REKEY_FRAMES_THRESHOLD
    ) {
      this._sendEncryptedRecord(FRAME_REKEY, Buffer.alloc(0))
      this._sendKey = ratchetKey(this._sendKey)
      this._sendSeq = 0
      this._sendBytesSinceRekey = 0
      this._sendFramesSinceRekey = 0
    }
  }

  /** Convenience helper to send a JSON object. */
  sendJson(obj) {
    this.sendMessage(Buffer.from(JSON.stringify(obj), 'utf8'))
  }

  close(code = 1000, reason = '') {
    if (this._state === 'closed') return
    const wasReady = this._state === 'ready'
    this._state = 'closed'
    this._inflight.clear()
    if (!wasReady) {
      this._readyReject(new Error(`Channel closed before handshake completed (${code} ${reason})`.trim()))
    }
    try {
      this._closeRaw(code, reason)
    } catch {
      // ignore close errors
    }
    this.emit('close', code, reason)
  }

  _fail(err) {
    if (this._state === 'closed') return
    const wasReady = this._state === 'ready'
    this._state = 'closed'
    this._inflight.clear()
    if (!wasReady) this._readyReject(err)
    this.emit('error', err)
    try {
      this._closeRaw(4401, err.message.slice(0, 100))
    } catch {
      // ignore
    }
    this.emit('close', 4401, err.message)
  }

  _handleHandshakeFrame(buf) {
    if (this.role === 'responder') {
      if (buf.length !== 65 || buf[0] !== HS_CLIENT_HELLO) {
        throw new Error('Malformed client handshake hello')
      }
      if (!this.localX25519PrivateKey || !this.localX25519PublicRaw) {
        throw new Error('Responder requires local X25519 keypair')
      }
      const eInitiatorRaw = buf.subarray(1, 33)
      const macReceived = buf.subarray(33, 65)
      const eInitiatorKey = x25519PublicFromRaw(eInitiatorRaw)
      const dhEs = crypto.diffieHellman({
        privateKey: this.localX25519PrivateKey,
        publicKey: eInitiatorKey,
      })

      const hsKey = hkdf(
        Buffer.concat([dhEs, this.secretBytes]),
        Buffer.from('kettu-rw-hs1/1', 'utf8'),
        Buffer.concat([eInitiatorRaw, this.localX25519PublicRaw, Buffer.from(this.hostId, 'utf8')]),
        32,
      )
      const expectedMacI = hmacSha256(
        hsKey,
        Buffer.concat([
          Buffer.from('client', 'utf8'),
          eInitiatorRaw,
          this.localX25519PublicRaw,
          Buffer.from(this.hostId, 'utf8'),
        ]),
      )
      if (!crypto.timingSafeEqual(macReceived, expectedMacI)) {
        throw new Error('Authentication failed: invalid pairing secret or host key')
      }

      const eResp = crypto.generateKeyPairSync('x25519')
      const eRespRaw = publicKeyToRaw(eResp.publicKey)
      const dhEe = crypto.diffieHellman({ privateKey: eResp.privateKey, publicKey: eInitiatorKey })

      const transcript = Buffer.concat([
        eInitiatorRaw,
        eRespRaw,
        this.localX25519PublicRaw,
        Buffer.from(this.hostId, 'utf8'),
      ])
      const keyMaterial = hkdf(
        Buffer.concat([dhEe, dhEs, this.secretBytes]),
        Buffer.from('kettu-rw-sess/1', 'utf8'),
        transcript,
        96,
      )
      const c2sKey = keyMaterial.subarray(0, 32)
      const s2cKey = keyMaterial.subarray(32, 64)
      const confirmKey = keyMaterial.subarray(64, 96)

      const macR = hmacSha256(confirmKey, Buffer.concat([Buffer.from('server', 'utf8'), transcript]))
      this._sendRaw(Buffer.concat([Buffer.from([HS_SERVER_HELLO]), eRespRaw, macR]))

      this._recvKey = c2sKey
      this._sendKey = s2cKey
      this._state = 'ready'
      this._readyResolve()
      this.emit('ready')
      return
    }

    // Initiator handling Server Hello.
    if (this._state !== 'handshaking' || buf.length !== 65 || buf[0] !== HS_SERVER_HELLO) {
      throw new Error('Malformed server handshake hello')
    }
    const eRespRaw = buf.subarray(1, 33)
    const macReceived = buf.subarray(33, 65)
    const eRespKey = x25519PublicFromRaw(eRespRaw)
    const eInitiatorRaw = publicKeyToRaw(this._ephemeral.publicKey)
    const dhEe = crypto.diffieHellman({ privateKey: this._ephemeral.privateKey, publicKey: eRespKey })

    const transcript = Buffer.concat([
      eInitiatorRaw,
      eRespRaw,
      this.peerX25519PublicRaw,
      Buffer.from(this.hostId, 'utf8'),
    ])
    const keyMaterial = hkdf(
      Buffer.concat([dhEe, this._dhEs, this.secretBytes]),
      Buffer.from('kettu-rw-sess/1', 'utf8'),
      transcript,
      96,
    )
    const c2sKey = keyMaterial.subarray(0, 32)
    const s2cKey = keyMaterial.subarray(32, 64)
    const confirmKey = keyMaterial.subarray(64, 96)

    const expectedMacR = hmacSha256(confirmKey, Buffer.concat([Buffer.from('server', 'utf8'), transcript]))
    if (!crypto.timingSafeEqual(macReceived, expectedMacR)) {
      throw new Error('Server authentication failed: possible MITM or wrong host key')
    }

    this._ephemeral = null
    this._dhEs = null
    this._sendKey = c2sKey
    this._recvKey = s2cKey
    this._state = 'ready'
    this._readyResolve()
    this.emit('ready')
  }

  _sendEncryptedRecord(type, plaintext) {
    const seq = this._sendSeq++
    const header = Buffer.allocUnsafe(9)
    header[0] = type
    header.writeBigUInt64BE(BigInt(seq), 1)
    const cipher = crypto.createCipheriv('aes-256-gcm', this._sendKey, makeNonce(seq))
    cipher.setAAD(header)
    const ct = Buffer.concat([cipher.update(plaintext), cipher.final()])
    const tag = cipher.getAuthTag()
    this._sendBytesSinceRekey += plaintext.length
    this._sendFramesSinceRekey += 1
    this._sendRaw(Buffer.concat([header, tag, ct]))
  }

  _handleEncryptedFrame(buf) {
    if (buf.length < 25) throw new Error('Encrypted frame too short')
    const type = buf[0]
    const seq = Number(buf.readBigUInt64BE(1))
    if (seq !== this._recvSeq) {
      throw new Error(`Out-of-order frame sequence: expected ${this._recvSeq}, got ${seq}`)
    }
    this._recvSeq += 1

    const header = buf.subarray(0, 9)
    const tag = buf.subarray(9, 25)
    const ct = buf.subarray(25)
    const decipher = crypto.createDecipheriv('aes-256-gcm', this._recvKey, makeNonce(seq))
    decipher.setAAD(header)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(ct), decipher.final()])

    if (type === FRAME_REKEY) {
      this._recvKey = ratchetKey(this._recvKey)
      this._recvSeq = 0
      return
    }
    if (type !== FRAME_DATA) {
      throw new Error(`Unknown encrypted frame type: ${type}`)
    }
    if (plain.length < 8) throw new Error('Data frame header truncated')

    const msgId = plain.readUInt32BE(0)
    const chunkIdx = plain.readUInt16BE(4)
    const totalChunks = plain.readUInt16BE(6)
    const chunkData = plain.subarray(8)

    if (totalChunks === 0 || chunkIdx >= totalChunks) {
      throw new Error('Invalid chunk metadata')
    }
    if (totalChunks === 1) {
      this._deliverAppMessage(chunkData)
      return
    }

    let entry = this._inflight.get(msgId)
    if (!entry) {
      if (this._inflight.size > 64) {
        throw new Error('Too many concurrent fragmented messages')
      }
      entry = { total: totalChunks, received: 0, bytes: 0, chunks: new Array(totalChunks) }
      this._inflight.set(msgId, entry)
    }
    if (entry.total !== totalChunks || entry.chunks[chunkIdx] !== undefined) {
      throw new Error('Corrupt or duplicate chunk')
    }
    entry.bytes += chunkData.length
    if (entry.bytes > MAX_REASSEMBLED_MESSAGE_BYTES) {
      throw new Error('Reassembled message exceeds limit')
    }
    entry.chunks[chunkIdx] = chunkData
    entry.received += 1

    if (entry.received === entry.total) {
      this._inflight.delete(msgId)
      this._deliverAppMessage(Buffer.concat(entry.chunks, entry.bytes))
    }
  }

  _deliverAppMessage(buf) {
    if (this.listenerCount('message') === 0) {
      if (this._earlyMessages.length < 128) this._earlyMessages.push(buf)
      return
    }
    this.emit('message', buf)
  }
}
