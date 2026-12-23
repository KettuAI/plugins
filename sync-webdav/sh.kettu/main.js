// @ts-check
/// <reference path="../../types/index.d.ts" />

/**
 * @typedef {import('../../types/index.d.ts').FetchInit} FetchInit
 * @typedef {import('../../types/index.d.ts').FetchResponse} FetchResponse
 * @typedef {import('../../types/index.d.ts').DetailViewData} DetailViewData
 * @typedef {import('../../types/index.d.ts').ViewBadge} ViewBadge
 * @typedef {import('../../types/index.d.ts').SyncBackendStatus} SyncBackendStatus
 * @typedef {import('../../types/index.d.ts').SyncBackendListRequest} SyncBackendListRequest
 * @typedef {import('../../types/index.d.ts').SyncBackendListItem} SyncBackendListItem
 * @typedef {import('../../types/index.d.ts').SyncBackendListResult} SyncBackendListResult
 * @typedef {import('../../types/index.d.ts').SyncBackendGetRequest} SyncBackendGetRequest
 * @typedef {import('../../types/index.d.ts').SyncBackendItem} SyncBackendItem
 * @typedef {import('../../types/index.d.ts').SyncBackendPutRequest} SyncBackendPutRequest
 * @typedef {import('../../types/index.d.ts').SyncBackendPutResult} SyncBackendPutResult
 * @typedef {import('../../types/index.d.ts').SyncBackendDeleteRequest} SyncBackendDeleteRequest
 * @typedef {import('../../types/index.d.ts').SyncBackendDeleteResult} SyncBackendDeleteResult
 * @typedef {import('../../types/index.d.ts').SyncBackendResetResult} SyncBackendResetResult
 */

// Zero-knowledge E2EE cloud sync storage backend plugin for WebDAV services
// (Jianguoyun, Nextcloud, OwnCloud, Alist / OpenList, Synology NAS, etc.).
// Uses a flat versioned file layout inside the configured WebDAV directory so it runs
// strictly on GET / PUT / DELETE / MKCOL (with fallback) within Kettu's QuickJS Wasm
// sandbox without requiring PROPFIND.

'use strict'

const MANIFEST_VERSION = 1
const ITEM_ENVELOPE_VERSION = 1
const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000
// Kettu's network.fetch enforces a 256 KiB request/response body cap.
const CHUNK_CHAR_SIZE = 180000
const MAX_CHUNKS = 24
const MAX_MANIFEST_BYTES = 248000
const MAX_MANIFEST_RETRIES = 3
const DEFAULT_FETCH_TIMEOUT_MS = 25000
const DELETE_CONCURRENCY = 4
const ETAG_TAG_RE = /^[0-9a-f]{16}$/
const UNSAFE_HEADER_RE = /[\r\n\u0000-\u001f\u007f]/

/** @param {string} value @returns {boolean} */
function hasUnsafeHeaderChars(value) {
  return UNSAFE_HEADER_RE.test(value)
}

/** @param {string | null | undefined} etag @returns {boolean} */
function isWeakHttpEtag(etag) {
  return typeof etag === 'string' && /^W\//i.test(etag.trim())
}

/** @type {Promise<unknown>} */
let writeQueue = Promise.resolve()

/** @type {boolean | null} */
let conditionalPutSupported = null

/** Whether the server refuses to create the manifest over another (null = unknown). @type {boolean | null} */
let conditionalCreateSupported = null

/** @type {string | null} */
let ensuredBaseUrl = null

/** @type {{ ok: boolean; at: number; summary: string; detail?: string } | null} */
let lastCheckResult = null

// ---------------------------------------------------------------------------
// Pure-JS UTF-8, Base64, and SHA-256 (QuickJS Wasm has no btoa/crypto/URL)
// ---------------------------------------------------------------------------

/**
 * Encodes a JavaScript string into UTF-8 bytes.
 * @param {string} str
 * @returns {Uint8Array}
 */
function utf8ToBytes(str) {
  /** @type {number[]} */
  const out = []
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
        i++
      }
    }
    if (code < 0x80) {
      out.push(code)
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      )
    }
  }
  return new Uint8Array(out)
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/**
 * Pure-JS standard Base64 encoder for UTF-8 Basic Auth credentials.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const has1 = i + 1 < bytes.length
    const has2 = i + 2 < bytes.length
    const b1 = has1 ? bytes[i + 1] : 0
    const b2 = has2 ? bytes[i + 2] : 0
    const triple = (b0 << 16) | (b1 << 8) | b2
    out += BASE64_CHARS[(triple >> 18) & 0x3f]
    out += BASE64_CHARS[(triple >> 12) & 0x3f]
    out += has1 ? BASE64_CHARS[(triple >> 6) & 0x3f] : '='
    out += has2 ? BASE64_CHARS[triple & 0x3f] : '='
  }
  return out
}

/** @param {Uint8Array} bytes @returns {string} */
function bytesToHex(bytes) {
  const hex = '0123456789abcdef'
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]
    out += hex[(b >> 4) & 0x0f] + hex[b & 0x0f]
  }
  return out
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

/**
 * Pure-JS FIPS 180-4 SHA-256 over a Uint8Array.
 * @param {Uint8Array} data
 * @returns {Uint8Array}
 */
function sha256Bytes(data) {
  const len = data.length
  const totalLen = ((len + 9 + 63) >> 6) << 6
  const buf = new Uint8Array(totalLen)
  buf.set(data, 0)
  buf[len] = 0x80

  const bitLenHi = Math.floor(len / 0x20000000)
  const bitLenLo = (len << 3) >>> 0
  const view = new DataView(buf.buffer)
  view.setUint32(totalLen - 8, bitLenHi, false)
  view.setUint32(totalLen - 4, bitLenLo, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15]
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3)
      const w2 = w[i - 2]
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  const out = new Uint8Array(32)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, h0, false)
  outView.setUint32(4, h1, false)
  outView.setUint32(8, h2, false)
  outView.setUint32(12, h3, false)
  outView.setUint32(16, h4, false)
  outView.setUint32(20, h5, false)
  outView.setUint32(24, h6, false)
  outView.setUint32(28, h7, false)
  return out
}

/** @param {string} text @returns {string} */
function sha256Hex(text) {
  return bytesToHex(sha256Bytes(utf8ToBytes(text)))
}

// ---------------------------------------------------------------------------
// Pure-JS URL parser, config, and WebDAV HTTP client
// ---------------------------------------------------------------------------

/**
 * Validates and normalizes a WebDAV directory URL (strips trailing slash, rejects query/hash/userinfo).
 * @param {string} raw
 * @returns {{ origin: string; baseUrl: string; basePath: string }}
 */
