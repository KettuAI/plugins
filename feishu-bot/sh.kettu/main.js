// @ts-check

const OPEN_ORIGIN = {
  feishu: 'https://open.feishu.cn',
  lark: 'https://open.larksuite.com',
}
const CHANNEL = 'feishu'
const MAX_CARD_CHARS = 3600
const MAX_TITLE_CHARS = 120
const RETRY_MIN_MS = 2_000
const RETRY_MAX_MS = 30_000
const NAME_TTL_MS = 60 * 60_000
const CHAT_TTL_MS = 10 * 60_000
// Kettu holds a downloaded file of at most 10 MB for the plugin and takes at most 5 per message.
const MAX_FILES = 5
const DOWNLOAD_TIMEOUT_MS = 60_000
const UPLOAD_TIMEOUT_MS = 60_000
/** The longest pause Feishu may ask for that a message waits out. */
const RATE_LIMIT_MAX_WAIT_MS = 15_000
/** Too many requests of the app, and too many messages to one chat. */
const RATE_LIMIT_CODES = [99991400, 230020]
/** How many threads a connection remembers a message of. */
const MAX_THREADS = 500
/** What Feishu calls the kinds of file it can open, by extension; any other goes as a stream. */
const FILE_TYPES = new Map([
  ['pdf', 'pdf'],
  ['doc', 'doc'],
  ['docx', 'doc'],
  ['xls', 'xls'],
  ['xlsx', 'xls'],
  ['ppt', 'ppt'],
  ['pptx', 'ppt'],
])
const ACK_EMOJI = 'OK'
const CONTROL_COMMAND = /^\/(?:pair|status|stop|new)\b/i
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/**
 * @typedef {{
 *   seqId: bigint
 *   logId: bigint
 *   service: number
 *   method: number
 *   headers: { key: string; value: string }[]
 *   payloadEncoding?: string
 *   payloadType?: string
 *   payload?: Uint8Array
 *   logIdNew?: string
 * }} FeishuFrame
 * @typedef {{
 *   header?: { event_id?: string; event_type?: string; tenant_key?: string }
 *   event?: {
 *     sender?: {
 *       sender_type?: string
 *       sender_id?: { open_id?: string; user_id?: string }
 *       tenant_key?: string
 *     }
 *     message?: {
 *       message_id?: string
 *       root_id?: string
 *       parent_id?: string
 *       thread_id?: string
 *       chat_id?: string
 *       chat_type?: string
 *       message_type?: string
 *       content?: string
 *       mentions?: FeishuMention[]
 *     }
 *   }
 * }} FeishuReceiveEvent
 * @typedef {{ key?: string; id?: { open_id?: string } | string; name?: string }} FeishuMention
 * @typedef {{
 *   id: string
 *   gen: number
 *   origin: string
 *   regionLabel: string
 *   appId: string
 *   appSecret: string
 *   appName: string | null
 *   botOpenId: string | null
 *   socketId: string | null
 *   connected: boolean
 *   pingTimer: number | null
 *   reconnectTimer: number | null
 *   pingIntervalMs: number
 *   retryDelayMs: number
 *   serviceId: number
 *   seq: bigint
 *   token: { value: string; expiresAt: number } | null
 *   names: Map<string, { label: string; at: number }>
 *   chats: Map<string, ChatInfo & { at: number }>
 *   knowsRoles: boolean
 * }} Connection
 * @typedef {{ title: string | null; topics: boolean }} ChatInfo
 * @typedef {import('../../types/index').BotOutboundFile} OutboundFile
 */

// Pure-JS UTF-8, Base64, query parsing and pbbp2 protobuf framing (QuickJS sandbox has no Web APIs).

/** @param {string} text */
function utf8Encode(text) {
  /** @type {number[]} */
  const out = []
  for (const ch of text) {
    const code = /** @type {number} */ (ch.codePointAt(0))
    if (code < 0x80) out.push(code)
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63))
    else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 63),
        0x80 | ((code >> 6) & 63),
        0x80 | (code & 63),
      )
    }
  }
  return new Uint8Array(out)
}

/** @param {Uint8Array} bytes */
function utf8Decode(bytes) {
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b0 = bytes[i++]
    if (b0 < 0x80) {
      out += String.fromCharCode(b0)
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++]
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f))
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++]
      const b2 = bytes[i++]
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f))
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++]
      const b2 = bytes[i++]
      const b3 = bytes[i++]
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)
      out += String.fromCodePoint(cp)
    } else {
      out += '\ufffd'
    }
  }
  return out
}

/** @param {Uint8Array} bytes */
function base64Encode(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += B64_CHARS[(n >> 18) & 63] + B64_CHARS[(n >> 12) & 63]
    out += i + 1 < bytes.length ? B64_CHARS[(n >> 6) & 63] : '='
    out += i + 2 < bytes.length ? B64_CHARS[n & 63] : '='
  }
  return out
}

/** @param {string} b64 */
function base64Decode(b64) {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '')
  /** @type {number[]} */
  const out = []
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_CHARS.indexOf(clean[i])
    const c1 = B64_CHARS.indexOf(clean[i + 1])
    const c2 = clean[i + 2] === '=' ? -1 : B64_CHARS.indexOf(clean[i + 2])
    const c3 = clean[i + 3] === '=' ? -1 : B64_CHARS.indexOf(clean[i + 3])
    if (c0 < 0 || c1 < 0) break
    out.push((c0 << 2) | (c1 >> 4))
    if (c2 >= 0) out.push(((c1 & 15) << 4) | (c2 >> 2))
    if (c3 >= 0) out.push(((c2 & 3) << 6) | c3)
  }
  return new Uint8Array(out)
}

/** @param {string} url @param {string} key */
function queryParam(url, key) {
  const qIndex = url.indexOf('?')
  if (qIndex < 0) return null
  const query = url.slice(qIndex + 1).split('#')[0]
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=')
    const k = eq >= 0 ? pair.slice(0, eq) : pair
    if (k === key) return eq >= 0 ? decodeURIComponent(pair.slice(eq + 1)) : ''
  }
  return null
}

