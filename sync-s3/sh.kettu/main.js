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

// Zero-knowledge E2EE cloud sync storage backend plugin for AWS S3, Cloudflare R2,
// MinIO, Aliyun OSS, Tencent COS, and other S3-compatible object storage services.
// Runs strictly inside Kettu's QuickJS WebAssembly sandbox (no Node/Web globals).

'use strict'

const MANIFEST_VERSION = 1
const ITEM_ENVELOPE_VERSION = 1
const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000
// Kettu's network.fetch enforces a 256 KiB request/response body cap.
// Base64 is pure ASCII, so 180,000 chars leaves generous headroom for JSON envelope fields.
const CHUNK_CHAR_SIZE = 180000
const MAX_CHUNKS = 24
const MAX_MANIFEST_BYTES = 248000
const MAX_MANIFEST_RETRIES = 3
const DEFAULT_FETCH_TIMEOUT_MS = 25000
const DELETE_CONCURRENCY = 6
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

/** @type {{ ok: boolean; at: number; summary: string; detail?: string } | null} */
let lastCheckResult = null

// ---------------------------------------------------------------------------
// Pure-JS UTF-8, SHA-256, HMAC-SHA256 (QuickJS Wasm has no crypto/TextEncoder)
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

/**
 * Pure-JS RFC 2104 HMAC-SHA256.
 * @param {Uint8Array} key
 * @param {Uint8Array} message
 * @returns {Uint8Array}
 */
function hmacSha256(key, message) {
  const blockSize = 64
  let k = key
  if (k.length > blockSize) {
    k = sha256Bytes(k)
  }
  const ipad = new Uint8Array(blockSize + message.length)
  const opad = new Uint8Array(blockSize + 32)
  for (let i = 0; i < blockSize; i++) {
    const kb = i < k.length ? k[i] : 0
    ipad[i] = kb ^ 0x36
    opad[i] = kb ^ 0x5c
  }
  ipad.set(message, blockSize)
  const inner = sha256Bytes(ipad)
  opad.set(inner, blockSize)
  return sha256Bytes(opad)
}

// ---------------------------------------------------------------------------
// Pure-JS URL parser, RFC 3986 encoding, and AWS Signature Version 4
// ---------------------------------------------------------------------------

/**
 * AWS SigV4 RFC 3986 URI encoding.
 * @param {string} input
 * @param {boolean} encodeSlash
 * @returns {string}
 */
function awsUriEncode(input, encodeSlash) {
  const bytes = utf8ToBytes(input)
  const hex = '0123456789ABCDEF'
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    const ch = bytes[i]
    const isUnreserved =
      (ch >= 0x41 && ch <= 0x5a) || // A-Z
      (ch >= 0x61 && ch <= 0x7a) || // a-z
      (ch >= 0x30 && ch <= 0x39) || // 0-9
      ch === 0x2d || // -
      ch === 0x5f || // _
      ch === 0x2e || // .
      ch === 0x7e // ~
    if (isUnreserved || (!encodeSlash && ch === 0x2f)) {
      out += String.fromCharCode(ch)
    } else {
      out += '%' + hex[(ch >> 4) & 0x0f] + hex[ch & 0x0f]
    }
  }
  return out
}

/**
 * @typedef {{
 *   scheme: 'http' | 'https'
 *   hostname: string
 *   port: string
 *   host: string
 *   origin: string
 *   basePath: string
 * }} ParsedEndpoint
 */

/**
 * Parses an HTTP/HTTPS endpoint URL without relying on the Web URL global.
 * @param {string} raw
 * @returns {ParsedEndpoint}
 */
function parseEndpointUrl(raw) {
  const trimmed = String(raw || '').trim()
  if (trimmed.indexOf('\\') !== -1 || trimmed.indexOf('?') !== -1 || trimmed.indexOf('#') !== -1) {
    throw new Error('S3 Endpoint URL must not contain backslashes, query strings, or fragments.')
  }
  const match = /^(https?):\/\/([^/?#\\]+)([^?#\\]*)$/i.exec(trimmed)
  if (!match) {
    throw new Error('Invalid S3 Endpoint URL. Expected http:// or https:// followed by a host.')
  }
  const scheme = /** @type {'http' | 'https'} */ (match[1].toLowerCase())
  const authority = match[2]
  if (authority.indexOf('@') !== -1) {
    throw new Error('S3 Endpoint URL must not contain embedded userinfo credentials.')
  }

  let hostname = ''
  let port = ''
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']')
    if (closeIdx === -1) throw new Error('Invalid IPv6 host in S3 Endpoint URL.')
    hostname = authority.slice(0, closeIdx + 1).toLowerCase()
    const rest = authority.slice(closeIdx + 1)
    if (rest.startsWith(':')) port = rest.slice(1)
    else if (rest !== '') throw new Error('Invalid host in S3 Endpoint URL.')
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
    throw new Error('Missing or invalid host in S3 Endpoint URL.')
  }
  if (port !== '' && (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)) {
    throw new Error('Invalid port in S3 Endpoint URL.')
  }

  // Strip default port to match Node http/https Host header and Kettu custom origin normalization.
  const isDefaultPort =
    (scheme === 'https' && port === '443') || (scheme === 'http' && port === '80')
  const normalizedPort = isDefaultPort ? '' : port
  const host = normalizedPort ? hostname + ':' + normalizedPort : hostname
  const origin = scheme + '://' + host
  const rawPath = (match[3] || '').replace(/\/+$/, '')
  const pathSegments = rawPath.split('/').filter(Boolean)
  for (let i = 0; i < pathSegments.length; i++) {
    if (pathSegments[i] === '.' || pathSegments[i] === '..') {
      throw new Error('S3 Endpoint URL path must not contain "." or ".." segments.')
    }
  }
  const basePath = rawPath === '' || rawPath === '/' ? '' : rawPath

  return { scheme, hostname, port: normalizedPort, host, origin, basePath }
}