function parseWebDavUrl(raw) {
  const trimmed = String(raw || '').trim()
  if (trimmed.indexOf('\\') !== -1 || trimmed.indexOf('?') !== -1 || trimmed.indexOf('#') !== -1) {
    throw new Error('WebDAV URL must not contain backslashes, query strings, or fragments.')
  }
  const match = /^(https?):\/\/([^/?#\\]+)([^?#\\]*)$/i.exec(trimmed)
  if (!match) {
    throw new Error('Invalid WebDAV URL. Expected http:// or https:// followed by a host.')
  }
  const scheme = match[1].toLowerCase()
  const authority = match[2]
  if (authority.indexOf('@') !== -1) {
    throw new Error('WebDAV URL must not contain embedded username or password.')
  }

  let hostname = ''
  let port = ''
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']')
    if (closeIdx === -1) throw new Error('Invalid IPv6 host in WebDAV URL.')
    hostname = authority.slice(0, closeIdx + 1).toLowerCase()
    const rest = authority.slice(closeIdx + 1)
    if (rest.startsWith(':')) port = rest.slice(1)
    else if (rest !== '') throw new Error('Invalid host in WebDAV URL.')
  } else {
    const colonIdx = authority.lastIndexOf(':')
    if (colonIdx !== -1) {
      hostname = authority.slice(0, colonIdx).toLowerCase()
      port = authority.slice(colonIdx + 1)
    } else {
      hostname = authority.toLowerCase()
    }
  }

  if (!hostname || hasUnsafeHeaderChars(hostname) || /\s/.test(hostname)) {
    throw new Error('Missing or invalid host in WebDAV URL.')
  }
  if (port !== '' && (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)) {
    throw new Error('Invalid port in WebDAV URL.')
  }

  const isDefaultPort =
    (scheme === 'https' && port === '443') || (scheme === 'http' && port === '80')
  const normalizedPort = isDefaultPort ? '' : port
  const host = normalizedPort ? hostname + ':' + normalizedPort : hostname
  const origin = scheme + '://' + host
  const cleanPath = (match[3] || '').replace(/\/+$/, '')
  const pathSegments = cleanPath.split('/').filter(Boolean)
  for (let i = 0; i < pathSegments.length; i++) {
    if (pathSegments[i] === '.' || pathSegments[i] === '..') {
      throw new Error('WebDAV URL path must not contain "." or ".." segments.')
    }
  }
  const basePath = cleanPath === '/' ? '' : cleanPath
  const baseUrl = origin + basePath
  return { origin, baseUrl, basePath }
}

/**
 * Normalizes a relative sync folder path into clean path segments (rejecting `.` / `..`).
 * @param {string} raw
 * @returns {string[]}
 */
function normalizeFolderSegments(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
  if (!cleaned) return []
  const parts = cleaned.split('/').filter(Boolean)
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === '.' || parts[i] === '..') {
      throw new Error('Sync folder path must not contain "." or ".." segments.')
    }
  }
  return parts
}

/**
 * @typedef {{
 *   origin: string
 *   serverUrl: string
 *   baseUrl: string
 *   basePath: string
 *   folder: string
 *   folderSegmentCount: number
 *   username: string
 *   password: string
 *   authMode: 'basic' | 'bearer'
 *   authHeader: string
 * }} WebDavConfig
 */

/** @returns {Promise<WebDavConfig>} */
async function readConfig() {
  const urlRaw = String((await kettu.call('settings.get', 'url')) || '').trim()
  const folderRaw = String((await kettu.call('settings.get', 'folder')) || '')
  const username = String((await kettu.call('settings.get', 'username')) || '').trim()
  const password = String((await kettu.call('settings.secret', 'password')) || '')
  const authModeRaw = String((await kettu.call('settings.get', 'authMode')) || 'basic').trim()
  /** @type {'basic' | 'bearer'} */
  const authMode = authModeRaw === 'bearer' ? 'bearer' : 'basic'

  if (!urlRaw) throw new Error('WebDAV server URL is not configured.')
  if (!password) throw new Error('WebDAV password / token is not configured.')
  if (authMode === 'basic') {
    if (!username) {
      throw new Error('WebDAV username is not configured.')
    }
    if (username.indexOf(':') !== -1 || hasUnsafeHeaderChars(username)) {
      throw new Error('WebDAV username must not contain ":" or control characters.')
    }
  } else {
    const bearerToken = password.trim()
    if (!bearerToken || hasUnsafeHeaderChars(bearerToken) || /[^\x21-\x7e]/.test(bearerToken)) {
      throw new Error('WebDAV Bearer token must contain only printable ASCII characters without spaces.')
    }
  }

  const parsed = parseWebDavUrl(urlRaw)
  const folderSegments = normalizeFolderSegments(folderRaw)
  const encodedFolder = folderSegments.map((seg) => encodeURIComponent(seg)).join('/')
  const basePath = encodedFolder
    ? (parsed.basePath ? parsed.basePath + '/' : '/') + encodedFolder
    : parsed.basePath
  const baseUrl = parsed.origin + basePath
  const authHeader =
    authMode === 'bearer'
      ? 'Bearer ' + password.trim()
      : 'Basic ' + bytesToBase64(utf8ToBytes(username + ':' + password))

  return {
    origin: parsed.origin,
    serverUrl: parsed.baseUrl,
    baseUrl,
    basePath,
    folder: folderSegments.join('/'),
    folderSegmentCount: folderSegments.length,
    username,
    password,
    authMode,
    authHeader,
  }
}

/**
 * Executes an authenticated WebDAV HTTP request via Kettu's network.fetch.
 * @param {WebDavConfig} cfg
 * @param {'GET' | 'HEAD' | 'PUT' | 'DELETE' | 'MKCOL' | 'PROPFIND'} method
 * @param {string} fileName
 * @param {{ headers?: Record<string, string>; body?: string; timeoutMs?: number; rawUrl?: string }} [opts]
 * @returns {Promise<FetchResponse>}
 */
async function davRequest(cfg, method, fileName, opts) {
  const o = opts || {}
  const targetUrl =
    o.rawUrl ||
    (fileName ? cfg.baseUrl + '/' + encodeURIComponent(fileName) : cfg.baseUrl + '/')
  /** @type {Record<string, string>} */
  const headers = {
    authorization: cfg.authHeader,
    ...(o.headers || {}),
  }
  /** @type {FetchInit} */
  const init = {
    method,
    headers,
    timeoutMs: o.timeoutMs || DEFAULT_FETCH_TIMEOUT_MS,
  }
  if (o.body !== undefined && method !== 'GET' && method !== 'HEAD') {
    init.body = o.body
  }
  return kettu.call('network.fetch', targetUrl, init)
}

/**
 * Sends a single MKCOL request for a collection URL.
 * Returns 'ok' when created or already exists, 'missing_parent' on 409/404,
 * 'unsupported' if an older Kettu host rejects MKCOL, or throws on auth/other errors.
 * @param {WebDavConfig} cfg
 * @param {string} collectionUrl
 * @returns {Promise<'ok' | 'missing_parent' | 'unsupported'>}
 */
