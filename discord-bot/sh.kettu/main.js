// @ts-check

const CHANNEL = 'discord'
const DISCORD_API = 'https://discord.com/api/v10'
const DEFAULT_GATEWAY = 'wss://gateway.discord.gg'
const USER_AGENT = 'DiscordBot (https://kettu.sh, 1.2.0)'

// Gateway Intents: GUILDS (1<<0) | GUILD_MESSAGES (1<<9) | DIRECT_MESSAGES (1<<12) | MESSAGE_CONTENT (1<<15)
const GATEWAY_INTENTS = (1 << 0) | (1 << 9) | (1 << 12) | (1 << 15)

// Discord 单条消息上限为 2000 字符，预留余量用于代码块围栏补全。
const DISCORD_MAX_CHARS = 1900
const MAX_FENCE_CHARS = 100
const RETRY_MIN_MS = 2_000
const RETRY_MAX_MS = 30_000
const RATE_LIMIT_MAX_WAIT_MS = 15_000
const CHANNEL_TTL_MS = 10 * 60_000

// Kettu 宿主对单个下载文件限制为 10 MB，单条消息最多携带 5 个文件。
const MAX_FILE_BYTES = 10 * 1024 * 1024
const MAX_FILES = 5
const DOWNLOAD_TIMEOUT_MS = 60_000
const UPLOAD_TIMEOUT_MS = 60_000

const ACK_REACTION = '👌'
const CONTROL_COMMAND = /^\/(?:pair|status|stop|new)(?:\s|$)/i
const THREAD_TYPES = new Set([10, 11, 12])
const ALLOWED_ATTACHMENT_PREFIXES = ['https://cdn.discordapp.com/', 'https://media.discordapp.net/']

// Gateway Opcodes
const OP_DISPATCH = 0
const OP_HEARTBEAT = 1
const OP_IDENTIFY = 2
const OP_RESUME = 6
const OP_RECONNECT = 7
const OP_INVALID_SESSION = 9
const OP_HELLO = 10
const OP_HEARTBEAT_ACK = 11

// 不可通过自动重连恢复的致命 Gateway 关闭码。
const FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014])
// 需要丢弃旧会话并重新 IDENTIFY 的关闭码。
const RESET_SESSION_CLOSE_CODES = new Set([4003, 4007, 4009])

/**
 * @typedef {{
 *   id: string
 *   username?: string
 *   discriminator?: string
 *   global_name?: string | null
 *   bot?: boolean
 *   system?: boolean
 * }} DiscordUser
 * @typedef {{
 *   nick?: string | null
 *   user?: DiscordUser
 * }} DiscordMember
 * @typedef {{
 *   id: string
 *   filename?: string
 *   size?: number
 *   url?: string
 *   proxy_url?: string
 * }} DiscordAttachment
 * @typedef {{
 *   id: string
 *   type?: number
 *   name?: string
 *   parent_id?: string | null
 *   guild_id?: string
 * }} DiscordChannel
 * @typedef {{
 *   id: string
 *   name?: string
 *   channels?: DiscordChannel[]
 *   threads?: DiscordChannel[]
 * }} DiscordGuild
 * @typedef {{
 *   id: string
 *   channel_id: string
 *   guild_id?: string
 *   type?: number
 *   author?: DiscordUser
 *   member?: DiscordMember
 *   webhook_id?: string
 *   content?: string
 *   mentions?: DiscordUser[]
 *   attachments?: DiscordAttachment[]
 *   referenced_message?: DiscordMessage | null
 * }} DiscordMessage
 * @typedef {{
 *   op: number
 *   d?: unknown
 *   s?: number | null
 *   t?: string | null
 * }} GatewayPayload
 * @typedef {{
 *   name: string | null
 *   type: number | null
 *   parentId: string | null
 *   guildId: string | null
 *   at: number
 * }} CachedChannel
 * @typedef {{
 *   id: string
 *   gen: number
 *   token: string
 *   botUserId: string | null
 *   botLabel: string | null
 *   gatewayUrl: string
 *   resumeGatewayUrl: string | null
 *   sessionId: string | null
 *   seq: number | null
 *   canResume: boolean
 *   resuming: boolean
 *   socketId: string | null
 *   connected: boolean
 *   heartbeatIntervalMs: number
 *   heartbeatAcked: boolean
 *   heartbeatTimer: number | null
 *   reconnectTimer: number | null
 *   retryDelayMs: number
 *   guilds: Map<string, string>
 *   channels: Map<string, CachedChannel>
 *   knowsRoles: boolean
 * }} Connection
 */

/** @type {Map<string, Connection>} 按连接 ID 索引的运行中连接，每个 Kettu Bot 对应独立 Discord 机器人。 */
const connections = new Map()
/** @type {Map<string, string>} WebSocket ID 到连接 ID 的反向映射。 */
const socketOwners = new Map()
let generation = 0