/**
 * Normalizes an S3 object key prefix (no leading or trailing slashes; rejects `.` / `..`).
 * @param {string} raw
 * @returns {string}
 */
function normalizePrefix(raw) {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return ''
  if (trimmed.indexOf('\\') !== -1 || hasUnsafeHeaderChars(trimmed)) {
    throw new Error('S3 key prefix must not contain backslashes or control characters.')
  }
  const parts = trimmed.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === '.' || parts[i] === '..') {
      throw new Error('S3 key prefix must not contain "." or ".." segments.')
    }
  }
  return parts.join('/')
}

/**
 * @typedef {{
 *   endpoint: ParsedEndpoint
 *   bucket: string
 *   region: string
 *   prefix: string
 *   addressStyle: 'auto' | 'path' | 'virtual-hosted'
 *   resolvedStyle: 'path' | 'virtual-hosted'
 *   accessKeyId: string
 *   secretAccessKey: string
 *   sessionToken: string | null
 * }} S3Config
 */

/**
 * Reads and validates plugin settings & secrets.
 * @returns {Promise<S3Config>}
 */
async function readConfig() {
  const endpointRaw = String((await kettu.call('settings.get', 'endpoint')) || '').trim()
  const bucket = String((await kettu.call('settings.get', 'bucket')) || '').trim()
  const regionRaw = String((await kettu.call('settings.get', 'region')) || '').trim()
  const prefixRaw = String((await kettu.call('settings.get', 'prefix')) || '')
  const styleRaw = String((await kettu.call('settings.get', 'addressStyle')) || 'auto').trim()
  const accessKeyId = String((await kettu.call('settings.secret', 'accessKeyId')) || '').trim()
  const secretAccessKey = String((await kettu.call('settings.secret', 'secretAccessKey')) || '').trim()
  const sessionTokenRaw = await kettu.call('settings.secret', 'sessionToken')
  const sessionToken = sessionTokenRaw && String(sessionTokenRaw).trim() ? String(sessionTokenRaw).trim() : null

  if (!endpointRaw) throw new Error('S3 Endpoint URL is not configured.')
  if (!bucket) throw new Error('S3 Bucket is not configured.')
  if (
    bucket === '.' ||
    bucket === '..' ||
    hasUnsafeHeaderChars(bucket) ||
    /[\/\\?#\s]/.test(bucket)
  ) {
    throw new Error('Invalid S3 Bucket name.')
  }
  if (!accessKeyId || !secretAccessKey) {
    throw new Error('S3 Access Key ID and Secret Access Key must be configured.')
  }
  if (hasUnsafeHeaderChars(accessKeyId) || /[\s/,]/.test(accessKeyId)) {
    throw new Error('Invalid S3 Access Key ID.')
  }
  if (sessionToken && hasUnsafeHeaderChars(sessionToken)) {
    throw new Error('Invalid S3 Session Token.')
  }

  const endpoint = parseEndpointUrl(endpointRaw)
  const region = regionRaw || 'auto'
  if (hasUnsafeHeaderChars(region) || /[\s/,]/.test(region)) {
    throw new Error('Invalid S3 Region.')
  }
  const prefix = normalizePrefix(prefixRaw)
  /** @type {'auto' | 'path' | 'virtual-hosted'} */
  const addressStyle =
    styleRaw === 'path' || styleRaw === 'virtual-hosted' ? styleRaw : 'auto'

  const hostHasBucketPrefix =
    endpoint.hostname.startsWith(bucket.toLowerCase() + '.')
  if (addressStyle === 'virtual-hosted' && !hostHasBucketPrefix) {
    throw new Error(
      'Virtual-hosted addressing requires the Endpoint URL host to start with "' +
        bucket +
        '." (or switch Addressing style to Auto / Path style).',
    )
  }
  /** @type {'path' | 'virtual-hosted'} */
  const resolvedStyle =
    addressStyle === 'virtual-hosted'
      ? 'virtual-hosted'
      : addressStyle === 'path'
        ? 'path'
        : hostHasBucketPrefix
          ? 'virtual-hosted'
          : 'path'

  return {
    endpoint,
    bucket,
    region,
    prefix,
    addressStyle,
    resolvedStyle,
    accessKeyId,
    secretAccessKey,
    sessionToken,
  }
}

/**
 * Formats an ISO-8601 basic UTC timestamp for AWS SigV4.
 * @param {Date} date
 * @returns {{ amzDate: string; dateStamp: string }}
 */
function formatAmzDate(date) {
  /** @param {number} n */
  const pad = (n) => (n < 10 ? '0' + n : String(n))
  const yyyy = String(date.getUTCFullYear())
  const mm = pad(date.getUTCMonth() + 1)
  const dd = pad(date.getUTCDate())
  const hh = pad(date.getUTCHours())
  const mi = pad(date.getUTCMinutes())
  const ss = pad(date.getUTCSeconds())
  const dateStamp = yyyy + mm + dd
  return { amzDate: dateStamp + 'T' + hh + mi + ss + 'Z', dateStamp }
}

/**
 * Builds canonical URI, canonical query string, and request URL.
 * @param {S3Config} cfg
 * @param {string} objectKey
 * @param {Record<string, string | undefined>} [queryParams]
 * @returns {{ url: string; canonicalUri: string; canonicalQuery: string }}
 */
function buildS3Target(cfg, objectKey, queryParams) {
  const cleanKey = objectKey ? objectKey.replace(/^\/+/, '') : ''
  const encodedBase = cfg.endpoint.basePath
    ? '/' +
      cfg.endpoint.basePath
        .replace(/^\/+/, '')
        .split('/')
        .map((seg) => {
          let decoded = seg
          try {
            decoded = decodeURIComponent(seg)
          } catch {
            // Keep raw segment if not valid percent-encoding.
          }
          return awsUriEncode(decoded, true)
        })
        .join('/')
    : ''

  let canonicalUri = ''
  if (cfg.resolvedStyle === 'virtual-hosted') {
    canonicalUri = cleanKey
      ? encodedBase + '/' + awsUriEncode(cleanKey, false)
      : encodedBase || '/'
  } else {
    const bucketSeg = '/' + awsUriEncode(cfg.bucket, true)
    canonicalUri = cleanKey
      ? encodedBase + bucketSeg + '/' + awsUriEncode(cleanKey, false)
      : encodedBase + bucketSeg
  }

  /** @type {Array<[string, string]>} */
  const pairs = []
  if (queryParams) {
    const keys = Object.keys(queryParams)
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]
      const v = queryParams[k]
      if (v === undefined) continue
      pairs.push([awsUriEncode(k, true), awsUriEncode(v, true)])
    }
  }
  pairs.sort((a, b) => {
    if (a[0] < b[0]) return -1
    if (a[0] > b[0]) return 1
    if (a[1] < b[1]) return -1
    if (a[1] > b[1]) return 1
    return 0
  })
  const canonicalQuery = pairs.map(([k, v]) => k + '=' + v).join('&')
  const url = cfg.endpoint.origin + canonicalUri + (canonicalQuery ? '?' + canonicalQuery : '')
  return { url, canonicalUri, canonicalQuery }
}