async function tryMkcol(cfg, collectionUrl) {
  /** @type {FetchResponse} */
  let res
  try {
    res = await davRequest(cfg, 'MKCOL', '', { rawUrl: collectionUrl })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/method must be one of/i.test(msg)) {
      return 'unsupported'
    }
    throw err
  }
  // 201 Created, 200/204 OK, 405 Method Not Allowed (collection already exists per RFC 4918),
  // 301/302/308 (some servers redirect existing collection URLs).
  if (
    res.status === 201 ||
    res.status === 200 ||
    res.status === 204 ||
    res.status === 405 ||
    res.status === 301 ||
    res.status === 308
  ) {
    return 'ok'
  }
  if (res.status === 409 || res.status === 404) {
    return 'missing_parent'
  }
  if (res.status === 401) {
    throw davHttpError('MKCOL', res)
  }
  // Treat 403 / 501 / other non-fatal MKCOL rejections gracefully so pre-created folders
  // still work when MKCOL is disabled, and let PUT report the concrete write error.
  return 'unsupported'
}

/**
 * Ensures the configured WebDAV target directory exists via MKCOL (creating missing
 * parent folders recursively within the configured sync folder). Cached per baseUrl until settings change.
 * @param {WebDavConfig} cfg
 * @param {boolean} [force]
 * @returns {Promise<void>}
 */
async function ensureDirectory(cfg, force) {
  if (!cfg.basePath) return
  if (!force && ensuredBaseUrl === cfg.baseUrl) return

  const segments = cfg.basePath.split('/').filter(Boolean)
  if (segments.length === 0) return

  const leafUrl = cfg.origin + '/' + segments.join('/') + '/'
  const first = await tryMkcol(cfg, leafUrl)
  if (first === 'ok') {
    ensuredBaseUrl = cfg.baseUrl
    return
  }
  if (first === 'unsupported') return

  // Leaf returned 409/404 (missing intermediate parent): walk up only within the configured
  // sync folder segments (never above the server root URL), then create missing folders top-down.
  const maxAscend = cfg.folderSegmentCount > 0 ? Math.min(cfg.folderSegmentCount - 1, 6) : 0
  if (maxAscend <= 0) return
  /** @type {string[]} */
  const toCreate = [leafUrl]
  let createdAncestor = false

  for (let depth = 1; depth <= maxAscend; depth++) {
    const ancestorSegments = segments.slice(0, segments.length - depth)
    if (ancestorSegments.length === 0) break
    const ancestorUrl = cfg.origin + '/' + ancestorSegments.join('/') + '/'
    const outcome = await tryMkcol(cfg, ancestorUrl)
    if (outcome === 'ok') {
      createdAncestor = true
      break
    }
    if (outcome === 'unsupported') return
    toCreate.push(ancestorUrl)
  }

  if (!createdAncestor) return

  for (let i = toCreate.length - 1; i >= 0; i--) {
    const res = await tryMkcol(cfg, toCreate[i])
    if (res !== 'ok') return
  }
  ensuredBaseUrl = cfg.baseUrl
}

/**
 * Formats a WebDAV HTTP error with clear troubleshooting hints.
 * @param {string} op
 * @param {FetchResponse} res
 * @returns {Error}
 */
function davHttpError(op, res) {
  let hint = ''
  if (res.status === 401) {
    hint = ' (check username and app-specific password / token)'
  } else if (res.status === 403) {
    hint = ' (access denied; check folder write permissions or app password)'
  } else if (res.status === 409 || (res.status === 404 && op.startsWith('PUT'))) {
    hint =
      ' (target directory cannot be written; on Jianguoyun the /dav/ root is read-only — use a subfolder such as /dav/kettu)'
  } else if (res.status === 301 || res.status === 302 || res.status === 307 || res.status === 308) {
    hint = ' (WebDAV server redirected; check the exact directory URL)'
  }
  const snippet = String(res.body || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)
  return new Error(
    'WebDAV ' + op + ' failed (HTTP ' + res.status + ')' + (snippet ? ': ' + snippet : '') + hint,
  )
}

// ---------------------------------------------------------------------------
// File naming helpers & compact manifest codec (with chunk index for GC)
// ---------------------------------------------------------------------------

/** @param {string} domain @param {string} itemId @returns {string} */
function compositeId(domain, itemId) {
  return domain + '\0' + itemId
}

/** @param {string} domain @param {string} itemId @returns {string} */
function itemHash(domain, itemId) {
  return sha256Hex(compositeId(domain, itemId))
}

/** @param {string} etag @returns {string} */
function etagToTag(etag) {
  return sha256Hex(etag).slice(0, 16)
}

/** @returns {string} */
function manifestFileName() {
  return 'manifest.json'
}

/** @param {string} domain @param {string} itemId @param {string} etagTag @returns {string} */
function itemFileName(domain, itemId, etagTag) {
  return 'item-' + itemHash(domain, itemId) + '-' + etagTag + '.json'
}

/**
 * @param {string} domain
 * @param {string} itemId
 * @param {string} etagTag
 * @param {number} idx
 * @returns {string}
 */
function chunkFileName(domain, itemId, etagTag, idx) {
  return 'chunk-' + itemHash(domain, itemId) + '-' + etagTag + '-' + idx + '.txt'
}

/**
 * Decoded byte length of a Base64 string.
 * @param {string} b64
 * @returns {number}
 */
function approxDecodedBytes(b64) {
  if (!b64) return 0
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding)
}

/**
 * @typedef {{ etagTag: string; chunkCount: number }} ChunkRef
 */

/**
 * @typedef {{
 *   generation: number
 *   nextRevision: number
 *   updatedAt: number
 *   items: Map<string, SyncBackendListItem>
 *   chunks: Map<string, ChunkRef>
 * }} VaultManifest
 */

/** @returns {VaultManifest} */
function emptyManifest() {
  return {
    generation: 1,
    nextRevision: 1,
    updatedAt: Date.now(),
    items: new Map(),
    chunks: new Map(),
  }
}

/**
 * Serializes the vault manifest into compact JSON (including chunk refs for PROPFIND-free GC).
 * @param {VaultManifest} manifest
 * @returns {string}
 */
function encodeManifest(manifest) {
  /** @type {Record<string, unknown[]>} */
  const packedItems = {}
  for (const [key, item] of manifest.items.entries()) {
    packedItems[key] = [
      item.domain,
      item.itemId,
      item.revision,
      item.etag,
      item.schemaVersion,
      item.sizeBytes,
      item.deleted ? 1 : 0,
      item.tombstoneExpiresAt,
      item.deviceId,
      item.updatedAt,
    ]
  }
  /** @type {Record<string, [string, number]>} */
  const packedChunks = {}
  for (const [key, ref] of manifest.chunks.entries()) {
    packedChunks[key] = [ref.etagTag, ref.chunkCount]
  }
  return JSON.stringify({
    v: MANIFEST_VERSION,
    g: manifest.generation,
    r: manifest.nextRevision,
    u: manifest.updatedAt,
    i: packedItems,
    c: packedChunks,
  })
}

/**
 * Parses compact manifest JSON back into a VaultManifest.
 * @param {string} body
 * @returns {VaultManifest}
 */