class DiscordError extends Error {
  /** @param {string} message @param {number} status @param {number} [code] @param {number} [retryAfterMs] */
  constructor(message, status, code = 0, retryAfterMs = 0) {
    super(message)
    this.status = status
    this.code = code
    this.retryAfterMs = retryAfterMs
  }
}

/** @param {unknown} error @param {string} [token] */
function errorMessage(error, token) {
  const raw = error instanceof Error ? error.message : String(error)
  return token ? raw.split(token).join('<token>') : raw
}

/** @param {string} text */
function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return {}
  }
}

/** @param {number} ms @returns {Promise<void>} */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(() => resolve(), ms))
}

/** @param {string} text */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** @param {DiscordUser} user */
function botIdentityLabel(user) {
  const username = user.username?.trim() || user.id
  if (user.discriminator && user.discriminator !== '0') return `${username}#${user.discriminator}`
  return `@${username}`
}

/** @param {DiscordUser} user @param {DiscordMember | undefined} [member] */
function displayName(user, member) {
  const nick = typeof member?.nick === 'string' ? member.nick.trim() : ''
  if (nick) return nick
  const globalName = typeof user.global_name === 'string' ? user.global_name.trim() : ''
  if (globalName) return globalName
  const username = typeof user.username === 'string' ? user.username.trim() : ''
  return username || user.id
}

/**
 * 规范化 Discord Gateway WebSocket 地址，附加 v10 JSON 编码参数（QuickJS 沙箱无全局 URL）。
 * @param {string} raw
 */
function buildGatewayUrl(raw) {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('wss://')) return `${DEFAULT_GATEWAY}/?v=10&encoding=json`
  const qIndex = trimmed.indexOf('?')
  const base = (qIndex >= 0 ? trimmed.slice(0, qIndex) : trimmed).replace(/\/+$/, '')
  return `${base}/?v=10&encoding=json`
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

/**
 * 检查回复片段中未闭合的三反引号代码块，并在跨片切分时自动闭合与续开。
 * @param {string} text @param {number} maxChars
 */
function splitChunks(text, maxChars) {
  if (text.length <= maxChars) return [text]
  /** @type {string[]} */
  const chunks = []
  let rest = text
  /** @type {string | null} */
  let openFence = null

  while (rest.length > 0) {
    const prefix = openFence !== null ? `${openFence}\n` : ''
    const budget = maxChars - prefix.length - 8
    if (prefix.length + rest.length <= maxChars) {
      chunks.push(`${prefix}${rest}`)
      break
    }
    const cut = cutPoint(rest, budget)
    const part = rest.slice(0, cut)
    rest = rest.slice(cut)

    let body = `${prefix}${part}`
    // 统计当前片段内的围栏开关状态，保证每一片 Markdown 代码块都合法闭合。
    const lines = body.split('\n')
    /** @type {string | null} */
    let fence = null
    for (const line of lines) {
      const m = /^```([a-zA-Z0-9_+-]*)\s*$/.exec(line.trim())
      if (m) fence = fence === null ? `\`\`\`${m[1]}` : null
    }
    if (fence !== null) {
      body = body.endsWith('\n') ? `${body}\`\`\`` : `${body}\n\`\`\``
      // 语言名过长时续开不带语言，避免前缀挤占整片长度。
      openFence = fence.length <= MAX_FENCE_CHARS ? fence : '```'
    } else {
      openFence = null
    }
    chunks.push(body)
  }
  return sendable(chunks)
}

/** @param {string} connectionId */
async function readToken(connectionId) {
  const creds = await kettu.call('bots.credentials', { channel: CHANNEL, connection: connectionId })
  return typeof creds.botToken === 'string' ? creds.botToken.trim() : ''
}

/**
 * Whether this Kettu sorts out bots' messages itself. An older one answers everyone who is not the
 * owner, another bot too, so two bots there would answer each other without end.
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

/** @param {string} token @returns {Record<string, string>} */
function authHeaders(token) {
  return { authorization: `Bot ${token}`, 'user-agent': USER_AGENT }
}

/**
 * @param {string} token
 * @param {string} method
 * @param {string} path
 * @param {Record<string, unknown> | null} [body]
 * @param {number} [timeoutMs]
 */
function discordRequest(token, method, path, body = null, timeoutMs = 15_000) {
  const headers = authHeaders(token)
  if (body !== null) headers['content-type'] = 'application/json'
  return discordAnswer(token, () =>
    kettu.call('network.fetch', `${DISCORD_API}${path}`, {
      method,
      headers,
      body: body === null ? undefined : JSON.stringify(body),
      timeoutMs,
    }),
  )
}