/**
 * Signs an S3 HTTP request using AWS Signature Version 4.
 * Note: `host` is included in CanonicalHeaders/SignedHeaders (matching Node's Host header),
 * and omitted from the returned fetch headers because Kettu forbids setting `host` manually.
 *
 * @param {S3Config} cfg
 * @param {'GET' | 'HEAD' | 'PUT' | 'DELETE' | 'POST'} method
 * @param {string} objectKey
 * @param {Record<string, string | undefined>} [queryParams]
 * @param {Record<string, string>} [extraHeaders]
 * @param {string} [body]
 * @param {Date} [now]
 * @returns {{ url: string; headers: Record<string, string> }}
 */
function signS3Request(cfg, method, objectKey, queryParams, extraHeaders, body, now) {
  const { url, canonicalUri, canonicalQuery } = buildS3Target(cfg, objectKey, queryParams)
  const payloadHash = sha256Hex(body || '')
  const { amzDate, dateStamp } = formatAmzDate(now || new Date())

  /** @type {Record<string, string>} */
  const headersToSign = {
    host: cfg.endpoint.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  }
  if (cfg.sessionToken) {
    headersToSign['x-amz-security-token'] = cfg.sessionToken
  }
  if (extraHeaders) {
    const names = Object.keys(extraHeaders)
    for (let i = 0; i < names.length; i++) {
      const lower = names[i].toLowerCase()
      if (lower === 'host' || lower === 'authorization') continue
      headersToSign[lower] = String(extraHeaders[names[i]]).trim().replace(/\s+/g, ' ')
    }
  }

  const sortedHeaderNames = Object.keys(headersToSign).sort()
  const canonicalHeaders =
    sortedHeaderNames.map((name) => name + ':' + headersToSign[name]).join('\n') + '\n'
  const signedHeaders = sortedHeaderNames.join(';')

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const credentialScope = dateStamp + '/' + cfg.region + '/s3/aws4_request'
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n')

  const kDate = hmacSha256(utf8ToBytes('AWS4' + cfg.secretAccessKey), utf8ToBytes(dateStamp))
  const kRegion = hmacSha256(kDate, utf8ToBytes(cfg.region))
  const kService = hmacSha256(kRegion, utf8ToBytes('s3'))
  const kSigning = hmacSha256(kService, utf8ToBytes('aws4_request'))
  const signature = bytesToHex(hmacSha256(kSigning, utf8ToBytes(stringToSign)))

  const authorization =
    'AWS4-HMAC-SHA256 Credential=' +
    cfg.accessKeyId +
    '/' +
    credentialScope +
    ', SignedHeaders=' +
    signedHeaders +
    ', Signature=' +
    signature

  /** @type {Record<string, string>} */
  const fetchHeaders = {}
  for (let i = 0; i < sortedHeaderNames.length; i++) {
    const name = sortedHeaderNames[i]
    if (name === 'host') continue
    fetchHeaders[name] = headersToSign[name]
  }
  fetchHeaders['authorization'] = authorization

  return { url, headers: fetchHeaders }
}

// ---------------------------------------------------------------------------
// S3 XML helpers & HTTP client
// ---------------------------------------------------------------------------