function decodeManifest(body) {
  const parsed = JSON.parse(body)
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    parsed.v !== MANIFEST_VERSION ||
    !Number.isSafeInteger(parsed.g) ||
    parsed.g < 1 ||
    !Number.isSafeInteger(parsed.r) ||
    parsed.r < 1 ||
    !parsed.i ||
    typeof parsed.i !== 'object' ||
    Array.isArray(parsed.i)
  ) {
    throw new Error('Corrupt WebDAV sync manifest: unexpected structure or version.')
  }
  const generation = parsed.g
  const nextRevision = parsed.r
  const updatedAt = typeof parsed.u === 'number' && Number.isFinite(parsed.u) ? parsed.u : Date.now()
  /** @type {Map<string, SyncBackendListItem>} */
  const items = new Map()
  const keys = Object.keys(parsed.i)
  for (let idx = 0; idx < keys.length; idx++) {
    const row = parsed.i[keys[idx]]
    if (!Array.isArray(row) || row.length < 10) continue
    const domain = String(row[0])
    const itemId = String(row[1])
    const rev = Number(row[2])
    const schemaVer = Number(row[4])
    const size = Number(row[5])
    const updated = Number(row[9])
    /** @type {SyncBackendListItem} */
    const entry = {
      domain,
      itemId,
      revision: Number.isSafeInteger(rev) && rev >= 0 ? rev : 0,
      etag: String(row[3] || ''),
      schemaVersion: Number.isSafeInteger(schemaVer) && schemaVer >= 1 ? schemaVer : 1,
      sizeBytes: Number.isFinite(size) && size >= 0 ? size : 0,
      deleted: Boolean(row[6]),
      tombstoneExpiresAt: typeof row[7] === 'number' && Number.isFinite(row[7]) ? row[7] : null,
      deviceId: typeof row[8] === 'string' ? row[8] : null,
      updatedAt: Number.isFinite(updated) && updated >= 0 ? updated : 0,
    }
    items.set(compositeId(domain, itemId), entry)
  }
  /** @type {Map<string, ChunkRef>} */
  const chunks = new Map()
  if (parsed.c && typeof parsed.c === 'object' && !Array.isArray(parsed.c)) {
    const cKeys = Object.keys(parsed.c)
    for (let idx = 0; idx < cKeys.length; idx++) {
      const k = cKeys[idx]
      const row = parsed.c[k]
      const count = Array.isArray(row) ? Number(row[1]) : 0
      if (
        Array.isArray(row) &&
        typeof row[0] === 'string' &&
        ETAG_TAG_RE.test(row[0]) &&
        Number.isSafeInteger(count) &&
        count >= 1 &&
        count <= MAX_CHUNKS
      ) {
        chunks.set(k, { etagTag: row[0], chunkCount: count })
      }
    }
  }
  return { generation, nextRevision, updatedAt, items, chunks }
}

/**
 * Removes expired tombstones from the manifest to keep it compact.
 * @param {VaultManifest} manifest
 * @param {number} now
 */
function pruneExpiredTombstones(manifest, now) {
  for (const [key, item] of manifest.items.entries()) {
    if (item.deleted && item.tombstoneExpiresAt !== null && item.tombstoneExpiresAt <= now) {
      manifest.items.delete(key)
      manifest.chunks.delete(key)
    }
  }
}

/**
 * Fetches the current manifest file from WebDAV (returns empty manifest on 404).
 * @param {WebDavConfig} cfg
 * @returns {Promise<{ manifest: VaultManifest; exists: boolean; httpEtag: string | null }>}
 */
async function loadManifest(cfg) {
  const res = await davRequest(cfg, 'GET', manifestFileName())
  if (res.status === 200) {
    const httpEtag = res.headers['etag'] || null
    return { manifest: decodeManifest(res.body), exists: true, httpEtag }
  }
  if (res.status === 404) {
    return { manifest: emptyManifest(), exists: false, httpEtag: null }
  }
  throw davHttpError('GET manifest', res)
}

/**
 * Saves manifest to WebDAV with If-Match optimistic concurrency when supported.
 * Returns false on 412 Precondition Failed so caller reloads & retries.
 * @param {WebDavConfig} cfg
 * @param {VaultManifest} manifest
 * @param {string | null} expectedHttpEtag
 * @param {boolean} [creates] Whether there must be no manifest yet.
 * @returns {Promise<boolean>}
 */
async function saveManifest(cfg, manifest, expectedHttpEtag, creates) {
  pruneExpiredTombstones(manifest, Date.now())
  const encoded = encodeManifest(manifest)
  if (utf8ToBytes(encoded).length > MAX_MANIFEST_BYTES) {
    throw new Error(
      'WebDAV sync manifest exceeds the 256 KiB network fetch limit. Consider resetting unused domains.',
    )
  }

  await ensureDirectory(cfg)

  /** @type {Record<string, string>} */
  const headers = { 'content-type': 'application/json; charset=utf-8' }
  const canSendIfMatch =
    typeof expectedHttpEtag === 'string' &&
    expectedHttpEtag.trim() !== '' &&
    !isWeakHttpEtag(expectedHttpEtag) &&
    !hasUnsafeHeaderChars(expectedHttpEtag)
  const useIfMatch = canSendIfMatch && conditionalPutSupported !== false
  if (useIfMatch && expectedHttpEtag) {
    headers['if-match'] = expectedHttpEtag
  }
  const useIfNoneMatch = creates === true && conditionalCreateSupported !== false
  if (useIfNoneMatch) headers['if-none-match'] = '*'

  const res = await davRequest(cfg, 'PUT', manifestFileName(), { headers, body: encoded })
  if (res.status >= 200 && res.status < 300) {
    if (useIfMatch) conditionalPutSupported = true
    return true
  }
  if (res.status === 412) {
    return false
  }
  // Fallback for lightweight WebDAV servers that reject conditional headers on PUT.
  if ((useIfMatch || useIfNoneMatch) && (res.status === 501 || res.status === 400 || res.status === 405)) {
    if (useIfMatch) conditionalPutSupported = false
    else conditionalCreateSupported = false
    const retry = await davRequest(cfg, 'PUT', manifestFileName(), {
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: encoded,
    })
    if (retry.status >= 200 && retry.status < 300) return true
    throw davHttpError('PUT manifest', retry)
  }
  throw davHttpError('PUT manifest', res)
}

/**
 * Saves the manifest with a changed item. Where the server did not compare anything, or may have
 * ignored that it should, the manifest is read again: when another computer's write replaced this
 * one, it counts as a conflict, so that the caller starts over from what is there now.
 * @param {WebDavConfig} cfg
 * @param {VaultManifest} manifest
 * @param {boolean} exists
 * @param {string | null} httpEtag
 * @param {string} key
 * @returns {Promise<boolean>}
 */