/** @param {number[]} out @param {bigint} value */
function writeVarint(out, value) {
  let v = value < 0n ? BigInt.asUintN(64, value) : value
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n))
    v >>= 7n
  }
  out.push(Number(v))
}

/** @param {Uint8Array} buf @param {number} offset */
function readVarint(buf, offset) {
  let result = 0n
  let shift = 0n
  let pos = offset
  while (pos < buf.length) {
    const b = buf[pos++]
    result |= BigInt(b & 0x7f) << shift
    if ((b & 0x80) === 0) return { value: result, next: pos }
    shift += 7n
    if (shift > 63n) throw new Error('Protobuf varint overflow')
  }
  throw new Error('Unexpected EOF reading varint')
}

/** @param {number[]} out @param {number} fieldNumber @param {Uint8Array} bytes */
function writeBytes(out, fieldNumber, bytes) {
  writeVarint(out, BigInt((fieldNumber << 3) | 2))
  writeVarint(out, BigInt(bytes.length))
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i])
}

/** @param {number[]} out @param {number} fieldNumber @param {string} text */
function writeString(out, fieldNumber, text) {
  writeBytes(out, fieldNumber, utf8Encode(text))
}

/** @param {FeishuFrame} frame */
function encodeFrame(frame) {
  /** @type {number[]} */
  const out = []
  writeVarint(out, BigInt((1 << 3) | 0))
  writeVarint(out, frame.seqId)
  writeVarint(out, BigInt((2 << 3) | 0))
  writeVarint(out, frame.logId)
  writeVarint(out, BigInt((3 << 3) | 0))
  writeVarint(out, BigInt(frame.service))
  writeVarint(out, BigInt((4 << 3) | 0))
  writeVarint(out, BigInt(frame.method))
  for (const h of frame.headers) {
    /** @type {number[]} */
    const hBuf = []
    writeString(hBuf, 1, h.key)
    writeString(hBuf, 2, h.value)
    writeBytes(out, 5, new Uint8Array(hBuf))
  }
  if (frame.payloadEncoding) writeString(out, 6, frame.payloadEncoding)
  if (frame.payloadType) writeString(out, 7, frame.payloadType)
  if (frame.payload && frame.payload.length > 0) writeBytes(out, 8, frame.payload)
  if (frame.logIdNew) writeString(out, 9, frame.logIdNew)
  return new Uint8Array(out)
}

/** @param {Uint8Array} buf */
function decodeHeader(buf) {
  let pos = 0
  let key = ''
  let value = ''
  while (pos < buf.length) {
    const tag = readVarint(buf, pos)
    pos = tag.next
    const field = Number(tag.value >> 3n)
    const wire = Number(tag.value & 7n)
    if (wire === 2) {
      const len = readVarint(buf, pos)
      pos = len.next
      const end = pos + Number(len.value)
      const slice = buf.subarray(pos, end)
      pos = end
      if (field === 1) key = utf8Decode(slice)
      else if (field === 2) value = utf8Decode(slice)
    } else if (wire === 0) {
      pos = readVarint(buf, pos).next
    } else {
      break
    }
  }
  return { key, value }
}

/** @param {Uint8Array} buf @returns {FeishuFrame} */
function decodeFrame(buf) {
  /** @type {FeishuFrame} */
  const frame = { seqId: 0n, logId: 0n, service: 0, method: 0, headers: [] }
  let pos = 0
  while (pos < buf.length) {
    const tag = readVarint(buf, pos)
    pos = tag.next
    const field = Number(tag.value >> 3n)
    const wire = Number(tag.value & 7n)
    if (wire === 0) {
      const val = readVarint(buf, pos)
      pos = val.next
      if (field === 1) frame.seqId = val.value
      else if (field === 2) frame.logId = val.value
      else if (field === 3) frame.service = Number(val.value)
      else if (field === 4) frame.method = Number(val.value)
    } else if (wire === 2) {
      const len = readVarint(buf, pos)
      pos = len.next
      const end = pos + Number(len.value)
      const slice = buf.subarray(pos, end)
      pos = end
      if (field === 5) frame.headers.push(decodeHeader(slice))
      else if (field === 6) frame.payloadEncoding = utf8Decode(slice)
      else if (field === 7) frame.payloadType = utf8Decode(slice)
      else if (field === 8) frame.payload = slice
      else if (field === 9) frame.logIdNew = utf8Decode(slice)
    } else if (wire === 1) {
      pos += 8
    } else if (wire === 5) {
      pos += 4
    } else {
      break
    }
  }
  return frame
}


/** @param {FeishuMention} mention */
function mentionOpenId(mention) {
  return typeof mention.id === 'string' ? mention.id : (mention.id?.open_id ?? null)
}

/**
 * The message's text with each `@_user_N` placeholder written as the person's `@name`.
 * @param {string} messageType @param {string} contentJson @param {FeishuMention[] | undefined} mentions
 */
function extractMessageText(messageType, contentJson, mentions) {
  /** @param {string} text */
  const named = (text) =>
    text.replace(/@_user_\d+/g, (key) => {
      const mention = (mentions ?? []).find((item) => item.key === key)
      return mention?.name ? `@${mention.name}` : key
    })
  try {
    const parsed = /** @type {Record<string, unknown>} */ (JSON.parse(contentJson))
    if (messageType === 'text' && typeof parsed.text === 'string') {
      return named(parsed.text).trim()
    }
    if (messageType === 'post') {
      /** @type {string[]} */
      const lines = []
      if (typeof parsed.title === 'string' && parsed.title.trim()) lines.push(parsed.title.trim())
      const rows = Array.isArray(parsed.content) ? parsed.content : []
      for (const row of rows) {
        if (!Array.isArray(row)) continue
        /** @type {string[]} */
        const parts = []
        for (const node of row) {
          if (typeof node !== 'object' || node === null) continue
          if (node.tag === 'at' && typeof node.user_name === 'string') parts.push(`@${node.user_name}`)
          else if (typeof node.text === 'string') parts.push(node.text)
        }
        const line = named(parts.join('')).trim()
        if (line) lines.push(line)
      }
      return lines.join('\n').trim()
    }
  } catch {
    // Ignore malformed content payloads.
  }
  return ''
}