/**
 * Sends a message with one file attached.
 * @param {string} token @param {string} channelId
 * @param {import('../../types/index').BotOutboundFile} file @param {Record<string, unknown>} body
 */
function sendAttachment(token, channelId, file, body) {
  return discordAnswer(token, () =>
    kettu.call('network.upload', {
      url: `${DISCORD_API}/channels/${encodeURIComponent(channelId)}/messages`,
      headers: authHeaders(token),
      timeoutMs: UPLOAD_TIMEOUT_MS,
      file: { handle: file.handle, field: 'files[0]' },
      fields: { payload_json: JSON.stringify(body) },
    }),
  )
}

/**
 * 解析 Discord REST API 的应答，错误信息脱敏，遇 429 限速时退避重试一次。
 * @param {string} token
 * @param {() => Promise<import('../../types/index').FetchResponse>} send
 * @param {boolean} [allowRetry]
 * @returns {Promise<unknown>}
 */
async function discordAnswer(token, send, allowRetry = true) {
  /** @type {import('../../types/index').FetchResponse} */
  let response
  try {
    response = await send()
  } catch (error) {
    throw new DiscordError(errorMessage(error, token), 0)
  }

  if (response.status === 204) return null
  const parsed = parseJson(response.body)

  if (response.status === 429 && allowRetry) {
    const retrySec = Number(parsed.retry_after ?? response.headers['retry-after'] ?? 1)
    const waitMs = Math.max(250, Math.ceil(retrySec * 1000))
    // Asking again before Discord allows it only fails again.
    if (waitMs <= RATE_LIMIT_MAX_WAIT_MS) {
      await sleep(waitMs)
      return discordAnswer(token, send, false)
    }
  }

  if (response.status < 200 || response.status >= 300) {
    const detail =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim()
        : `Discord HTTP ${response.status}`
    const retryMs = typeof parsed.retry_after === 'number' ? Math.ceil(parsed.retry_after * 1000) : 0
    throw new DiscordError(detail, response.status, typeof parsed.code === 'number' ? parsed.code : 0, retryMs)
  }
  return parsed
}

/**
 * 探测 Bot 身份与可用 Gateway 地址，用于测试连接与首次建连。
 * @param {string} token
 */
async function probeBot(token) {
  const me = /** @type {DiscordUser | undefined} */ (await discordRequest(token, 'GET', '/users/@me', null, 10_000))
  if (!me || typeof me.id !== 'string' || !me.username) {
    throw new Error('Discord did not return a bot user')
  }
  if (me.bot === false) {
    throw new Error('This token does not belong to a Discord bot')
  }
  const gateway = /** @type {{ url?: string } | undefined} */ (
    await discordRequest(token, 'GET', '/gateway/bot', null, 10_000)
  )
  const gatewayUrl = typeof gateway?.url === 'string' && gateway.url.startsWith('wss://') ? gateway.url : DEFAULT_GATEWAY
  const label = botIdentityLabel(me)
  return {
    userId: me.id,
    label,
    gatewayUrl,
    identity: { id: me.id, label },
  }
}

/** @param {Connection} conn */
function identityOf(conn) {
  return conn.botUserId && conn.botLabel ? { id: conn.botUserId, label: conn.botLabel } : undefined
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
    console.warn(`Could not report Discord status: ${errorMessage(error)}`)
  }
}

/** @param {Connection} conn */
function clearTimers(conn) {
  if (conn.heartbeatTimer !== null) {
    clearTimeout(conn.heartbeatTimer)
    conn.heartbeatTimer = null
  }
  if (conn.reconnectTimer !== null) {
    clearTimeout(conn.reconnectTimer)
    conn.reconnectTimer = null
  }
}

/** @param {Connection} conn @param {number} [code] */
async function closeSocket(conn, code = 1000) {
  const id = conn.socketId
  conn.socketId = null
  conn.connected = false
  if (!id) return
  socketOwners.delete(id)
  await kettu.call('network.ws.close', { id, code }).catch(() => {})
}