async function commitManifest(cfg, manifest, exists, httpEtag, key) {
  const comparable = exists && httpEtag !== null && httpEtag.trim() !== '' && !isWeakHttpEtag(httpEtag)
  if (!(await saveManifest(cfg, manifest, httpEtag, !exists))) return false
  if (comparable && conditionalPutSupported === true) return true
  const written = manifest.items.get(key)
  let current
  try {
    current = (await loadManifest(cfg)).manifest
  } catch {
    // It was saved, so its objects must stay even though nobody can look at it now.
    return true
  }
  const stored = current.items.get(key)
  return stored !== undefined && written !== undefined && stored.etag === written.etag
}

// ---------------------------------------------------------------------------
// Encrypted item storage (inline <= 180 KB, flat chunked > 180 KB..2 MiB)
// ---------------------------------------------------------------------------

/**
 * Deletes an array of flat WebDAV filenames with bounded concurrency (ignores 404).
 * @param {WebDavConfig} cfg
 * @param {string[]} fileNames
 */
async function deleteFiles(cfg, fileNames) {
  for (let i = 0; i < fileNames.length; i += DELETE_CONCURRENCY) {
    const batch = fileNames.slice(i, i + DELETE_CONCURRENCY)
    await Promise.all(
      batch.map(async (name) => {
        const res = await davRequest(cfg, 'DELETE', name)
        if (res.status !== 200 && res.status !== 204 && res.status !== 404) {
          throw davHttpError('DELETE ' + name, res)
        }
      }),
    )
  }
}

/**
 * Deletes all chunk files belonging to a recorded ChunkRef.
 * @param {WebDavConfig} cfg
 * @param {string} domain
 * @param {string} itemId
 * @param {ChunkRef} ref
 */
async function deleteChunkRef(cfg, domain, itemId, ref) {
  /** @type {string[]} */
  const names = []
  for (let idx = 0; idx < ref.chunkCount; idx++) {
    names.push(chunkFileName(domain, itemId, ref.etagTag, idx))
  }
  if (names.length > 0) {
    await deleteFiles(cfg, names)
  }
}

/**
 * Stores an immutable per-version encrypted item envelope (and flat chunks if needed) on WebDAV.
 * @param {WebDavConfig} cfg
 * @param {{
 *   domain: string
 *   itemId: string
 *   revision: number
 *   etag: string
 *   schemaVersion: number
 *   sizeBytes: number
 *   deviceId: string | null
 *   updatedAt: number
 *   ciphertextBase64: string
 * }} item
 * @returns {Promise<{ fileName: string; chunkRef: ChunkRef | null; etagTag: string }>}
 */
async function putEncryptedObject(cfg, item) {
  await ensureDirectory(cfg)
  const b64 = item.ciphertextBase64
  const etagTag = etagToTag(item.etag)
  const fileName = itemFileName(item.domain, item.itemId, etagTag)
  /** @type {Record<string, unknown>} */
  let envelope
  /** @type {ChunkRef | null} */
  let chunkRef = null
  /** @type {string[]} */
  const writtenChunks = []

  if (b64.length <= CHUNK_CHAR_SIZE) {
    envelope = {
      v: ITEM_ENVELOPE_VERSION,
      domain: item.domain,
      itemId: item.itemId,
      revision: item.revision,
      etag: item.etag,
      schemaVersion: item.schemaVersion,
      sizeBytes: item.sizeBytes,
      deviceId: item.deviceId,
      updatedAt: item.updatedAt,
      ciphertextBase64: b64,
    }
  } else {
    const chunkCount = Math.ceil(b64.length / CHUNK_CHAR_SIZE)
    if (chunkCount > MAX_CHUNKS) {
      throw new Error('Encrypted sync item exceeds the maximum allowed chunk count (' + MAX_CHUNKS + ').')
    }
    try {
      for (let idx = 0; idx < chunkCount; idx++) {
        const part = b64.slice(idx * CHUNK_CHAR_SIZE, (idx + 1) * CHUNK_CHAR_SIZE)
        const partName = chunkFileName(item.domain, item.itemId, etagTag, idx)
        const chunkRes = await davRequest(cfg, 'PUT', partName, {
          headers: { 'content-type': 'text/plain; charset=utf-8' },
          body: part,
        })
        if (chunkRes.status < 200 || chunkRes.status >= 300) {
          throw davHttpError('PUT chunk ' + idx, chunkRes)
        }
        writtenChunks.push(partName)
      }
    } catch (err) {
      if (writtenChunks.length > 0) {
        try {
          await deleteFiles(cfg, writtenChunks)
        } catch {
          // Best-effort cleanup of partially uploaded chunks.
        }
      }
      throw err
    }
    chunkRef = { etagTag, chunkCount }
    envelope = {
      v: ITEM_ENVELOPE_VERSION,
      domain: item.domain,
      itemId: item.itemId,
      revision: item.revision,
      etag: item.etag,
      schemaVersion: item.schemaVersion,
      sizeBytes: item.sizeBytes,
      deviceId: item.deviceId,
      updatedAt: item.updatedAt,
      chunked: true,
      etagTag,
      chunkCount,
    }
  }

  const res = await davRequest(cfg, 'PUT', fileName, {
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(envelope),
  })
  if (res.status < 200 || res.status >= 300) {
    if (writtenChunks.length > 0) {
      try {
        await deleteFiles(cfg, writtenChunks)
      } catch {
        // Best-effort cleanup of candidate chunks if envelope PUT fails.
      }
    }
    throw davHttpError('PUT item', res)
  }
  return { fileName, chunkRef, etagTag }
}

/**
 * Fetches an encrypted item's ciphertextBase64 from WebDAV (reassembling chunks if chunked).
 * @param {WebDavConfig} cfg
 * @param {string} domain
 * @param {string} itemId
 * @param {string} expectedEtag
 * @returns {Promise<{ ciphertextBase64: string; envelope: Record<string, unknown> } | null>}
 */
async function getEncryptedObject(cfg, domain, itemId, expectedEtag) {
  const expectedTag = etagToTag(expectedEtag)
  const res = await davRequest(cfg, 'GET', itemFileName(domain, itemId, expectedTag))
  if (res.status === 404) return null
  if (res.status !== 200) throw davHttpError('GET item', res)

  const envelope = JSON.parse(res.body)
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new Error('Corrupt WebDAV item envelope for ' + domain + '/' + itemId)
  }
  if (envelope.etag !== expectedEtag) {
    throw new Error('WebDAV item envelope ETag mismatch for ' + domain + '/' + itemId)
  }

  if (envelope.chunked === true) {
    const chunkCount = Number(envelope.chunkCount)
    const etagTag = typeof envelope.etagTag === 'string' ? envelope.etagTag : ''
    if (
      !Number.isSafeInteger(chunkCount) ||
      chunkCount < 1 ||
      chunkCount > MAX_CHUNKS ||
      !ETAG_TAG_RE.test(etagTag) ||
      etagTag !== expectedTag
    ) {
      throw new Error('Invalid chunk metadata for ' + domain + '/' + itemId)
    }
    /** @type {string[]} */
    const parts = []
    for (let idx = 0; idx < chunkCount; idx++) {
      const partName = chunkFileName(domain, itemId, etagTag, idx)
      const partRes = await davRequest(cfg, 'GET', partName)
      if (partRes.status !== 200) {
        throw davHttpError('GET chunk ' + idx, partRes)
      }
      parts.push(partRes.body)
    }
    return { ciphertextBase64: parts.join(''), envelope }
  }

  return {
    ciphertextBase64: typeof envelope.ciphertextBase64 === 'string' ? envelope.ciphertextBase64 : '',
    envelope,
  }
}