/**
 * A control command that only reaches the bot with a mention in front of it, as the bare command.
 * @param {string} text @param {string | null} botName
 */
function commandAfterMention(text, botName) {
  if (!botName) return text
  const prefix = `@${botName}`
  if (!text.startsWith(prefix)) return text
  const rest = text.slice(prefix.length).trim()
  return CONTROL_COMMAND.test(rest) ? rest : text
}

/**
 * Whether a character only continues the one before it: a joiner, a variation selector, a skin
 * tone, a combining mark or a tag. Spelled out because the sandbox has no `Intl.Segmenter`.
 * @param {number} code
 */
function continuesCharacter(code) {
  return (
    code === 0x200d ||
    (code >= 0xfe00 && code <= 0xfe0f) ||
    (code >= 0x1f3fb && code <= 0x1f3ff) ||
    (code >= 0x0300 && code <= 0x036f) ||
    (code >= 0x20d0 && code <= 0x20ff) ||
    (code >= 0xe0020 && code <= 0xe007f)
  )
}

/** @param {string} text @param {number} at */
function splitsSurrogatePair(text, at) {
  const before = text.charCodeAt(at - 1)
  const after = text.charCodeAt(at)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

/** Whether a cut at `at` would go through an emoji. @param {string} text @param {number} at */
function splitsEmoji(text, at) {
  if (splitsSurrogatePair(text, at)) return true
  if (text.charCodeAt(at - 1) === 0x200d) return true
  const next = text.codePointAt(at) ?? 0
  if (continuesCharacter(next)) return true
  if (next < 0x1f1e6 || next > 0x1f1ff) return false
  // Two regional indicators make a flag, so a cut may only follow an even number of them.
  let indicators = 0
  for (let i = at - 2; i >= 0; i -= 2) {
    const code = text.codePointAt(i) ?? 0
    if (code < 0x1f1e6 || code > 0x1f1ff) break
    indicators++
  }
  return indicators % 2 === 1
}

/**
 * The last place at or before `max` to cut a longer text without splitting an emoji. A sequence
 * that does not fit by itself is cut between its code points. Always more than 0.
 * @param {string} text @param {number} max
 */
function hardCut(text, max) {
  let cut = max
  while (cut > 0 && splitsEmoji(text, cut)) cut--
  if (cut > 0) return cut
  return splitsSurrogatePair(text, max) ? max - 1 : max
}

/**
 * Where to cut a text longer than `max`: after a blank line, else after a line, else anywhere. The
 * newline stays with the part before it, so the parts join back into the text.
 * @param {string} text @param {number} max
 */
function cutPoint(text, max) {
  const paragraph = text.lastIndexOf('\n\n', max - 2) + 2
  if (paragraph >= max * 0.4) return paragraph
  const line = text.lastIndexOf('\n', max - 1) + 1
  if (line >= max * 0.4) return line
  return hardCut(text, max)
}

/** Drops parts of only whitespace, which the platform refuses. @param {string[]} chunks */
function sendable(chunks) {
  const parts = chunks.filter((chunk) => chunk.trim() !== '')
  return parts.length > 0 ? parts : ['']
}

/** @param {string} text @param {number} maxChars */
function splitChunks(text, maxChars) {
  if (text.length <= maxChars) return [text]
  /** @type {string[]} */
  const chunks = []
  let rest = text
  while (rest.length > maxChars) {
    const cut = cutPoint(rest, maxChars)
    chunks.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  chunks.push(rest)
  return sendable(chunks)
}

/** @param {unknown} error */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/** @param {string} body */
function parseJson(body) {
  try {
    return /** @type {Record<string, any>} */ (JSON.parse(body))
  } catch {
    return /** @type {Record<string, any>} */ ({})
  }
}

/** @type {Map<string, Connection>} Running connections by id, one per Bot's own Feishu or Lark app. */
const connections = new Map()
/** @type {Map<string, string>} socket id to connection id */
const socketOwners = new Map()
let generation = 0

/** @param {string} connectionId */
async function readCredentials(connectionId) {
  const creds = await kettu.call('bots.credentials', { channel: CHANNEL, connection: connectionId })
  const domain = (creds.domain ?? '').trim() === 'lark' ? 'lark' : 'feishu'
  return {
    origin: OPEN_ORIGIN[domain],
    regionLabel: domain === 'lark' ? 'Lark' : 'Feishu',
    appId: (creds.appId ?? '').trim(),
    appSecret: (creds.appSecret ?? '').trim(),
  }
}

/** @param {string} origin @param {string} appId @param {string} appSecret */
async function fetchTenantToken(origin, appId, appSecret) {
  const res = await kettu.call('network.fetch', `${origin}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    timeoutMs: 10_000,
  })
  const json = parseJson(res.body)
  if (res.status < 200 || res.status >= 300 || json.code !== 0 || typeof json.tenant_access_token !== 'string') {
    throw new Error(json.msg ?? `Feishu auth failed (HTTP ${res.status})`)
  }
  return { value: json.tenant_access_token, expiresAt: Date.now() + (Number(json.expire) || 7200) * 1000 }
}

/**
 * The app's bot: its name, and its open id that marks mentions of it.
 * @param {string} origin @param {string} token
 */
async function fetchBotInfo(origin, token) {
  const res = await kettu.call('network.fetch', `${origin}/open-apis/bot/v3/info`, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
    timeoutMs: 10_000,
  })
  const json = parseJson(res.body)
  const bot = json.bot ?? json.data?.bot
  if (res.status < 200 || res.status >= 300 || json.code !== 0 || !bot) {
    throw new Error(json.msg ?? `Feishu bot info failed (HTTP ${res.status})`)
  }
  return {
    name: typeof bot.app_name === 'string' && bot.app_name.trim() ? bot.app_name.trim() : null,
    openId: typeof bot.open_id === 'string' ? bot.open_id : null,
  }
}

/**
 * Whether this Kettu sorts out bots' messages itself. An older one answers everyone who is not the
 * owner, another bot too, so two bots there could answer each other without end.
 * @param {string} connectionId
 */
async function hostKnowsRoles(connectionId) {
  try {
    const answer = await kettu.call('bots.list', { channel: CHANNEL, connection: connectionId })
    return answer.roles === true
  } catch {
    return false
  }
}

/** @param {Connection} conn */
async function tenantToken(conn) {
  if (conn.token && Date.now() < conn.token.expiresAt - 60_000) return conn.token.value
  conn.token = await fetchTenantToken(conn.origin, conn.appId, conn.appSecret)
  return conn.token.value
}

/** @param {Connection} conn */
function identityOf(conn) {
  return { id: conn.appId, label: conn.appName ?? conn.appId }
}

/**
 * @param {string} connectionId
 * @param {import('../../types/index').BotChannelConnectionState} state
 * @param {string | null} [detail]
 * @param {{ id: string; label: string }} [identity]
 */
async function reportStatus(connectionId, state, detail = null, identity) {
  try {
    await kettu.call('bots.channelStatus', {
      channel: CHANNEL,
      connection: connectionId,
      state,
      detail,
      ...(identity ? { identity } : {}),
    })
  } catch (error) {
    console.warn(`Could not report Feishu status: ${errorMessage(error)}`)
  }
}

/** @param {Connection} conn */
function clearTimers(conn) {
  if (conn.pingTimer !== null) {
    clearTimeout(conn.pingTimer)
    conn.pingTimer = null
  }
  if (conn.reconnectTimer !== null) {
    clearTimeout(conn.reconnectTimer)
    conn.reconnectTimer = null
  }
}

/** @param {Connection} conn */
async function closeSocket(conn) {
  const id = conn.socketId
  conn.socketId = null
  conn.connected = false
  if (!id) return
  socketOwners.delete(id)
  await kettu.call('network.ws.close', { id, code: 1000 }).catch(() => {})
}

/** @param {Connection} conn @param {number} gen */
function isCurrent(conn, gen) {
  return connections.get(conn.id) === conn && conn.gen === gen
}

/** @param {string} socketId */
function connectionOfSocket(socketId) {
  const id = socketOwners.get(socketId)
  const conn = id ? connections.get(id) : undefined
  return conn && conn.socketId === socketId ? conn : null
}

/** @param {Connection} conn @param {number} gen */
function schedulePing(conn, gen) {
  if (conn.pingTimer !== null) clearTimeout(conn.pingTimer)
  conn.pingTimer = setTimeout(() => {
    conn.pingTimer = null
    if (!isCurrent(conn, gen) || !conn.socketId) return
    const frame = encodeFrame({
      seqId: conn.seq++,
      logId: 0n,
      service: conn.serviceId,
      method: 0,
      headers: [{ key: 'type', value: 'ping' }],
    })
    void kettu
      .call('network.ws.send', { id: conn.socketId, data: base64Encode(frame), encoding: 'base64' })
      .catch(() => {})
    schedulePing(conn, gen)
  }, conn.pingIntervalMs)
}

/** @param {Connection} conn @param {number} gen @param {string} detail */
function scheduleReconnect(conn, gen, detail) {
  clearTimers(conn)
  void reportStatus(conn.id, 'reconnecting', detail)
  const delay = conn.retryDelayMs
  conn.retryDelayMs = Math.min(RETRY_MAX_MS, conn.retryDelayMs * 2)
  conn.reconnectTimer = setTimeout(() => {
    conn.reconnectTimer = null
    if (isCurrent(conn, gen)) void connect(conn, gen)
  }, delay)
}

/** @param {Connection} conn @param {number} gen */
async function connect(conn, gen) {
  if (!isCurrent(conn, gen)) return
  await closeSocket(conn)
  clearTimers(conn)
  try {
    if (conn.appName === null || conn.botOpenId === null) {
      const bot = await fetchBotInfo(conn.origin, await tenantToken(conn))
      conn.appName = bot.name
      conn.botOpenId = bot.openId
    }
    conn.knowsRoles = await hostKnowsRoles(conn.id)
    const res = await kettu.call('network.fetch', `${conn.origin}/callback/ws/endpoint`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ AppID: conn.appId, AppSecret: conn.appSecret }),
      timeoutMs: 12_000,
    })
    const json = parseJson(res.body)
    if (res.status < 200 || res.status >= 300 || json.code !== 0 || typeof json.data?.URL !== 'string') {
      throw new Error(json.msg ?? `Feishu WS endpoint error (HTTP ${res.status})`)
    }
    if (!isCurrent(conn, gen)) return

    const wsUrl = json.data.URL
    conn.serviceId = Number(queryParam(wsUrl, 'service_id') ?? '0') || 0
    conn.pingIntervalMs = Math.max(15, Number(json.data.ClientConfig?.PingInterval) || 120) * 1000

    const opened = await kettu.call('network.ws.open', { url: wsUrl })
    if (!isCurrent(conn, gen)) {
      await kettu.call('network.ws.close', { id: opened.id, code: 1000 }).catch(() => {})
      return
    }
    conn.socketId = opened.id
    socketOwners.set(opened.id, conn.id)
  } catch (error) {
    if (!isCurrent(conn, gen)) return
    const msg = errorMessage(error)
    console.warn(`Feishu connect failed: ${msg}`)
    scheduleReconnect(conn, gen, msg)
  }
}

/** @param {Connection} conn @param {string} path */
async function openGet(conn, path) {
  const res = await kettu.call('network.fetch', `${conn.origin}${path}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${await tenantToken(conn)}` },
    timeoutMs: 10_000,
  })
  const json = parseJson(res.body)
  return res.status >= 200 && res.status < 300 && json.code === 0 ? json.data ?? {} : null
}

/**
 * A person's display name: from the contact directory, else the chat's member list, else a short
 * form of the id when the app may read neither.
 * @param {Connection} conn @param {string} openId @param {string} chatId
 */
async function nameOf(conn, openId, chatId) {
  const cached = conn.names.get(openId)
  if (cached && Date.now() - cached.at < NAME_TTL_MS) return cached.label
  /** @param {string} label */
  const keep = (label) => {
    conn.names.set(openId, { label, at: Date.now() })
    return label
  }
  try {
    const data = await openGet(conn, `/open-apis/contact/v3/users/${encodeURIComponent(openId)}?user_id_type=open_id`)
    const name = data?.user?.name
    if (typeof name === 'string' && name.trim()) return keep(name.trim())
  } catch {
    // Falls through to the member list.
  }
  try {
    let pageToken = ''
    for (let page = 0; page < 3; page++) {
      const query = `member_id_type=open_id&page_size=100${pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ''}`
      const data = await openGet(conn, `/open-apis/im/v1/chats/${encodeURIComponent(chatId)}/members?${query}`)
      if (!data) break
      for (const item of Array.isArray(data.items) ? data.items : []) {
        if (typeof item?.member_id === 'string' && typeof item.name === 'string' && item.name.trim()) {
          conn.names.set(item.member_id, { label: item.name.trim(), at: Date.now() })
        }
      }
      const found = conn.names.get(openId)
      if (found) return found.label
      if (!data.has_more || typeof data.page_token !== 'string') break
      pageToken = data.page_token
    }
  } catch {
    // Falls through to the id.
  }
  return openId.slice(0, 12)
}

/**
 * A group's name, and whether it is a topic group, where every message belongs to a topic: one made
 * as a topic group or switched to topics. In any other group a topic is a reply thread.
 * @param {Connection} conn @param {string} chatId
 * @returns {Promise<ChatInfo>}
 */
async function chatInfoOf(conn, chatId) {
  const cached = conn.chats.get(chatId)
  if (cached && Date.now() - cached.at < CHAT_TTL_MS) return cached
  /** @type {ChatInfo} */
  let info = cached ?? { title: null, topics: false }
  try {
    const data = await openGet(conn, `/open-apis/im/v1/chats/${encodeURIComponent(chatId)}`)
    // Without the permission to read groups, what was known stays.
    if (data) {
      info = {
        title: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : null,
        topics: data.chat_mode === 'topic' || data.group_message_type === 'thread',
      }
    }
  } catch {
    return info
  }
  conn.chats.set(chatId, { ...info, at: Date.now() })
  return info
}

/**
 * The sender's role. A self-built app runs only in the company that made it, so the company an event
 * is delivered for is the app's own; the sender's may be another in a group shared outside.
 * @param {FeishuReceiveEvent} envelope
 */
function roleOf(envelope) {
  const own = envelope.header?.tenant_key
  return own && envelope.event?.sender?.tenant_key === own ? 'same-company' : 'external'
}

/**
 * The message this one replies to, when someone other than the sender and this app wrote it.
 * @param {Connection} conn @param {string} parentId @param {string} senderOpenId @param {string} chatId
 */
async function quotedOf(conn, parentId, senderOpenId, chatId) {
  try {
    const data = await openGet(conn, `/open-apis/im/v1/messages/${encodeURIComponent(parentId)}`)
    const item = Array.isArray(data?.items) ? data.items[0] : null
    if (!item || typeof item.body?.content !== 'string') return null
    const author = item.sender ?? {}
    if (typeof author.id !== 'string' || author.id === senderOpenId) return null
    let authorLabel
    if (author.sender_type === 'app') {
      if (author.id === conn.appId) return null
      authorLabel = author.id
    } else {
      authorLabel = await nameOf(conn, author.id, chatId)
    }
    const text = extractMessageText(item.msg_type ?? 'text', item.body.content, item.mentions)
    return text ? { authorLabel, text } : null
  } catch {
    return null
  }
}

/**
 * The resources a message brings: an image message's image, a file message's file and the images
 * of a rich text message.
 * @param {string} messageType @param {string} contentJson
 * @returns {{ key: string; type: 'image' | 'file'; name: string | null }[]}
 */
function resourcesOf(messageType, contentJson) {
  const content = parseJson(contentJson)
  if (messageType === 'image' && typeof content.image_key === 'string') {
    return [{ key: content.image_key, type: 'image', name: null }]
  }
  if (messageType === 'file' && typeof content.file_key === 'string') {
    const name = typeof content.file_name === 'string' && content.file_name ? content.file_name : null
    return [{ key: content.file_key, type: 'file', name }]
  }
  if (messageType !== 'post' || !Array.isArray(content.content)) return []
  /** @type {{ key: string; type: 'image'; name: null }[]} */
  const images = []
  for (const row of content.content) {
    if (!Array.isArray(row)) continue
    for (const node of row) {
      if (node?.tag === 'img' && typeof node.image_key === 'string') {
        images.push({ key: node.image_key, type: 'image', name: null })
      }
    }
  }
  return images
}

/** @param {string} contentType */
function imageExtension(contentType) {
  const sub = /^image\/([a-z0-9.+-]+)/i.exec(contentType)?.[1]?.toLowerCase()
  if (!sub) return ''
  return sub === 'jpeg' ? '.jpg' : sub === 'svg+xml' ? '.svg' : `.${sub}`
}

/**
 * What a message brings to hand to Kettu, each file up to 10 MB: Kettu holds the bytes and the
 * plugin passes on their handles.
 * @param {Connection} conn @param {string} messageId @param {string} messageType @param {string} contentJson
 * @returns {Promise<{ name: string; handle: string }[]>}
 */
async function filesOf(conn, messageId, messageType, contentJson) {
  /** @type {{ name: string; handle: string }[]} */
  const files = []
  for (const item of resourcesOf(messageType, contentJson).slice(0, MAX_FILES)) {
    try {
      const res = await kettu.call(
        'network.download',
        `${conn.origin}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(item.key)}?type=${item.type}`,
        { headers: { authorization: `Bearer ${await tenantToken(conn)}` }, timeoutMs: DOWNLOAD_TIMEOUT_MS },
      )
      if (!res.file) continue
      const name = item.name ?? `${item.key}${imageExtension(res.headers['content-type'] ?? '')}`
      files.push({ name, handle: res.file.handle })
    } catch (error) {
      console.warn(`Could not read a Feishu ${item.type}: ${errorMessage(error)}`)
    }
  }
  return files
}

/** @param {Connection} conn @param {FeishuReceiveEvent} envelope */
async function handleReceiveEvent(conn, envelope) {
  if (envelope.header?.event_type !== 'im.message.receive_v1') return
  const msg = envelope.event?.message
  const sender = envelope.event?.sender
  const senderOpenId = sender?.sender_id?.open_id
  if (!msg?.chat_id || !msg.message_id || !senderOpenId) return
  if (senderOpenId === conn.botOpenId) return
  const fromBot = sender?.sender_type === 'app' || sender?.sender_type === 'bot'
  if (fromBot && !conn.knowsRoles) return

  const isDirect = msg.chat_type === 'p2p'
  const isGroup = msg.chat_type === 'group'
  if (!isDirect && !isGroup) return

  const messageType = msg.message_type ?? 'text'
  const content = msg.content ?? '{}'
  let text = extractMessageText(messageType, content, msg.mentions)

  if (isGroup) {
    const mentions = msg.mentions ?? []
    // Without the bot's open id, any mention counts, as an app only gets group messages that mention it.
    const mentioned = conn.botOpenId
      ? mentions.some((mention) => mentionOpenId(mention) === conn.botOpenId)
      : mentions.length > 0
    if (!mentioned && !CONTROL_COMMAND.test(text)) return
    const botMention = mentions.find((mention) => mentionOpenId(mention) === conn.botOpenId)
    text = commandAfterMention(text, botMention?.name ?? conn.appName)
  }

  // Kettu drops a bot's message, so its files, its name and what it quotes are not worth fetching.
  const files = fromBot ? [] : await filesOf(conn, msg.message_id, messageType, content)
  if (!text && files.length === 0) return

  if (isGroup && msg.thread_id) await rememberThread(conn.id, msg.thread_id, msg.message_id)
  const chat = isGroup ? await chatInfoOf(conn, msg.chat_id) : null
  const eventId = envelope.header.event_id ?? msg.message_id
  await kettu.call('bots.inbound', {
    channel: CHANNEL,
    connection: conn.id,
    dedupId: `feishu:${eventId}`,
    chatId: msg.chat_id,
    threadId: isGroup && msg.thread_id ? msg.thread_id : null,
    messageId: msg.message_id,
    senderId: senderOpenId,
    senderLabel: fromBot ? senderOpenId.slice(0, 12) : await nameOf(conn, senderOpenId, msg.chat_id),
    isDirect,
    text,
    chatTitle: chat?.title ?? null,
    quoted: msg.parent_id && !fromBot ? await quotedOf(conn, msg.parent_id, senderOpenId, msg.chat_id) : null,
    role: roleOf(envelope),
    ...(chat?.topics && msg.thread_id ? { key: msg.thread_id } : {}),
    ...(fromBot ? { fromBot: true } : {}),
    ...(files.length > 0 ? { files } : {}),
  })
}

kettu.on('network.ws.open', async ({ id }) => {
  const conn = connectionOfSocket(id)
  if (!conn) return
  conn.connected = true
  conn.retryDelayMs = RETRY_MIN_MS
  await reportStatus(conn.id, 'connected', `${conn.regionLabel} WS`, identityOf(conn))
  schedulePing(conn, conn.gen)
})

kettu.on('network.ws.message', async ({ id, data, encoding }) => {
  const conn = connectionOfSocket(id)
  if (!conn) return
  try {
    const bytes = encoding === 'base64' ? base64Decode(data) : utf8Encode(data)
    const frame = decodeFrame(bytes)
    if (frame.method === 0) return

    let frameType = ''
    for (const h of frame.headers) {
      if (h.key === 'type') {
        frameType = h.value
        break
      }
    }
    if (frame.method === 1 && frameType === 'event' && frame.payload) {
      const ackFrame = encodeFrame({
        ...frame,
        payload: utf8Encode(JSON.stringify({ code: 200 })),
      })
      await kettu
        .call('network.ws.send', { id, data: base64Encode(ackFrame), encoding: 'base64' })
        .catch(() => {})

      const parsed = /** @type {FeishuReceiveEvent} */ (JSON.parse(utf8Decode(frame.payload)))
      await handleReceiveEvent(conn, parsed)
    }
  } catch (error) {
    console.warn(`Feishu event not delivered: ${errorMessage(error)}`)
  }
})

kettu.on('network.ws.close', ({ id, reason }) => {
  const conn = connectionOfSocket(id)
  socketOwners.delete(id)
  if (!conn) return
  conn.socketId = null
  conn.connected = false
  clearTimers(conn)
  scheduleReconnect(conn, conn.gen, reason || 'Connection closed')
})

kettu.on('network.ws.error', ({ id, message }) => {
  if (!connectionOfSocket(id)) return
  console.warn(`Feishu WS error: ${message}`)
})

/** @param {string} connectionId */
async function stopConnection(connectionId) {
  const conn = connections.get(connectionId)
  if (!conn) return
  connections.delete(connectionId)
  clearTimers(conn)
  await closeSocket(conn)
}

kettu.on('botChannel.start', async ({ channel, connection }) => {
  if (channel !== CHANNEL) return
  if (!connection) {
    console.warn('Feishu channel started without a connection; this Kettu is too old for the plugin')
    return
  }
  await stopConnection(connection.id)
  const creds = await readCredentials(connection.id)
  if (!creds.appId || !creds.appSecret) {
    await reportStatus(connection.id, 'error', 'Missing Feishu App ID or App Secret')
    return
  }
  /** @type {Connection} */
  const conn = {
    id: connection.id,
    gen: ++generation,
    ...creds,
    appName: null,
    botOpenId: null,
    socketId: null,
    connected: false,
    pingTimer: null,
    reconnectTimer: null,
    pingIntervalMs: 120_000,
    retryDelayMs: RETRY_MIN_MS,
    serviceId: 0,
    seq: 1n,
    token: null,
    names: new Map(),
    chats: new Map(),
    knowsRoles: false,
  }
  connections.set(conn.id, conn)
  await reportStatus(conn.id, 'connecting', null)
  await connect(conn, conn.gen)
})

kettu.on('botChannel.stop', async ({ channel, connection }) => {
  if (channel !== CHANNEL || !connection) return
  await stopConnection(connection)
  await reportStatus(connection, 'off', null)
})

kettu.on('botChannel.test', async ({ channel, connection }) => {
  if (channel !== CHANNEL) return undefined
  if (!connection) return { ok: false, error: 'Update Kettu to connect a Feishu app to a Bot.' }
  const { origin, appId, appSecret } = await readCredentials(connection.id)
  if (!appId || !appSecret) return { ok: false, error: 'Missing Feishu App ID or App Secret.' }
  try {
    const token = await fetchTenantToken(origin, appId, appSecret)
    let bot
    try {
      bot = await fetchBotInfo(origin, token.value)
    } catch (error) {
      return { ok: false, error: `Turn on the app's bot capability first. ${errorMessage(error)}` }
    }
    return { ok: true, identity: { id: appId, label: bot.name ?? appId } }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
})