/** @param {Connection} conn */
function resetSession(conn) {
  conn.sessionId = null
  conn.resumeGatewayUrl = null
  conn.seq = null
  conn.canResume = false
  conn.resuming = false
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

/** @param {Connection} conn @param {Record<string, unknown>} payload */
function sendGateway(conn, payload) {
  if (!conn.socketId) return Promise.resolve()
  return kettu
    .call('network.ws.send', {
      id: conn.socketId,
      data: JSON.stringify(payload),
      encoding: 'text',
    })
    .catch((error) => {
      console.warn(`Discord WS send failed: ${errorMessage(error, conn.token)}`)
    })
}

/** @param {Connection} conn @param {number} gen @param {number} delayMs */
function scheduleHeartbeat(conn, gen, delayMs) {
  if (conn.heartbeatTimer !== null) clearTimeout(conn.heartbeatTimer)
  conn.heartbeatTimer = setTimeout(() => {
    conn.heartbeatTimer = null
    if (!isCurrent(conn, gen) || !conn.socketId) return
    if (!conn.heartbeatAcked) {
      // 上一次心跳未收到 ACK，视为僵尸连接，主动关闭并尝试恢复重连。
      console.warn('Discord Gateway heartbeat timed out; reconnecting')
      void closeSocket(conn, 4000)
      scheduleReconnect(conn, gen, 'Gateway heartbeat timed out', true)
      return
    }
    conn.heartbeatAcked = false
    void sendGateway(conn, { op: OP_HEARTBEAT, d: conn.seq })
    scheduleHeartbeat(conn, gen, conn.heartbeatIntervalMs)
  }, delayMs)
}

/** @param {Connection} conn @param {number} gen @param {string} detail @param {boolean} [keepSession] @param {number} [fixedDelayMs] */
function scheduleReconnect(conn, gen, detail, keepSession = true, fixedDelayMs) {
  if (!isCurrent(conn, gen)) return
  clearTimers(conn)
  if (!keepSession) resetSession(conn)
  else conn.canResume = Boolean(conn.sessionId && conn.seq !== null)
  void reportStatus(conn.id, 'reconnecting', detail)
  const delay = fixedDelayMs ?? conn.retryDelayMs
  if (fixedDelayMs === undefined) {
    conn.retryDelayMs = Math.min(RETRY_MAX_MS, conn.retryDelayMs * 2)
  }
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
    if (!conn.botUserId || !conn.gatewayUrl) {
      const me = await probeBot(conn.token)
      if (!isCurrent(conn, gen)) return
      conn.botUserId = me.userId
      conn.botLabel = me.label
      conn.gatewayUrl = me.gatewayUrl
    }
    const targetBase = conn.canResume && conn.resumeGatewayUrl ? conn.resumeGatewayUrl : conn.gatewayUrl
    const wsUrl = buildGatewayUrl(targetBase)
    conn.knowsRoles = await hostKnowsRoles(conn.id)
    const opened = await kettu.call('network.ws.open', { url: wsUrl })
    if (!isCurrent(conn, gen)) {
      await kettu.call('network.ws.close', { id: opened.id, code: 1000 }).catch(() => {})
      return
    }
    conn.socketId = opened.id
    socketOwners.set(opened.id, conn.id)
  } catch (error) {
    if (!isCurrent(conn, gen)) return
    const msg = errorMessage(error, conn.token)
    const status = error instanceof DiscordError ? error.status : 0
    if (status === 401) {
      // 无效或已吊销的 Bot Token 不会自行恢复，停止无意义重连。
      connections.delete(conn.id)
      clearTimers(conn)
      await reportStatus(conn.id, 'error', msg)
      return
    }
    console.warn(`Discord connect failed: ${msg}`)
    scheduleReconnect(conn, gen, msg, false)
  }
}

/** @param {Connection} conn @param {DiscordChannel} ch @param {string | undefined} [guildId] */
function cacheChannel(conn, ch, guildId) {
  if (!ch || typeof ch.id !== 'string') return
  conn.channels.set(ch.id, {
    name: typeof ch.name === 'string' && ch.name.trim() ? ch.name.trim() : null,
    type: typeof ch.type === 'number' ? ch.type : null,
    parentId: typeof ch.parent_id === 'string' && ch.parent_id ? ch.parent_id : null,
    guildId: typeof ch.guild_id === 'string' ? ch.guild_id : (guildId ?? null),
    at: Date.now(),
  })
}

/** @param {Connection} conn @param {string} channelId */
async function resolveChannel(conn, channelId) {
  const cached = conn.channels.get(channelId)
  if (cached && Date.now() - cached.at < CHANNEL_TTL_MS) return cached
  try {
    const fetched = /** @type {DiscordChannel | null} */ (
      await discordRequest(conn.token, 'GET', `/channels/${encodeURIComponent(channelId)}`, null, 10_000)
    )
    if (fetched && typeof fetched.id === 'string') {
      cacheChannel(conn, fetched)
      return conn.channels.get(channelId) ?? null
    }
  } catch {
    // 无权读取频道元数据时静默降级。
  }
  return cached ?? null
}

/**
 * 将 Discord `<@id>` / `<@!id>` 提及替换为可读的 `@显示名`。
 * @param {string} text @param {DiscordUser[] | undefined} mentions
 */
function formatMentions(text, mentions) {
  if (!text || !Array.isArray(mentions) || mentions.length === 0) return text
  let out = text
  for (const user of mentions) {
    if (!user?.id) continue
    const label = `@${displayName(user)}`
    out = out.replace(new RegExp(`<@!?${escapeRegExp(user.id)}>`, 'g'), label)
  }
  return out
}