/**
 * Serializes local mutations so concurrent putItem/deleteItem calls don't race on manifest.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function enqueueWrite(fn) {
  const next = writeQueue.then(fn, fn)
  writeQueue = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

// ---------------------------------------------------------------------------
// Sync Backend Event Handlers (6 zero-knowledge sync.* hooks)
// ---------------------------------------------------------------------------

/** @returns {Promise<SyncBackendStatus>} */
async function handleGetStatus() {
  const cfg = await readConfig()
  const { manifest } = await loadManifest(cfg)
  let itemCount = 0
  let usedBytes = 0
  for (const item of manifest.items.values()) {
    if (!item.deleted) {
      itemCount++
      usedBytes += item.sizeBytes
    }
  }
  return {
    generation: manifest.generation,
    nextRevision: manifest.nextRevision,
    itemCount,
    usedBytes,
    quotaBytes: null,
  }
}

/**
 * @param {SyncBackendListRequest} req
 * @returns {Promise<SyncBackendListResult>}
 */
async function handleListItems(req) {
  const cfg = await readConfig()
  const { manifest } = await loadManifest(cfg)
  const since = Number.isSafeInteger(req.sinceRevision) && req.sinceRevision > 0 ? req.sinceRevision : 0
  const limit =
    Number.isSafeInteger(req.limit) && req.limit && req.limit > 0
      ? Math.min(req.limit, 5000)
      : 200

  /** @type {SyncBackendListItem[]} */
  const matching = []
  for (const item of manifest.items.values()) {
    if (item.revision > since) {
      matching.push(item)
    }
  }
  matching.sort((a, b) => a.revision - b.revision)

  const slice = matching.slice(0, limit)
  const hasMore = matching.length > slice.length
  const latestRevision =
    slice.length > 0
      ? slice[slice.length - 1].revision
      : Math.max(since, manifest.nextRevision - 1)

  return {
    generation: manifest.generation,
    latestRevision,
    hasMore,
    items: slice,
  }
}

/**
 * @param {SyncBackendGetRequest} req
 * @returns {Promise<SyncBackendItem | null>}
 */
async function handleGetItem(req) {
  const cfg = await readConfig()
  const { manifest } = await loadManifest(cfg)
  const meta = manifest.items.get(compositeId(req.domain, req.itemId))
  if (!meta) return null
  if (meta.deleted) {
    return {
      domain: meta.domain,
      itemId: meta.itemId,
      revision: meta.revision,
      etag: meta.etag,
      schemaVersion: meta.schemaVersion,
      sizeBytes: 0,
      deleted: true,
      tombstoneExpiresAt: meta.tombstoneExpiresAt,
      deviceId: meta.deviceId,
      updatedAt: meta.updatedAt,
      ciphertextBase64: '',
    }
  }

  const stored = await getEncryptedObject(cfg, req.domain, req.itemId, meta.etag)
  if (!stored) return null

  return {
    domain: meta.domain,
    itemId: meta.itemId,
    revision: meta.revision,
    etag: meta.etag,
    schemaVersion: meta.schemaVersion,
    sizeBytes: meta.sizeBytes,
    deleted: false,
    tombstoneExpiresAt: null,
    deviceId: meta.deviceId,
    updatedAt: meta.updatedAt,
    ciphertextBase64: stored.ciphertextBase64,
  }
}

/**
 * @param {SyncBackendPutRequest} req
 * @returns {Promise<SyncBackendPutResult>}
 */
async function handlePutItem(req) {
  return enqueueWrite(async () => {
    const cfg = await readConfig()
    const key = compositeId(req.domain, req.itemId)
    const sizeBytes = approxDecodedBytes(req.ciphertextBase64)
    const nonce = await kettu.call('random.bytes', 8)

    for (let attempt = 0; attempt < MAX_MANIFEST_RETRIES; attempt++) {
      const { manifest, exists, httpEtag } = await loadManifest(cfg)
      if (Number.isSafeInteger(req.generation) && req.generation !== manifest.generation) {
        throw new Error(
          'WebDAV sync vault generation mismatch (remote generation ' +
            manifest.generation +
            ', request generation ' +
            req.generation +
            '); refresh vault status before syncing.',
        )
      }
      const existing = manifest.items.get(key)
      const previousChunkRef = manifest.chunks.get(key) || null

      const createsOnly = req.ifNoneMatch === '*' || req.expectedEtag === null
      if (createsOnly && existing && !existing.deleted) {
        return {
          ok: false,
          conflict: true,
          currentEtag: existing.etag,
          currentRevision: existing.revision,
        }
      }
      if (
        typeof req.expectedEtag === 'string' &&
        existing &&
        !existing.deleted &&
        existing.etag !== req.expectedEtag
      ) {
        return {
          ok: false,
          conflict: true,
          currentEtag: existing.etag,
          currentRevision: existing.revision,
        }
      }

      const revision = manifest.nextRevision
      const etag = '"dav-' + manifest.generation + '-' + revision + '-' + nonce + '"'
      const updatedAt = Date.now()
      const deviceId = typeof req.deviceId === 'string' && req.deviceId ? req.deviceId : null

      const uploaded = await putEncryptedObject(cfg, {
        domain: req.domain,
        itemId: req.itemId,
        revision,
        etag,
        schemaVersion: req.schemaVersion,
        sizeBytes,
        deviceId,
        updatedAt,
        ciphertextBase64: req.ciphertextBase64,
      })

      manifest.nextRevision = revision + 1
      manifest.updatedAt = updatedAt
      manifest.items.set(key, {
        domain: req.domain,
        itemId: req.itemId,
        revision,
        etag,
        schemaVersion: req.schemaVersion,
        sizeBytes,
        deleted: false,
        tombstoneExpiresAt: null,
        deviceId,
        updatedAt,
      })
      if (uploaded.chunkRef) manifest.chunks.set(key, uploaded.chunkRef)
      else manifest.chunks.delete(key)

      let saved = false
      try {
        saved = await commitManifest(cfg, manifest, exists, httpEtag, key)
      } catch (err) {
        try {
          await deleteFiles(cfg, [uploaded.fileName])
          if (uploaded.chunkRef) {
            await deleteChunkRef(cfg, req.domain, req.itemId, uploaded.chunkRef)
          }
        } catch {
          // Best-effort cleanup of uncommitted candidate files.
        }
        throw err
      }
      if (saved) {
        if (existing && !existing.deleted && existing.etag) {
          const oldTag = etagToTag(existing.etag)
          if (oldTag !== uploaded.etagTag) {
            try {
              await deleteFiles(cfg, [itemFileName(req.domain, req.itemId, oldTag)])
            } catch (err) {
              console.warn('Failed to clean up superseded WebDAV item file:', err)
            }
          }
        }
        if (previousChunkRef && previousChunkRef.etagTag !== uploaded.etagTag) {
          try {
            await deleteChunkRef(cfg, req.domain, req.itemId, previousChunkRef)
          } catch (err) {
            console.warn('Failed to clean up superseded WebDAV chunks:', err)
          }
        }
        return { ok: true, revision, etag, sizeBytes, updatedAt }
      }
      // 412 Precondition Failed: remove uncommitted candidate version before retrying.
      try {
        await deleteFiles(cfg, [uploaded.fileName])
        if (uploaded.chunkRef) {
          await deleteChunkRef(cfg, req.domain, req.itemId, uploaded.chunkRef)
        }
      } catch {
        // Best-effort cleanup on conflict retry.
      }
    }

    throw new Error('Concurrent write conflict on WebDAV manifest after retries; please sync again.')
  })
}