/**
 * What a reply is sent with: the running connection, else the connection's kept credentials.
 * @param {string} connectionId
 */
async function senderFor(connectionId) {
  const conn = connections.get(connectionId)
  if (conn) return { origin: conn.origin, token: await tenantToken(conn) }
  const { origin, appId, appSecret } = await readCredentials(connectionId)
  if (!appId || !appSecret) throw new Error('Missing Feishu App ID or App Secret')
  return { origin, token: (await fetchTenantToken(origin, appId, appSecret)).value }
}

/** @param {string} origin @param {string} token @param {string} url @param {Record<string, unknown>} body */
async function postOpen(origin, token, url, body) {
  const res = await kettu.call('network.fetch', `${origin}${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    timeoutMs: 15_000,
  })
  const json = parseJson(res.body)
  const limited = res.status === 429 || RATE_LIMIT_CODES.includes(json.code)
  const pauseMs = limited ? Math.max(1, Number(res.headers['x-ogw-ratelimit-reset']) || 0) * 1000 : 0
  return { status: res.status, code: json.code, msg: json.msg, messageId: json.data?.message_id, limited, pauseMs }
}

/** Feishu refused a message; `limited` when only for now. */
class MessageRefused extends Error {
  /** @param {Awaited<ReturnType<typeof postOpen>>} sent */
  constructor(sent) {
    const reason = typeof sent.msg === 'string' && sent.msg ? `: ${sent.msg}` : ''
    super(`Feishu answered ${sent.code ?? 'no code'} (HTTP ${sent.status})${reason}`)
    this.limited = sent.limited
  }
}

/** @param {{ status: number; code: unknown }} sent */
function succeeded(sent) {
  return sent.status >= 200 && sent.status < 300 && sent.code === 0
}

/** Feishu answered an upload and does not take the file. */
class UploadRefused extends Error {}

/**
 * Uploads a file for a message and gives its key; throws with Feishu's reason.
 * @param {string} origin @param {string} token @param {'image' | 'file'} kind @param {OutboundFile} file
 * @returns {Promise<string>}
 */
async function uploadFile(origin, token, kind, file) {
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? ''
  const res = await kettu.call('network.upload', {
    url: `${origin}/open-apis/im/v1/${kind}s`,
    headers: { authorization: `Bearer ${token}` },
    timeoutMs: UPLOAD_TIMEOUT_MS,
    file: { handle: file.handle, field: kind },
    fields:
      kind === 'image'
        ? { image_type: 'message' }
        : { file_type: FILE_TYPES.get(extension) ?? 'stream', file_name: file.name },
  })
  const json = parseJson(res.body)
  const key = json.data?.[`${kind}_key`]
  if (typeof key !== 'string') throw new UploadRefused(json.msg ?? `Feishu upload failed (HTTP ${res.status})`)
  return key
}

/**
 * The message that carries a file: an image shown in place, or a file. An image Feishu does not take
 * as one, such as an SVG, goes as a file.
 * @param {string} origin @param {string} token @param {OutboundFile} file
 */
async function fileMessage(origin, token, file) {
  if (file.kind === 'image') {
    try {
      return { type: 'image', content: { image_key: await uploadFile(origin, token, 'image', file) } }
    } catch (error) {
      if (!(error instanceof UploadRefused)) throw error
      console.warn(`Feishu does not take ${file.name} as an image: ${error.message}`)
    }
  }
  return { type: 'file', content: { file_key: await uploadFile(origin, token, 'file', file) } }
}

/** The line that tells the chat which files are missing. @param {string[]} names */
async function unsentLine(names) {
  const locale = await kettu.call('app.locale').catch(() => 'en')
  return locale.toLowerCase().startsWith('zh')
    ? `这些文件没能发出去：${names.join('、')}`
    : `Could not be sent: ${names.join(', ')}`
}

kettu.on('botChannel.reply', async (event) => {
  if (event.channel !== CHANNEL) return
  if (!event.connection) throw new Error('No Feishu connection to reply on')
  const { origin, token } = await senderFor(event.connection)
  const messageId = typeof event.messageId === 'string' && event.messageId ? event.messageId : null
  const inThread = Boolean(event.threadId)

  if (event.payload.status === 'accepted' && messageId) {
    const reacted = await postOpen(
      origin,
      token,
      `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reactions`,
      { reaction_type: { emoji_type: ACK_EMOJI } },
    ).catch(() => null)
    if (reacted && succeeded(reacted)) return
  }

  await deliver(origin, token, event, messageId, inThread, event.payload.status)
})

/** @param {string} connectionId @returns {Promise<Record<string, string>>} thread id to a message in it */
async function threadsOf(connectionId) {
  const kept = await kettu.call('storage.get', `threads:${connectionId}`).catch(() => null)
  return kept && typeof kept === 'object' ? /** @type {Record<string, string>} */ (kept) : {}
}

/**
 * Keeps a message of a thread: Feishu takes a new one there only as a reply to one in it.
 * @param {string} connectionId @param {string} threadId @param {string} messageId
 */
async function rememberThread(connectionId, threadId, messageId) {
  const { [threadId]: _, ...others } = await threadsOf(connectionId)
  const entries = [...Object.entries(others), [threadId, messageId]].slice(-MAX_THREADS)
  await kettu.call('storage.set', `threads:${connectionId}`, Object.fromEntries(entries)).catch(() => {})
}

kettu.on('botChannel.send', async (event) => {
  if (event.channel !== CHANNEL) return undefined
  if (!event.connection) return { ok: false, error: 'No Feishu connection to send on' }
  try {
    const { origin, token } = await senderFor(event.connection)
    // A thread nothing was heard from gets the message in its chat.
    const inside = event.threadId ? ((await threadsOf(event.connection))[event.threadId] ?? null) : null
    return { ok: true, messageId: await deliver(origin, token, event, inside, inside !== null) }
  } catch (error) {
    const limited = error instanceof MessageRefused && error.limited
    return { ok: false, error: errorMessage(error), ...(limited ? { code: 'rate_limited' } : {}) }
  }
})

/**
 * Sends a message with its files to a chat and gives the id of its first part.
 * @param {string} origin @param {string} token
 * @param {Pick<import('../../types/index').BotChannelSendEvent, 'chatId' | 'payload'>} event
 * @param {string | null} messageId the message it answers @param {boolean} inThread
 * @param {import('../../types/index').BotChannelReplyEvent['payload']['status']} [status]
 */
async function deliver(origin, token, event, messageId, inThread, status) {
  /** @type {string | undefined} */
  let first

  /** @param {string} type @param {unknown} content @param {boolean} asReply */
  const postOnce = (type, content, asReply) =>
    messageId !== null && asReply
      ? postOpen(origin, token, `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`, {
          msg_type: type,
          content: JSON.stringify(content),
          reply_in_thread: inThread,
        })
      : postOpen(origin, token, '/open-apis/im/v1/messages?receive_id_type=chat_id', {
          receive_id: event.chatId,
          msg_type: type,
          content: JSON.stringify(content),
        })
  /** @param {string} type @param {unknown} content @param {boolean} asReply */
  const post = async (type, content, asReply) => {
    let sent = await postOnce(type, content, asReply)
    if (sent.limited && sent.pauseMs <= RATE_LIMIT_MAX_WAIT_MS) {
      await new Promise((resolve) => setTimeout(() => resolve(undefined), sent.pauseMs))
      sent = await postOnce(type, content, asReply)
    }
    if (succeeded(sent) && typeof sent.messageId === 'string') first ??= sent.messageId
    return sent
  }

  const template =
    status === 'failed'
      ? 'red'
      : status === 'waiting_user'
        ? 'orange'
        : status === 'done'
          ? 'green'
          : 'blue'
  const files = event.payload.files ?? []
  const { body, title, meta } = event.payload
  const hasText = Boolean(body || title || meta) || files.length === 0
  const chunks = hasText ? splitChunks(event.payload.body, MAX_CARD_CHARS) : []

  for (let i = 0; i < chunks.length; i++) {
    /** @type {Record<string, unknown>} */
    const card = {
      schema: '2.0',
      config: { wide_screen_mode: true },
      body: {
        elements: [
          { tag: 'markdown', content: chunks[i] },
          ...(i === chunks.length - 1 && event.payload.meta
            ? [{ tag: 'markdown', content: `*${event.payload.meta}*` }]
            : []),
        ],
      },
    }
    if (i === 0 && event.payload.title) {
      const title = event.payload.title
      const cut = title.length > MAX_TITLE_CHARS ? hardCut(title, MAX_TITLE_CHARS) : title.length
      card.header = {
        title: { tag: 'plain_text', content: title.slice(0, cut) },
        template,
      }
    }

    // The first part quotes the message; in a thread every part stays in it.
    const asReply = i === 0 || inThread
    const asCard = await post('interactive', card, asReply)
    if (succeeded(asCard)) continue
    if (asCard.limited) throw new MessageRefused(asCard)

    const text = `${i === 0 && event.payload.title ? `${event.payload.title}\n` : ''}${chunks[i]}${i === chunks.length - 1 && event.payload.meta ? `\n${event.payload.meta}` : ''}`
    const fallback = await post('text', { text }, asReply)
    if (!succeeded(fallback)) throw new MessageRefused(fallback)
  }

  /** @type {string[]} */
  const unsent = []
  for (const file of files) {
    try {
      const message = await fileMessage(origin, token, file)
      const sent = await post(message.type, message.content, true)
      if (!succeeded(sent)) throw new MessageRefused(sent)
    } catch (error) {
      console.warn(`Could not send ${file.name} to Feishu: ${errorMessage(error)}`)
      unsent.push(file.name)
    }
  }
  if (unsent.length === 0) return first
  const noted = await post('text', { text: await unsentLine(unsent) }, !hasText || inThread).catch(() => null)
  // With text the answer itself is there, so the reply did not fail.
  if (!hasText && !(noted && succeeded(noted))) throw new Error(`Could not send ${unsent.join(', ')}`)
  return first
}