/** @param {string} xml @returns {string} */
function decodeXmlEntities(xml) {
  return xml
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (raw, num) => {
      const cp = Number(num)
      return Number.isSafeInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : raw
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (raw, hex) => {
      const cp = parseInt(hex, 16)
      return Number.isSafeInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : raw
    })
    .replace(/&amp;/g, '&')
}

/**
 * Extracts the first matching XML tag value.
 * @param {string} xml
 * @param {string} tag
 * @returns {string | null}
 */
function xmlTag(xml, tag) {
  const re = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'i')
  const m = re.exec(xml)
  return m ? decodeXmlEntities(m[1]) : null
}

/**
 * Extracts all matching XML tag values.
 * @param {string} xml
 * @param {string} tag
 * @returns {string[]}
 */
function xmlAllTags(xml, tag) {
  const re = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'gi')
  /** @type {string[]} */
  const out = []
  let m
  while ((m = re.exec(xml)) !== null) {
    out.push(decodeXmlEntities(m[1]))
  }
  return out
}

/**
 * Parses an S3 XML error body into a structured code and message.
 * @param {number} status
 * @param {string} body
 * @returns {{ code: string; message: string }}
 */
function parseS3Error(status, body) {
  const text = String(body || '')
  const code = xmlTag(text, 'Code') || 'HTTP_' + status
  const redacted = text
    .replace(/<AWSAccessKeyId>[\s\S]*?<\/AWSAccessKeyId>/gi, '')
    .replace(/<SignatureProvided>[\s\S]*?<\/SignatureProvided>/gi, '')
    .replace(/<StringToSign>[\s\S]*?<\/StringToSign>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
  const message = xmlTag(text, 'Message') || redacted || 'S3 request failed'
  return { code, message }
}

/**
 * Executes a signed S3 request via Kettu's network.fetch.
 * @param {S3Config} cfg
 * @param {'GET' | 'HEAD' | 'PUT' | 'DELETE' | 'POST'} method
 * @param {string} objectKey
 * @param {{
 *   query?: Record<string, string | undefined>
 *   headers?: Record<string, string>
 *   body?: string
 *   timeoutMs?: number
 * }} [opts]
 * @returns {Promise<FetchResponse>}
 */
async function s3Request(cfg, method, objectKey, opts) {
  const o = opts || {}
  const { url, headers } = signS3Request(cfg, method, objectKey, o.query, o.headers, o.body)
  /** @type {FetchInit} */
  const init = {
    method,
    headers,
    timeoutMs: o.timeoutMs || DEFAULT_FETCH_TIMEOUT_MS,
  }
  if (o.body !== undefined && method !== 'GET' && method !== 'HEAD') {
    init.body = o.body
  }
  return kettu.call('network.fetch', url, init)
}

/**
 * Formats an S3 HTTP failure into an actionable error message.
 * @param {string} op
 * @param {S3Config} cfg
 * @param {FetchResponse} res
 * @returns {Error}
 */
function s3HttpError(op, cfg, res) {
  const { code, message } = parseS3Error(res.status, res.body)
  let hint = ''
  if (code === 'SignatureDoesNotMatch') {
    hint =
      ' (check Region "' +
      cfg.region +
      '", Secret Access Key, and Addressing Style "' +
      cfg.resolvedStyle +
      '")'
  } else if (code === 'NoSuchBucket') {
    hint = ' (bucket "' + cfg.bucket + '" not found on ' + cfg.endpoint.origin + ')'
  } else if (res.status === 301 || res.status === 307 || code === 'PermanentRedirect') {
    hint =
      ' (S3 returned a redirect; check Region or put <bucket>. in the Endpoint URL for Virtual-Hosted Style)'
  }
  return new Error('S3 ' + op + ' failed (' + res.status + ' ' + code + '): ' + message + hint)
}

// ---------------------------------------------------------------------------
// Key layout & compact manifest codec
// ---------------------------------------------------------------------------

/** @param {S3Config} cfg @param {string} rel @returns {string} */
function prefixedKey(cfg, rel) {
  return cfg.prefix ? cfg.prefix + '/' + rel : rel
}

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

/** @param {S3Config} cfg @returns {string} */
function manifestKey(cfg) {
  return prefixedKey(cfg, 'manifest.json')
}

/** @param {S3Config} cfg @param {string} domain @param {string} itemId @param {string} etagTag @returns {string} */
function itemObjectKey(cfg, domain, itemId, etagTag) {
  return prefixedKey(cfg, 'items/' + itemHash(domain, itemId) + '/' + etagTag + '.json')
}

/** @param {S3Config} cfg @param {string} domain @param {string} itemId @param {string} etagTag @returns {string} */
function chunkBaseKey(cfg, domain, itemId, etagTag) {
  return prefixedKey(cfg, 'chunks/' + itemHash(domain, itemId) + '/' + etagTag)
}

/**
 * Decoded byte length of a Base64 string (mirrors Kettu's own byte accounting).
 * @param {string} b64
 * @returns {number}
 */
function approxDecodedBytes(b64) {
  if (!b64) return 0
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding)
}

/**
 * @typedef {{
 *   generation: number
 *   nextRevision: number
 *   updatedAt: number
 *   items: Map<string, SyncBackendListItem>
 * }} VaultManifest
 */

/**
 * Creates an empty initial vault manifest.
 * @returns {VaultManifest}
 */
function emptyManifest() {
  return {
    generation: 1,
    nextRevision: 1,
    updatedAt: Date.now(),
    items: new Map(),
  }
}