/**
 * @param {SyncBackendDeleteRequest} req
 * @returns {Promise<SyncBackendDeleteResult>}
 */
async function handleDeleteItem(req) {
  return enqueueWrite(async () => {
    const cfg = await readConfig()
    const key = compositeId(req.domain, req.itemId)
    const nonce = await kettu.call('random.bytes', 8)

    for (let attempt = 0; attempt < MAX_MANIFEST_RETRIES; attempt++) {
      const { manifest, exists, httpEtag } = await loadManifest(cfg)
      if (Number.isSafeInteger(req.generation) && req.generation !== manifest.generation) {
        return {
          ok: false,
          conflict: true,
          currentEtag: '',
          currentRevision: 0,
          reason: 'vault_generation_mismatch',
          currentGeneration: manifest.generation,
        }
      }
      const existing = manifest.items.get(key)
      const previousChunkRef = manifest.chunks.get(key) || null

      if (
        typeof req.expectedEtag === 'string' &&
        existing &&
        !existing.deleted &&
        existing.etag !== req.expectedEtag
      ) {
        return {
          ok: false,
          conflict: true,
          currentEtag: existing.etag,
          currentRevision: existing.revision,
          reason: 'etag_mismatch',
        }
      }

      const revision = manifest.nextRevision
      const etag = '"del-' + manifest.generation + '-' + revision + '-' + nonce + '"'
      const updatedAt = Date.now()
      const tombstoneExpiresAt = updatedAt + TOMBSTONE_TTL_MS
      const deviceId = typeof req.deviceId === 'string' && req.deviceId ? req.deviceId : null

      manifest.nextRevision = revision + 1
      manifest.updatedAt = updatedAt
      manifest.items.set(key, {
        domain: req.domain,
        itemId: req.itemId,
        revision,
        etag,
        schemaVersion: existing ? existing.schemaVersion : 1,
        sizeBytes: 0,
        deleted: true,
        tombstoneExpiresAt,
        deviceId,
        updatedAt,
      })
      manifest.chunks.delete(key)

      const saved = await commitManifest(cfg, manifest, exists, httpEtag, key)
      if (saved) {
        if (existing && !existing.deleted && existing.etag) {
          const oldTag = etagToTag(existing.etag)
          try {
            await deleteFiles(cfg, [itemFileName(req.domain, req.itemId, oldTag)])
            if (previousChunkRef && previousChunkRef.etagTag === oldTag) {
              await deleteChunkRef(cfg, req.domain, req.itemId, previousChunkRef)
            }
          } catch (err) {
            console.warn('Failed to clean up deleted WebDAV item payload:', err)
          }
        }
        return { ok: true, revision, etag, tombstoneExpiresAt }
      }
    }

    throw new Error('Concurrent delete conflict on WebDAV manifest after retries; please sync again.')
  })
}

/** @returns {Promise<SyncBackendResetResult>} */
async function handleResetVault() {
  return enqueueWrite(async () => {
    const cfg = await readConfig()
    const { manifest } = await loadManifest(cfg)

    // Snapshot pre-reset versioned item and chunk filenames from the manifest (no PROPFIND needed).
    /** @type {string[]} */
    const toDelete = []
    for (const [key, item] of manifest.items.entries()) {
      if (!item.deleted && item.etag) {
        toDelete.push(itemFileName(item.domain, item.itemId, etagToTag(item.etag)))
      }
      const chunkRef = manifest.chunks.get(key)
      if (chunkRef) {
        for (let idx = 0; idx < chunkRef.chunkCount; idx++) {
          toDelete.push(chunkFileName(item.domain, item.itemId, chunkRef.etagTag, idx))
        }
      }
    }

    const generation = Math.max(1, manifest.generation) + 1
    const nextRevision = 1
    const updatedAt = Date.now()

    /** @type {VaultManifest} */
    const fresh = {
      generation,
      nextRevision,
      updatedAt,
      items: new Map(),
      chunks: new Map(),
    }

    // Save the bumped manifest first so a cleanup timeout never leaves the old generation half-deleted.
    const saved = await saveManifest(cfg, fresh, null)
    if (!saved) {
      throw new Error('Failed to save reset WebDAV manifest.')
    }

    if (toDelete.length > 0) {
      try {
        await deleteFiles(cfg, toDelete)
      } catch (err) {
        console.warn('Failed to clean up pre-reset WebDAV files:', err)
      }
    }

    return { generation, nextRevision, updatedAt }
  })
}

// ---------------------------------------------------------------------------
// Plugin page status view & read/write connectivity probe
// ---------------------------------------------------------------------------

/**
 * @param {string} [hintLocale]
 * @returns {Promise<boolean>}
 */
async function isChineseLocale(hintLocale) {
  if (hintLocale) return String(hintLocale).toLowerCase().startsWith('zh')
  try {
    const locale = await kettu.call('app.locale')
    return String(locale || '').toLowerCase().startsWith('zh')
  } catch {
    return false
  }
}

/** @param {number} bytes @returns {string} */
function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB'
}

/**
 * Verifies WebDAV directory reachability, credentials, and write/delete permissions
 * via a tiny temporary probe file plus manifest status read.
 * @param {string} [hintLocale]
 * @returns {Promise<{ ok: boolean; message: string }>}
 */