/**
 * 群聊中先 @ 机器人再跟控制命令（如 `@Dev /stop`）时剥离前导提及，确保 Kettu 识别为命令。
 * @param {string} text @param {string[]} botLabels
 */
function commandAfterMention(text, botLabels) {
  const trimmed = text.trim()
  if (CONTROL_COMMAND.test(trimmed)) return trimmed
  for (const label of botLabels) {
    const clean = label.replace(/^@/, '').trim()
    if (!clean) continue
    const match = new RegExp(`^@${escapeRegExp(clean)}[,:]?\\s+(.+)$`, 'i').exec(trimmed)
    if (match && CONTROL_COMMAND.test(match[1].trim())) return match[1].trim()
  }
  return trimmed
}

/** @param {Connection} conn @param {DiscordMessage} msg @param {string} rawText */
function addressedToBot(conn, msg, rawText) {
  if (conn.botUserId && Array.isArray(msg.mentions) && msg.mentions.some((u) => u.id === conn.botUserId)) {
    return true
  }
  if (conn.botUserId && msg.referenced_message?.author?.id === conn.botUserId) {
    return true
  }
  if (CONTROL_COMMAND.test(rawText)) return true
  if (conn.botUserId && new RegExp(`<@!?${escapeRegExp(conn.botUserId)}>`).test(rawText)) {
    return true
  }
  return false
}

/**
 * 提取用户所回复的他人消息作为参考资料（跳过自己和本 Bot 的消息）。
 * @param {Connection} conn @param {DiscordMessage} msg
 */
function quotedOf(conn, msg) {
  const ref = msg.referenced_message
  if (!ref || !ref.author) return null
  if (ref.author.id === msg.author?.id || (conn.botUserId && ref.author.id === conn.botUserId)) return null
  const text = formatMentions((ref.content ?? '').trim(), ref.mentions).trim()
  if (!text) return null
  return { authorLabel: displayName(ref.author, ref.member), text }
}

/** @param {string} url */
function isAllowedAttachmentUrl(url) {
  return ALLOWED_ATTACHMENT_PREFIXES.some((prefix) => url.startsWith(prefix))
}

/**
 * 下载消息附带的文件与图片（单文件上限 10 MB，最多 5 个），由 Kettu 宿主托管句柄。
 * @param {DiscordMessage} msg
 * @returns {Promise<{ name: string; handle: string }[]>}
 */
async function filesOf(msg) {
  const attachments = Array.isArray(msg.attachments) ? msg.attachments : []
  /** @type {{ name: string; handle: string }[]} */
  const files = []
  for (const att of attachments) {
    if (files.length >= MAX_FILES) break
    if (typeof att.size === 'number' && att.size > MAX_FILE_BYTES) continue
    const url =
      typeof att.url === 'string' && isAllowedAttachmentUrl(att.url)
        ? att.url
        : typeof att.proxy_url === 'string' && isAllowedAttachmentUrl(att.proxy_url)
          ? att.proxy_url
          : null
    if (!url) continue
    try {
      const res = await kettu.call('network.download', url, { timeoutMs: DOWNLOAD_TIMEOUT_MS })
      if (res.file) {
        files.push({
          name: att.filename?.trim() || `attachment-${att.id}`,
          handle: res.file.handle,
        })
      }
    } catch (error) {
      console.warn(`Could not read a Discord attachment: ${errorMessage(error)}`)
    }
  }
  return files
}

/** @param {Connection} conn @param {string | null} guildId @param {CachedChannel | null} ch */
async function chatTitleOf(conn, guildId, ch) {
  const guildName = guildId ? (conn.guilds.get(guildId) ?? null) : null
  const channelName = ch?.name ?? null
  if (guildName && channelName) return `${guildName} / #${channelName}`
  if (channelName) return `#${channelName}`
  return guildName
}