/**
 * Serializes the vault manifest into compact JSON so thousands of entries stay under 256 KiB.
 * @param {VaultManifest} manifest
 * @returns {string}
 */
function encodeManifest(manifest) {
  /** @type {Record<string, unknown[]>} */
  const packed = {}
  for (const [key, item] of manifest.items.entries()) {
    packed[key] = [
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
  return JSON.stringify({
    v: MANIFEST_VERSION,
    g: manifest.generation,
    r: manifest.nextRevision,
    u: manifest.updatedAt,
    i: packed,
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
    throw new Error('Corrupt S3 sync manifest: unexpected structure or version.')
  }
  const generation = parsed.g
  const nextRevision = parsed.r
  const updatedAt = typeof parsed.u === 'number' && Number.isFinite(parsed.u) ? parsed.u : Date.now()
  /** @type {Map<string, SyncBackendListItem>} */
  const items = new Map()
  const keys = Object.keys(parsed.i)
  for (let idx = 0; idx < keys.length; idx++) {
    const k = keys[idx]
    const row = parsed.i[k]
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
  return { generation, nextRevision, updatedAt, items }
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
    }
  }
}

/**
 * Fetches the current manifest.json from S3 (returns an empty manifest on NoSuchKey).
 * @param {S3Config} cfg
 * @returns {Promise<{ manifest: VaultManifest; exists: boolean; httpEtag: string | null }>}
 */
async function loadManifest(cfg) {
  const res = await s3Request(cfg, 'GET', manifestKey(cfg))
  if (res.status === 200) {
    const httpEtag = res.headers['etag'] || null
    return { manifest: decodeManifest(res.body), exists: true, httpEtag }
  }
  if (res.status === 404) {
    const err = parseS3Error(res.status, res.body)
    if (err.code === 'NoSuchBucket') {
      throw s3HttpError('GET manifest', cfg, res)
    }
    return { manifest: emptyManifest(), exists: false, httpEtag: null }
  }
  throw s3HttpError('GET manifest', cfg, res)
}

/**
 * Writes manifest.json to S3, using If-Match optimistic concurrency when supported.
 * Returns false on HTTP 412 Precondition Failed so caller can reload & retry.
 * @param {S3Config} cfg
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
      'S3 sync manifest exceeds the 256 KiB network fetch limit. Consider resetting unused domains.',
    )
  }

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

  const res = await s3Request(cfg, 'PUT', manifestKey(cfg), { headers, body: encoded })
  if (res.status >= 200 && res.status < 300) {
    if (useIfMatch) conditionalPutSupported = true
    return true
  }
  // S3 answers 409 when another conditional write of the same key is under way.
  if (res.status === 412 || (res.status === 409 && (useIfMatch || useIfNoneMatch))) {
    return false
  }
  // Some S3-compatible providers reject conditional headers on PutObject with 501 or 400.
  if ((useIfMatch || useIfNoneMatch) && (res.status === 501 || res.status === 400)) {
    const { code, message } = parseS3Error(res.status, res.body)
    if (
      res.status === 501 ||
      /NotImplemented|InvalidArgument|If-Match|If-None-Match/i.test(code + ' ' + message)
    ) {
      if (useIfMatch) conditionalPutSupported = false
      else conditionalCreateSupported = false
      const retry = await s3Request(cfg, 'PUT', manifestKey(cfg), {
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: encoded,
      })
      if (retry.status >= 200 && retry.status < 300) return true
      throw s3HttpError('PUT manifest', cfg, retry)
    }
  }
  throw s3HttpError('PUT manifest', cfg, res)
}

/**
 * Saves the manifest with a changed item. Where the server did not compare anything, or may have
 * ignored that it should, the manifest is read again: when another computer's write replaced this
 * one, it counts as a conflict, so that the caller starts over from what is there now.
 * @param {S3Config} cfg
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
// Encrypted item storage (inline for <= 180 KB, chunked for > 180 KB..2 MiB)
// ---------------------------------------------------------------------------

/**
 * Stores an immutable per-version encrypted item envelope (and chunks if needed) on S3.
 * @param {S3Config} cfg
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
 * @returns {Promise<{ itemKey: string; chunkKeys: string[]; etagTag: string }>}
 */
async function putEncryptedObject(cfg, item) {
  const b64 = item.ciphertextBase64
  const etagTag = etagToTag(item.etag)
  const itemKey = itemObjectKey(cfg, item.domain, item.itemId, etagTag)
  /** @type {string[]} */
  const chunkKeys = []
  /** @type {Record<string, unknown>} */
  let envelope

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
    const base = chunkBaseKey(cfg, item.domain, item.itemId, etagTag)
    const chunkCount = Math.ceil(b64.length / CHUNK_CHAR_SIZE)
    if (chunkCount > MAX_CHUNKS) {
      throw new Error('Encrypted sync item exceeds the maximum allowed chunk count (' + MAX_CHUNKS + ').')
    }
    try {
      for (let idx = 0; idx < chunkCount; idx++) {
        const part = b64.slice(idx * CHUNK_CHAR_SIZE, (idx + 1) * CHUNK_CHAR_SIZE)
        const key = base + '/' + idx + '.txt'
        const chunkRes = await s3Request(cfg, 'PUT', key, {
          headers: { 'content-type': 'text/plain; charset=utf-8' },
          body: part,
        })
        if (chunkRes.status < 200 || chunkRes.status >= 300) {
          throw s3HttpError('PUT chunk ' + idx, cfg, chunkRes)
        }
        chunkKeys.push(key)
      }
    } catch (err) {
      if (chunkKeys.length > 0) {
        try {
          await deleteKeys(cfg, chunkKeys)
        } catch {
          // Best-effort cleanup of partially uploaded chunks.
        }
      }
      throw err
    }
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

  const res = await s3Request(cfg, 'PUT', itemKey, {
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(envelope),
  })
  if (res.status < 200 || res.status >= 300) {
    if (chunkKeys.length > 0) {
      try {
        await deleteKeys(cfg, chunkKeys)
      } catch {
        // Best-effort cleanup of candidate chunks if envelope PUT fails.
      }
    }
    throw s3HttpError('PUT item', cfg, res)
  }
  return { itemKey, chunkKeys, etagTag }
}

/**
 * Fetches an encrypted item's ciphertextBase64 from S3 (reassembling chunks if chunked).
 * @param {S3Config} cfg
 * @param {string} domain
 * @param {string} itemId
 * @param {string} expectedEtag
 * @returns {Promise<{ ciphertextBase64: string; envelope: Record<string, unknown> } | null>}
 */
async function getEncryptedObject(cfg, domain, itemId, expectedEtag) {
  const expectedTag = etagToTag(expectedEtag)
  const res = await s3Request(cfg, 'GET', itemObjectKey(cfg, domain, itemId, expectedTag))
  if (res.status === 404) return null
  if (res.status !== 200) throw s3HttpError('GET item', cfg, res)

  const envelope = JSON.parse(res.body)
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new Error('Corrupt S3 item envelope for ' + domain + '/' + itemId)
  }
  if (envelope.etag !== expectedEtag) {
    throw new Error('S3 item envelope ETag mismatch for ' + domain + '/' + itemId)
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
    const base = chunkBaseKey(cfg, domain, itemId, etagTag)
    /** @type {string[]} */
    const parts = []
    for (let idx = 0; idx < chunkCount; idx++) {
      const partRes = await s3Request(cfg, 'GET', base + '/' + idx + '.txt')
      if (partRes.status !== 200) {
        throw s3HttpError('GET chunk ' + idx, cfg, partRes)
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
 * Lists object keys under a prefix via S3 ListObjectsV2.
 * @param {S3Config} cfg
 * @param {string} prefix
 * @param {number} [maxKeys]
 * @param {string} [continuationToken]
 * @returns {Promise<{ keys: string[]; isTruncated: boolean; nextToken: string | null }>}
 */
async function listObjectsPage(cfg, prefix, maxKeys, continuationToken) {
  /** @type {Record<string, string | undefined>} */
  const query = {
    'list-type': '2',
    'max-keys': String(maxKeys || 100),
  }
  if (prefix) query['prefix'] = prefix
  if (continuationToken) query['continuation-token'] = continuationToken

  const res = await s3Request(cfg, 'GET', '', { query })
  if (res.status !== 200) throw s3HttpError('ListObjectsV2', cfg, res)

  const keys = xmlAllTags(res.body, 'Key')
  const truncatedText = xmlTag(res.body, 'IsTruncated')
  const isTruncated = truncatedText !== null && truncatedText.toLowerCase() === 'true'
  const nextToken = xmlTag(res.body, 'NextContinuationToken')
  return { keys, isTruncated, nextToken }
}

/**
 * Deletes an array of S3 object keys with bounded concurrency (best-effort on 404).
 * @param {S3Config} cfg
 * @param {string[]} keys
 */
async function deleteKeys(cfg, keys) {
  for (let i = 0; i < keys.length; i += DELETE_CONCURRENCY) {
    const batch = keys.slice(i, i + DELETE_CONCURRENCY)
    await Promise.all(
      batch.map(async (key) => {
        const res = await s3Request(cfg, 'DELETE', key)
        if (res.status !== 200 && res.status !== 204 && res.status !== 404) {
          throw s3HttpError('DELETE ' + key, cfg, res)
        }
      }),
    )
  }
}

/**
 * Collects all object keys under a given prefix (paginated ListObjectsV2).
 * @param {S3Config} cfg
 * @param {string} prefix
 * @returns {Promise<string[]>}
 */
async function listAllKeysByPrefix(cfg, prefix) {
  /** @type {string[]} */
  const all = []
  /** @type {string | undefined} */
  let token = undefined
  for (let page = 0; page < 200; page++) {
    const { keys, isTruncated, nextToken } = await listObjectsPage(cfg, prefix, 100, token)
    for (let i = 0; i < keys.length; i++) all.push(keys[i])
    if (!isTruncated || !nextToken) break
    token = nextToken
  }
  return all
}

/**
 * Deletes all objects under a given prefix (paginated ListObjectsV2 + DELETE).
 * @param {S3Config} cfg
 * @param {string} prefix
 */
async function deleteByPrefix(cfg, prefix) {
  /** @type {string | undefined} */
  let token = undefined
  for (let page = 0; page < 200; page++) {
    const { keys, isTruncated, nextToken } = await listObjectsPage(cfg, prefix, 100, token)
    if (keys.length > 0) {
      await deleteKeys(cfg, keys)
    }
    if (!isTruncated || !nextToken) break
    token = nextToken
  }
}

/**
 * Serializes local mutations so concurrent putItem/deleteItem calls don't fight over manifest.json.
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
          'S3 sync vault generation mismatch (remote generation ' +
            manifest.generation +
            ', request generation ' +
            req.generation +
            '); refresh vault status before syncing.',
        )
      }
      const existing = manifest.items.get(key)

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
      const etag = '"s3-' + manifest.generation + '-' + revision + '-' + nonce + '"'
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

      let saved = false
      try {
        saved = await commitManifest(cfg, manifest, exists, httpEtag, key)
      } catch (err) {
        try {
          await deleteKeys(cfg, [uploaded.itemKey, ...uploaded.chunkKeys])
        } catch {
          // Best-effort cleanup of uncommitted candidate objects.
        }
        throw err
      }
      if (saved) {
        if (existing && !existing.deleted && existing.etag) {
          const oldTag = etagToTag(existing.etag)
          if (oldTag !== uploaded.etagTag) {
            try {
              await deleteKeys(cfg, [itemObjectKey(cfg, req.domain, req.itemId, oldTag)])
              if (existing.sizeBytes > 120000) {
                await deleteByPrefix(cfg, chunkBaseKey(cfg, req.domain, req.itemId, oldTag) + '/')
              }
            } catch (err) {
              console.warn('Failed to clean up superseded S3 item version:', err)
            }
          }
        }
        return { ok: true, revision, etag, sizeBytes, updatedAt }
      }
      // 412 Precondition Failed: remove uncommitted candidate version before retrying.
      try {
        await deleteKeys(cfg, [uploaded.itemKey, ...uploaded.chunkKeys])
      } catch {
        // Best-effort cleanup on conflict retry.
      }
    }

    throw new Error('Concurrent write conflict on S3 manifest after retries; please sync again.')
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

      const saved = await commitManifest(cfg, manifest, exists, httpEtag, key)
      if (saved) {
        // Best-effort cleanup of only the superseded version's envelope and chunks.
        if (existing && !existing.deleted && existing.etag) {
          try {
            const oldTag = etagToTag(existing.etag)
            await deleteKeys(cfg, [itemObjectKey(cfg, req.domain, req.itemId, oldTag)])
            if (existing.sizeBytes > 120000) {
              await deleteByPrefix(cfg, chunkBaseKey(cfg, req.domain, req.itemId, oldTag) + '/')
            }
          } catch (err) {
            console.warn('Failed to clean up deleted S3 item payload:', err)
          }
        }
        return { ok: true, revision, etag, tombstoneExpiresAt }
      }
    }

    throw new Error('Concurrent delete conflict on S3 manifest after retries; please sync again.')
  })
}

/** @returns {Promise<SyncBackendResetResult>} */
async function handleResetVault() {
  return enqueueWrite(async () => {
    const cfg = await readConfig()
    const { manifest } = await loadManifest(cfg)

    // Snapshot pre-reset keys before saving the bumped manifest so cleanup never removes
    // objects written to the new generation, and a mid-reset timeout never leaves an old
    // generation partially deleted.
    const oldItemKeys = await listAllKeysByPrefix(cfg, prefixedKey(cfg, 'items/'))
    const oldChunkKeys = await listAllKeysByPrefix(cfg, prefixedKey(cfg, 'chunks/'))

    const generation = Math.max(1, manifest.generation) + 1
    const nextRevision = 1
    const updatedAt = Date.now()

    /** @type {VaultManifest} */
    const fresh = {
      generation,
      nextRevision,
      updatedAt,
      items: new Map(),
    }

    // Reset replaces the vault unconditionally so recovery always succeeds.
    const saved = await saveManifest(cfg, fresh, null)
    if (!saved) {
      throw new Error('Failed to save reset S3 manifest.')
    }

    const oldKeys = [...oldItemKeys, ...oldChunkKeys]
    if (oldKeys.length > 0) {
      try {
        await deleteKeys(cfg, oldKeys)
      } catch (err) {
        console.warn('Failed to clean up pre-reset S3 objects:', err)
      }
    }

    return { generation, nextRevision, updatedAt }
  })
}

// ---------------------------------------------------------------------------
// Plugin page status view & connectivity test action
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
 * Runs a signed ListObjectsV2 probe + manifest status read to verify credentials and bucket access.
 * @param {string} [hintLocale]
 * @returns {Promise<{ ok: boolean; message: string }>}
 */
async function runConnectionTest(hintLocale) {
  const zh = await isChineseLocale(hintLocale)
  const started = Date.now()
  try {
    const cfg = await readConfig()
    const probePrefix = cfg.prefix ? cfg.prefix + '/' : ''
    await listObjectsPage(cfg, probePrefix, 1)
    const status = await handleGetStatus()
    const elapsed = Date.now() - started

    const summary = zh
      ? '连接成功（' + elapsed + ' ms）· 第 ' + status.generation + ' 代 · ' + status.itemCount + ' 项（' + formatBytes(status.usedBytes) + '）'
      : 'Connected (' + elapsed + ' ms) - gen ' + status.generation + ', ' + status.itemCount + ' items (' + formatBytes(status.usedBytes) + ')'

    lastCheckResult = { ok: true, at: Date.now(), summary }
    try {
      await kettu.call('status.set', summary.slice(0, 120))
    } catch {
      // Ignore status line update errors.
    }
    return { ok: true, message: summary }
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err)
    const summary = (zh ? '连接失败：' : 'Connection failed: ') + raw
    lastCheckResult = { ok: false, at: Date.now(), summary, detail: raw }
    try {
      await kettu.call('status.set', summary.slice(0, 120))
    } catch {
      // Ignore status line update errors.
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
  const endpointRaw = String((await kettu.call('settings.get', 'endpoint')) || '').trim()
  const bucket = String((await kettu.call('settings.get', 'bucket')) || '').trim()
  const region = String((await kettu.call('settings.get', 'region')) || 'auto').trim() || 'auto'
  const prefixRaw = String((await kettu.call('settings.get', 'prefix')) || '')
  let prefix = ''
  try {
    prefix = normalizePrefix(prefixRaw)
  } catch {
    prefix = prefixRaw.trim() + (zh ? '（无效前缀）' : ' (invalid prefix)')
  }
  const styleRaw = String((await kettu.call('settings.get', 'addressStyle')) || 'auto').trim()
  const hasAk = Boolean(await kettu.call('settings.secret', 'accessKeyId'))
  const hasSk = Boolean(await kettu.call('settings.secret', 'secretAccessKey'))
  const hasToken = Boolean(await kettu.call('settings.secret', 'sessionToken'))

  let resolvedStyle =
    styleRaw === 'virtual-hosted'
      ? zh
        ? '虚拟主机风格'
        : 'virtual-hosted'
      : styleRaw === 'path'
        ? zh
          ? '路径风格'
          : 'path'
        : zh
          ? '自动'
          : 'auto'
  let endpointNote = endpointRaw || (zh ? '未配置' : 'Not set')
  if (endpointRaw && bucket) {
    try {
      const parsed = parseEndpointUrl(endpointRaw)
      endpointNote = parsed.origin + (parsed.basePath || '')
      if (styleRaw === 'auto') {
        const isVh = parsed.hostname.startsWith(bucket.toLowerCase() + '.')
        resolvedStyle = isVh
          ? zh
            ? '虚拟主机风格（自动）'
            : 'virtual-hosted (auto)'
          : zh
            ? '路径风格（自动）'
            : 'path (auto)'
      }
    } catch {
      endpointNote = endpointRaw + (zh ? '（地址格式无效）' : ' (invalid URL)')
    }
  }

  /** @type {Array<{ label: string; value: string; mono?: boolean }>} */
  const fields = [
    { label: zh ? '端点地址' : 'Endpoint', value: endpointNote, mono: Boolean(endpointRaw) },
    { label: zh ? '存储桶' : 'Bucket', value: bucket || (zh ? '未配置' : 'Not set'), mono: Boolean(bucket) },
    { label: zh ? '区域 (Region)' : 'Region', value: region, mono: true },
    { label: zh ? '路径前缀' : 'Prefix', value: prefix || '/', mono: true },
    { label: zh ? '寻址风格' : 'Addressing style', value: resolvedStyle },
    {
      label: zh ? '访问凭据' : 'Credentials',
      value:
        hasAk && hasSk
          ? zh
            ? '已配置' + (hasToken ? '（含 STS Token）' : '')
            : 'Configured' + (hasToken ? ' (with STS token)' : '')
          : zh
            ? '缺少 Access Key / Secret Key'
            : 'Missing Access Key or Secret Key',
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
  } else if (endpointRaw && bucket && hasAk && hasSk) {
    badges.push({ text: zh ? '待测试' : 'Ready to test', tone: 'info' })
  } else {
    badges.push({ text: zh ? '待配置' : 'Needs setup', tone: 'warning' })
  }

  const body = zh
    ? [
        '### 常见服务商配置参考',
        '',
        '| 服务商 | 端点地址示例 | Region |',
        '| --- | --- | --- |',
        '| Cloudflare R2 | `https://<id>.r2.cloudflarestorage.com` | `auto` |',
        '| MinIO / 自建 | `http://127.0.0.1:9000` | `us-east-1` |',
        '| 阿里云 OSS | `https://<bucket>.oss-cn-hangzhou.aliyuncs.com` | `oss-cn-hangzhou` |',
        '| 腾讯云 COS | `https://<bucket>.cos.ap-shanghai.myqcloud.com` | `ap-shanghai` |',
        '| AWS S3 | `https://s3.us-east-1.amazonaws.com` | 对应区域 |',
        '',
        '测试通过后，前往 **设置 › 云与同步** 选择 **S3 对象存储** 即可启用。',
      ].join('\n')
    : [
        '### Provider setup reference',
        '',
        '| Provider | Endpoint example | Region |',
        '| --- | --- | --- |',
        '| Cloudflare R2 | `https://<id>.r2.cloudflarestorage.com` | `auto` |',
        '| MinIO / Self-hosted | `http://127.0.0.1:9000` | `us-east-1` |',
        '| Aliyun OSS | `https://<bucket>.oss-cn-hangzhou.aliyuncs.com` | `oss-cn-hangzhou` |',
        '| Tencent COS | `https://<bucket>.cos.ap-shanghai.myqcloud.com` | `ap-shanghai` |',
        '| AWS S3 | `https://s3.us-east-1.amazonaws.com` | Bucket region |',
        '',
        'After testing succeeds, open **Settings > Cloud & Sync** and choose **S3 Object Storage**.',
      ].join('\n')

  return {
    title: zh ? 'S3 对象存储同步' : 'S3 Object Storage Sync',
    subtitle: zh
      ? '零知识端到端加密存储后端（仅上传密文）'
      : 'Zero-knowledge E2EE storage backend (ciphertext only)',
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
  lastCheckResult = null
})