async function runConnectionTest(hintLocale) {
  const zh = await isChineseLocale(hintLocale)
  const started = Date.now()
  try {
    const cfg = await readConfig()
    await ensureDirectory(cfg, true)
    const probeToken = await kettu.call('random.bytes', 6)
    const probeFile = 'probe-' + probeToken + '.tmp'

    const putRes = await davRequest(cfg, 'PUT', probeFile, {
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: 'kettu-sync-webdav-probe',
    })
    if (putRes.status < 200 || putRes.status >= 300) {
      throw davHttpError('PUT probe', putRes)
    }

    // Best-effort remove temporary probe file immediately.
    try {
      await deleteFiles(cfg, [probeFile])
    } catch {
      // Ignore cleanup failure after successful write check.
    }

    const status = await handleGetStatus()
    const elapsed = Date.now() - started

    const summary = zh
      ? '连接成功（' + elapsed + ' ms）· 第 ' + status.generation + ' 代 · ' + status.itemCount + ' 项（' + formatBytes(status.usedBytes) + '）'
      : 'Connected (' + elapsed + ' ms) - gen ' + status.generation + ', ' + status.itemCount + ' items (' + formatBytes(status.usedBytes) + ')'

    lastCheckResult = { ok: true, at: Date.now(), summary }
    try {
      await kettu.call('status.set', summary.slice(0, 120))
    } catch {
      // Ignore status line errors.
    }
    return { ok: true, message: summary }
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err)
    const summary = (zh ? '连接失败：' : 'Connection failed: ') + raw
    lastCheckResult = { ok: false, at: Date.now(), summary, detail: raw }
    try {
      await kettu.call('status.set', summary.slice(0, 120))
    } catch {
      // Ignore status line errors.
    }
    return { ok: false, message: summary }
  }
}

/**
 * @param {string} [hintLocale]
 * @returns {Promise<DetailViewData>}
 */
async function renderStatusView(hintLocale) {
  const zh = await isChineseLocale(hintLocale)
  const urlRaw = String((await kettu.call('settings.get', 'url')) || '').trim()
  const folderRaw = String((await kettu.call('settings.get', 'folder')) || '').trim()
  const username = String((await kettu.call('settings.get', 'username')) || '').trim()
  const hasPassword = Boolean(await kettu.call('settings.secret', 'password'))
  const authModeRaw = String((await kettu.call('settings.get', 'authMode')) || 'basic').trim()
  const authLabel =
    authModeRaw === 'bearer'
      ? 'Bearer Token'
      : zh
        ? 'Basic 认证'
        : 'HTTP Basic'

  let folderDisplay = zh ? '（直接写入服务地址）' : '(use server URL directly)'
  let targetDisplay = urlRaw || (zh ? '未配置' : 'Not set')
  if (urlRaw) {
    try {
      const parsed = parseWebDavUrl(urlRaw)
      const segments = normalizeFolderSegments(folderRaw)
      if (segments.length > 0) {
        folderDisplay = segments.join('/')
        targetDisplay =
          parsed.baseUrl + '/' + segments.map((seg) => encodeURIComponent(seg)).join('/')
      } else {
        targetDisplay = parsed.baseUrl
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      targetDisplay = urlRaw + ' (' + reason + ')'
    }
  } else if (folderRaw) {
    folderDisplay = folderRaw
  }

  /** @type {Array<{ label: string; value: string; mono?: boolean }>} */
  const fields = [
    { label: zh ? '目标路径' : 'Target URL', value: targetDisplay, mono: Boolean(urlRaw) },
    { label: zh ? '同步目录' : 'Sync folder', value: folderDisplay, mono: Boolean(folderRaw) },
    { label: zh ? '用户名' : 'Username', value: username || (zh ? '未配置' : 'Not set'), mono: Boolean(username) },
    { label: zh ? '认证方式' : 'Auth mode', value: authLabel },
    {
      label: zh ? '访问凭据' : 'Credentials',
      value: hasPassword
        ? zh
          ? '已配置'
          : 'Configured'
        : zh
          ? '缺少密码 / 令牌'
          : 'Missing password or token',
    },
  ]

  /** @type {ViewBadge[]} */
  const badges = []
  if (lastCheckResult) {
    badges.push({
      text: lastCheckResult.ok
        ? zh
          ? '已连通'
          : 'Connected'
        : zh
          ? '连接异常'
          : 'Error',
      tone: lastCheckResult.ok ? 'success' : 'danger',
    })
    fields.push({
      label: zh ? '最近检测' : 'Last check',
      value: lastCheckResult.summary.slice(0, 500),
    })
  } else if (urlRaw && hasPassword && (authModeRaw === 'bearer' || username)) {
    badges.push({ text: zh ? '待测试' : 'Ready to test', tone: 'info' })
  } else {
    badges.push({ text: zh ? '待配置' : 'Needs setup', tone: 'warning' })
  }

  const body = zh
    ? [
        '### 常见服务商配置参考',
        '',
        '| 服务商 | 服务地址示例 | 说明 |',
        '| --- | --- | --- |',
        '| 坚果云 | `https://dav.jianguoyun.com/dav/` | 自动创建同步目录；需用应用密码 |',
        '| Nextcloud | `https://cloud.example.com/remote.php/dav/files/<user>/` | 建议使用应用密码 |',
        '| Alist / OpenList | `http://127.0.0.1:5244/dav/` | 需开启 WebDAV 写入权限 |',
        '| 群晖 NAS | `https://nas.example.com:5006/` | 需启用 WebDAV Server |',
        '',
        '测试通过后，前往 **设置 › 云与同步** 选择 **WebDAV 存储** 即可启用。',
      ].join('\n')
    : [
        '### Provider setup reference',
        '',
        '| Provider | Server URL example | Note |',
        '| --- | --- | --- |',
        '| Jianguoyun | `https://dav.jianguoyun.com/dav/` | Auto-creates sync folder; use app password |',
        '| Nextcloud | `https://cloud.example.com/remote.php/dav/files/<user>/` | App password recommended |',
        '| Alist / OpenList | `http://127.0.0.1:5244/dav/` | Enable WebDAV write permission |',
        '| Synology NAS | `https://nas.example.com:5006/` | Enable WebDAV Server package |',
        '',
        'After testing succeeds, open **Settings > Cloud & Sync** and choose **WebDAV Storage**.',
      ].join('\n')

  return {
    title: zh ? 'WebDAV 云同步' : 'WebDAV Cloud Sync',
    subtitle: zh
      ? '零知识端到端加密存储后端（自动创建同步目录）'
      : 'Zero-knowledge E2EE storage backend (auto-creates sync folder)',
    icon: 'database',
    badges,
    fields,
    body,
    actions: [
      {
        id: 'test',
        label: zh ? '测试连接' : 'Test connection',
        icon: 'check',
      },
    ],
  }
}

// ---------------------------------------------------------------------------
// Register Kettu listeners
// ---------------------------------------------------------------------------

kettu.on('sync.getStatus', () => handleGetStatus())
kettu.on('sync.listItems', (req) => handleListItems(req))
kettu.on('sync.getItem', (req) => handleGetItem(req))
kettu.on('sync.putItem', (req) => handlePutItem(req))
kettu.on('sync.deleteItem', (req) => handleDeleteItem(req))
kettu.on('sync.resetVault', () => handleResetVault())

kettu.on('view.data', async ({ view, locale }) => {
  if (view !== 'status') return
  return renderStatusView(locale)
})

kettu.on('view.action', async ({ view, action, locale }) => {
  if (view !== 'status' || action !== 'test') return
  const result = await runConnectionTest(locale)
  return result.ok ? { notice: result.message } : { error: result.message }
})

kettu.on('settings.changed', () => {
  conditionalPutSupported = null
  conditionalCreateSupported = null
  ensuredBaseUrl = null
  lastCheckResult = null
})