/** @param {Connection} conn @param {DiscordMessage} msg */
async function handleMessage(conn, msg) {
  if (!msg?.id || !msg.channel_id || !msg.author) return
  if (conn.botUserId && msg.author.id === conn.botUserId) return
  const fromBot = Boolean(msg.author.bot || msg.author.system || msg.webhook_id)
  if (fromBot && !conn.knowsRoles) return
  // 仅处理标准消息 (0) 与回复消息 (19)，跳过入群/置顶等系统事件。
  if (typeof msg.type === 'number' && msg.type !== 0 && msg.type !== 19) return

  const isDirect = !msg.guild_id
  const rawText = (msg.content ?? '').trim()
  if (!isDirect && !addressedToBot(conn, msg, rawText)) return

  const botMentionUser = conn.botUserId ? (msg.mentions ?? []).find((u) => u.id === conn.botUserId) : undefined
  /** @type {string[]} */
  const botLabels = []
  if (botMentionUser) botLabels.push(displayName(botMentionUser))
  if (conn.botLabel) botLabels.push(conn.botLabel)

  let text = formatMentions(rawText, msg.mentions).trim()
  if (!isDirect) text = commandAfterMention(text, botLabels)

  // Kettu drops a bot's message, so its files are not worth fetching.
  const files = fromBot ? [] : await filesOf(msg)
  if (!text && files.length === 0) return

  let chatId = msg.channel_id
  /** @type {string | null} */
  let threadId = null
  /** @type {string | null} */
  let threadName = null
  /** @type {string | null} */
  let chatTitle = null

  if (!isDirect) {
    const ch = await resolveChannel(conn, msg.channel_id)
    if (ch && ch.type !== null && THREAD_TYPES.has(ch.type) && ch.parentId) {
      // 子区归属到父频道的群审批名单下，同时用 threadId 精准标记子区便于原路回复。
      chatId = ch.parentId
      threadId = msg.channel_id
      threadName = ch.name
      const parent = await resolveChannel(conn, ch.parentId)
      chatTitle = await chatTitleOf(conn, msg.guild_id ?? ch.guildId, parent ?? ch)
    } else {
      chatTitle = await chatTitleOf(conn, msg.guild_id ?? ch?.guildId ?? null, ch)
    }
  }

  // 触发一次输入中状态提示，不阻塞消息入站。
  if (!fromBot) {
    void discordRequest(conn.token, 'POST', `/channels/${encodeURIComponent(msg.channel_id)}/typing`, null, 8_000).catch(
      () => {},
    )
  }

  await kettu.call('bots.inbound', {
    channel: CHANNEL,
    connection: conn.id,
    dedupId: `discord:${msg.channel_id}:${msg.id}`,
    chatId,
    threadId,
    messageId: msg.id,
    senderId: msg.author.id,
    senderLabel: displayName(msg.author, msg.member),
    isDirect,
    text,
    chatTitle,
    quoted: quotedOf(conn, msg),
    // Kettu knows its owner by pairing; to Discord everyone else is the same.
    role: 'member',
    ...(threadId ? { key: threadId, keyTitle: threadName } : {}),
    ...(fromBot ? { fromBot: true } : {}),
    ...(files.length > 0 ? { files } : {}),
  })
}

/** @param {Connection} conn @param {number} gen @param {GatewayPayload} payload */
async function handleGatewayPayload(conn, gen, payload) {
  if (!isCurrent(conn, gen)) return
  if (typeof payload.s === 'number') conn.seq = payload.s

  switch (payload.op) {
    case OP_HELLO: {
      const data = /** @type {{ heartbeat_interval?: number } | undefined} */ (payload.d)
      conn.heartbeatIntervalMs = Math.max(5_000, Number(data?.heartbeat_interval) || 41_250)
      conn.heartbeatAcked = true
      // 首次心跳按规范缩短间隔，后续按完整周期维持。
      scheduleHeartbeat(conn, gen, Math.floor(conn.heartbeatIntervalMs * 0.5))

      if (conn.canResume && conn.sessionId && conn.seq !== null) {
        conn.resuming = true
        await sendGateway(conn, {
          op: OP_RESUME,
          d: {
            token: conn.token,
            session_id: conn.sessionId,
            seq: conn.seq,
          },
        })
      } else {
        conn.resuming = false
        await sendGateway(conn, {
          op: OP_IDENTIFY,
          d: {
            token: conn.token,
            intents: GATEWAY_INTENTS,
            properties: { os: 'kettu', browser: 'kettu', device: 'kettu' },
          },
        })
      }
      return
    }
    case OP_HEARTBEAT: {
      await sendGateway(conn, { op: OP_HEARTBEAT, d: conn.seq })
      return
    }
    case OP_HEARTBEAT_ACK: {
      conn.heartbeatAcked = true
      return
    }
    case OP_RECONNECT: {
      await closeSocket(conn, 1000)
      scheduleReconnect(conn, gen, 'Discord requested reconnect', true, 1_000)
      return
    }
    case OP_INVALID_SESSION: {
      const resumable = payload.d === true
      await closeSocket(conn, 1000)
      scheduleReconnect(conn, gen, 'Discord session invalidated', resumable, 2_000)
      return
    }
    case OP_DISPATCH: {
      await handleDispatch(conn, payload.t ?? '', payload.d)
      return
    }
    default:
      return
  }
}

/** @param {Connection} conn @param {string} type @param {unknown} data */
async function handleDispatch(conn, type, data) {
  if (type === 'READY') {
    const ready = /** @type {{ session_id?: string; resume_gateway_url?: string; user?: DiscordUser }} */ (data ?? {})
    if (typeof ready.session_id === 'string') conn.sessionId = ready.session_id
    if (typeof ready.resume_gateway_url === 'string' && ready.resume_gateway_url.startsWith('wss://')) {
      conn.resumeGatewayUrl = ready.resume_gateway_url
    }
    if (ready.user?.id) {
      conn.botUserId = ready.user.id
      conn.botLabel = botIdentityLabel(ready.user)
    }
    conn.connected = true
    conn.resuming = false
    conn.canResume = Boolean(conn.sessionId)
    conn.retryDelayMs = RETRY_MIN_MS
    await reportStatus(conn.id, 'connected', conn.botLabel ?? 'Gateway', identityOf(conn))
    return
  }

  if (type === 'RESUMED') {
    conn.connected = true
    conn.resuming = false
    conn.retryDelayMs = RETRY_MIN_MS
    await reportStatus(conn.id, 'connected', conn.botLabel ?? 'Gateway', identityOf(conn))
    return
  }

  if (type === 'GUILD_CREATE' || type === 'GUILD_UPDATE') {
    const guild = /** @type {DiscordGuild | undefined} */ (data)
    if (!guild?.id) return
    if (typeof guild.name === 'string' && guild.name.trim()) conn.guilds.set(guild.id, guild.name.trim())
    for (const ch of guild.channels ?? []) cacheChannel(conn, ch, guild.id)
    for (const thread of guild.threads ?? []) cacheChannel(conn, thread, guild.id)
    return
  }

  if (
    type === 'CHANNEL_CREATE' ||
    type === 'CHANNEL_UPDATE' ||
    type === 'THREAD_CREATE' ||
    type === 'THREAD_UPDATE'
  ) {
    cacheChannel(conn, /** @type {DiscordChannel} */ (data))
    return
  }

  if (type === 'MESSAGE_CREATE') {
    await handleMessage(conn, /** @type {DiscordMessage} */ (data))
  }
}

kettu.on('network.ws.open', ({ id }) => {
  // Discord Gateway 以收到 op 10 HELLO + READY/RESUMED 为真正就绪。
  const conn = connectionOfSocket(id)
  if (!conn) return
})

kettu.on('network.ws.message', async ({ id, data }) => {
  const conn = connectionOfSocket(id)
  if (!conn) return
  try {
    const payload = /** @type {GatewayPayload} */ (JSON.parse(data))
    await handleGatewayPayload(conn, conn.gen, payload)
  } catch (error) {
    console.warn(`Discord Gateway message error: ${errorMessage(error, conn.token)}`)
  }
})

kettu.on('network.ws.close', async ({ id, code, reason }) => {
  const conn = connectionOfSocket(id)
  socketOwners.delete(id)
  if (!conn) return
  const gen = conn.gen
  const wasResuming = conn.resuming
  conn.socketId = null
  conn.connected = false
  conn.resuming = false
  clearTimers(conn)

  if (FATAL_CLOSE_CODES.has(code)) {
    connections.delete(conn.id)
    const detail =
      code === 4014
        ? 'Turn on Message Content Intent for this bot in the Discord Developer Portal.'
        : code === 4004
          ? 'Invalid Discord bot token.'
          : reason || `Discord Gateway closed with code ${code}`
    await reportStatus(conn.id, 'error', detail)
    return
  }

  // 若处于 RESUME 握手阶段即断开或收到会话失效码，清空旧会话改走全新 IDENTIFY。
  const keepSession = !wasResuming && !RESET_SESSION_CLOSE_CODES.has(code)
  const detail = reason || `Connection closed (${code})`
  scheduleReconnect(conn, gen, detail, keepSession)
})

kettu.on('network.ws.error', ({ id, message }) => {
  const conn = connectionOfSocket(id)
  if (!conn) return
  console.warn(`Discord WS error: ${errorMessage(message, conn.token)}`)
})

/** @param {string} connectionId */
async function stopConnection(connectionId) {
  const conn = connections.get(connectionId)
  if (!conn) return
  connections.delete(connectionId)
  clearTimers(conn)
  await closeSocket(conn, 1000)
}

/** The line that tells the channel which files are missing. @param {string[]} names */
async function unsentLine(names) {
  const locale = await kettu.call('app.locale').catch(() => 'en')
  return locale.toLowerCase().startsWith('zh')
    ? `这些文件没能发出去：${names.join('、')}`
    : `Could not be sent: ${names.join(', ')}`
}

kettu.on('botChannel.start', async ({ channel, connection }) => {
  if (channel !== CHANNEL) return
  if (!connection) {
    console.warn('Discord channel started without a connection; this Kettu is too old for the plugin')
    return
  }
  await stopConnection(connection.id)
  const token = await readToken(connection.id)
  if (!token) {
    await reportStatus(connection.id, 'error', 'Missing Discord bot token')
    return
  }
  /** @type {Connection} */
  const conn = {
    id: connection.id,
    gen: ++generation,
    token,
    botUserId: null,
    botLabel: null,
    gatewayUrl: '',
    resumeGatewayUrl: null,
    sessionId: null,
    seq: null,
    canResume: false,
    resuming: false,
    socketId: null,
    connected: false,
    heartbeatIntervalMs: 41_250,
    heartbeatAcked: true,
    heartbeatTimer: null,
    reconnectTimer: null,
    retryDelayMs: RETRY_MIN_MS,
    guilds: new Map(),
    channels: new Map(),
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
  if (!connection) return { ok: false, error: 'Update Kettu to connect a Discord bot to a Bot.' }
  const token = await readToken(connection.id)
  if (!token) return { ok: false, error: 'Missing Discord bot token.' }
  try {
    const me = await probeBot(token)
    return { ok: true, identity: me.identity }
  } catch (error) {
    return { ok: false, error: errorMessage(error, token) }
  }
})

kettu.on('botChannel.reply', async (event) => {
  if (event.channel !== CHANNEL) return
  if (!event.connection) throw new Error('No Discord connection to reply on')
  const token = connections.get(event.connection)?.token || (await readToken(event.connection))
  if (!token) throw new Error('Missing Discord bot token')

  // 若存在 threadId，则消息发回原 Discord 子区，否则发往 chatId 对应的频道或私聊。
  const targetChannelId = event.threadId || event.chatId
  const messageId = typeof event.messageId === 'string' && event.messageId ? event.messageId : null

  if (event.payload.status === 'accepted' && messageId) {
    try {
      await discordRequest(
        token,
        'PUT',
        `/channels/${encodeURIComponent(targetChannelId)}/messages/${encodeURIComponent(messageId)}/reactions/${encodeURIComponent(ACK_REACTION)}/@me`,
        null,
        10_000,
      )
      return
    } catch {
      // 无添加表情权限时降级为普通消息回执。
    }
  }

  await deliver(token, event, messageId)
})

kettu.on('botChannel.send', async (event) => {
  if (event.channel !== CHANNEL) return undefined
  if (!event.connection) return { ok: false, error: 'No Discord connection to send on' }
  try {
    const token = connections.get(event.connection)?.token || (await readToken(event.connection))
    if (!token) return { ok: false, error: 'Missing Discord bot token' }
    return { ok: true, messageId: await deliver(token, event, null) }
  } catch (error) {
    const limited = error instanceof DiscordError && error.status === 429
    return { ok: false, error: errorMessage(error), ...(limited ? { code: 'rate_limited' } : {}) }
  }
})

/**
 * Sends a message with its files to a channel or thread and gives the id of its first part.
 * @param {string} token
 * @param {Pick<import('../../types/index').BotChannelSendEvent, 'chatId' | 'threadId' | 'payload'>} event
 * @param {string | null} messageId the message it answers
 */
async function deliver(token, event, messageId) {
  const targetChannelId = event.threadId || event.chatId
  /** @type {string | undefined} */
  let first
  /** @param {unknown} sent */
  const sentAs = (sent) => {
    const id = /** @type {{ id?: string } | null} */ (sent)?.id
    if (first === undefined && typeof id === 'string') first = id
  }

  const header = event.payload.title ? `**${event.payload.title}**\n` : ''
  const footer = event.payload.meta ? `\n\n*${event.payload.meta}*` : ''
  const full = `${header}${event.payload.body}${footer}`.trim()
  const files = event.payload.files ?? []

  // The first message quotes the one it answers.
  let quotes = messageId !== null
  const base = () => ({
    allowed_mentions: { parse: [], replied_user: false },
    ...(quotes ? { message_reference: { message_id: messageId, fail_if_not_exists: false } } : {}),
  })
  /** @param {string} content */
  const sendText = async (content) => {
    const path = `/channels/${encodeURIComponent(targetChannelId)}/messages`
    sentAs(await discordRequest(token, 'POST', path, { content, ...base() }))
    quotes = false
  }

  for (const chunk of full ? splitChunks(full, DISCORD_MAX_CHARS) : []) await sendText(chunk)

  /** @type {string[]} */
  const unsent = []
  for (const file of files) {
    try {
      sentAs(await sendAttachment(token, targetChannelId, file, base()))
      quotes = false
    } catch (error) {
      console.warn(`Could not send ${file.name} to Discord: ${errorMessage(error, token)}`)
      unsent.push(file.name)
    }
  }
  if (unsent.length === 0) return first
  try {
    await sendText(await unsentLine(unsent))
  } catch (error) {
    // The answer itself is there, so the reply did not fail.
    if (!full) throw error
    console.warn(`Could not say which files are missing: ${errorMessage(error, token)}`)
  }
  return first
}
