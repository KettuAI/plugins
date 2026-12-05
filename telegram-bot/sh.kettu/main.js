// @ts-check

const CHANNEL = 'telegram'
const TELEGRAM_API = 'https://api.telegram.org'
const POLL_TIMEOUT_SEC = 20
const POLL_FETCH_TIMEOUT_MS = 25_000
const TELEGRAM_MAX_CHARS = 3900
const RETRY_MIN_MS = 2_000
const RETRY_MAX_MS = 30_000
// network.fetch reads at most 256 KB of UTF-8 text, so only text files can be carried in.
const MAX_TEXT_FILE_BYTES = 256 * 1024
// Keeps one bots.inbound call well under the plugin message limit.
const MAX_FILES_BASE64_CHARS = 700_000
const ACK_REACTION = '👌'
const CONTROL_COMMANDS = new Set(['pair', 'status', 'stop', 'new'])
const TEXT_MIME = new Set([
  'application/json',
  'application/x-ndjson',
  'application/xml',
  'application/yaml',
  'application/x-yaml',
  'application/toml',
  'application/javascript',
  'application/x-sh',
  'application/sql',
  'application/csv',
])
const TEXT_EXTENSIONS = new Set(
  (
    'txt md markdown json jsonl ndjson csv tsv log yaml yml toml xml html css js mjs ts tsx jsx ' +
    'py rb go rs java kt swift c h cc cpp hpp cs php sh zsh sql ini conf cfg diff patch'
  ).split(' '),
)
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/**
 * @typedef {{
 *   id: number
 *   is_bot?: boolean
 *   username?: string
 *   first_name?: string
 *   last_name?: string
 * }} TelegramUser
 * @typedef {{
 *   id: number
 *   type: 'private' | 'group' | 'supergroup' | 'channel'
 *   title?: string
 * }} TelegramChat
 * @typedef {{ type: string; offset: number; length: number; user?: TelegramUser }} TelegramEntity
 * @typedef {{ file_id: string; file_name?: string; mime_type?: string; file_size?: number }} TelegramDocument
 * @typedef {{
 *   message_id: number
 *   message_thread_id?: number
 *   is_topic_message?: boolean
 *   from?: TelegramUser
 *   sender_chat?: TelegramChat
 *   chat: TelegramChat
 *   text?: string
 *   caption?: string
 *   entities?: TelegramEntity[]
 *   caption_entities?: TelegramEntity[]
 *   document?: TelegramDocument
 *   quote?: { text?: string }
 *   forum_topic_created?: unknown
 *   reply_to_message?: TelegramMessage
 * }} TelegramMessage
 * @typedef {{ update_id: number; message?: TelegramMessage }} TelegramUpdate
 * @typedef {{
 *   id: string
 *   gen: number
 *   token: string
 *   offset: number
 *   botUserId: number | null
 *   username: string | null
 *   healthy: boolean
 *   retryDelayMs: number
 *   timerId: number | null
 * }} Connection
 */

/** @type {Map<string, Connection>} Running connections by id, one per Bot's own Telegram bot. */
const connections = new Map()
let generation = 0

class TelegramError extends Error {
  /** @param {string} message @param {number} code */
  constructor(message, code) {
    super(message)
    this.code = code
  }
}

/** @param {unknown} error */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/** @param {string} text @param {number} maxChars */
function splitChunks(text, maxChars) {
  if (text.length <= maxChars) return [text]
  /** @type {string[]} */
  const chunks = []
  let rest = text
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf('\n\n', maxChars)
    if (cut < maxChars * 0.4) cut = rest.lastIndexOf('\n', maxChars)
    if (cut < maxChars * 0.4) cut = maxChars
    chunks.push(rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).trimStart()
  }
  if (rest.length > 0) chunks.push(rest)
  return chunks
}

/** @param {string} text */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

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
  return out
}

/** @param {number[]} bytes */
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

/** @param {unknown} value */
function digits(value) {
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : undefined
}

/** @param {string} connectionId */
async function readToken(connectionId) {
  const creds = await kettu.call('bots.credentials', { channel: CHANNEL, connection: connectionId })
  return typeof creds.botToken === 'string' ? creds.botToken.trim() : ''
}

/**
 * @param {string} token
 * @param {string} method
 * @param {Record<string, unknown> | null} body
 * @param {number} [timeoutMs]
 */
async function tgRequest(token, method, body, timeoutMs) {
  /** @type {import('../../types/index').FetchResponse} */
  let response
  try {
    response = await kettu.call('network.fetch', `${TELEGRAM_API}/bot${token}/${method}`, {
      method: body === null ? 'GET' : 'POST',
      headers: body === null ? undefined : { 'content-type': 'application/json' },
      body: body === null ? undefined : JSON.stringify(body),
      timeoutMs: timeoutMs ?? 15_000,
    })
  } catch (error) {
    // Never let the token reach a status line or a log.
    throw new TelegramError(errorMessage(error).split(token).join('<token>'), 0)
  }
  /** @type {{ ok?: boolean; result?: unknown; description?: string; error_code?: number }} */
  let parsed = {}
  try {
    parsed = JSON.parse(response.body)
  } catch {
    // Non-JSON response falls through to the status check.
  }
  if (response.status < 200 || response.status >= 300 || parsed.ok !== true) {
    throw new TelegramError(
      parsed.description ?? `Telegram HTTP ${response.status}`,
      parsed.error_code ?? response.status,
    )
  }
  return parsed.result
}

/** @param {string} token */
async function probeMe(token) {
  const me = /** @type {TelegramUser | undefined} */ (await tgRequest(token, 'getMe', null, 10_000))
  if (!me || typeof me.id !== 'number' || !me.username) {
    throw new Error('Telegram getMe did not return a bot username')
  }
  return { userId: me.id, username: me.username, identity: { id: String(me.id), label: `@${me.username}` } }
}

/** @param {Connection} conn */
function identityOf(conn) {
  return conn.botUserId !== null && conn.username
    ? { id: String(conn.botUserId), label: `@${conn.username}` }
    : undefined
}

/**
 * @param {string} connectionId
 * @param {import('../../types/index').BotChannelConnectionState} state
 * @param {string | null} [detail]
 * @param {{ identity?: { id: string; label: string }; conflict?: boolean }} [extra]
 */
async function reportStatus(connectionId, state, detail = null, extra = {}) {
  try {
    await kettu.call('bots.channelStatus', {
      channel: CHANNEL,
      connection: connectionId,
      state,
      detail,
      ...(extra.identity ? { identity: extra.identity } : {}),
      ...(extra.conflict ? { conflict: true } : {}),
    })
  } catch (error) {
    console.warn(`Could not report Telegram status: ${errorMessage(error)}`)
  }
}

/** @param {Connection} conn */
function clearTimer(conn) {
  if (conn.timerId !== null) {
    clearTimeout(conn.timerId)
    conn.timerId = null
  }
}

/** @param {Connection} conn @param {number} gen */
function isCurrent(conn, gen) {
  return connections.get(conn.id) === conn && conn.gen === gen
}

/** @param {Connection} conn @param {number} gen @param {number} delayMs */
function schedulePoll(conn, gen, delayMs) {
  clearTimer(conn)
  conn.timerId = setTimeout(() => {
    conn.timerId = null
    void pollOnce(conn, gen)
  }, delayMs)
}

/** @param {TelegramUser} user */
function displayName(user) {
  const fullName = [user.first_name, user.last_name].filter(Boolean).join(' ').trim()
  return fullName || (user.username ? `@${user.username}` : String(user.id))
}

/**
 * In a forum topic every message replies to the topic's first message, which is no real reply.
 * @param {TelegramMessage} msg
 */
function repliesToTopicRoot(msg) {
  const replied = msg.reply_to_message
  if (!replied || !msg.is_topic_message) return false
  return replied.forum_topic_created !== undefined || replied.message_id === msg.message_thread_id
}

/** @param {Connection} conn @param {TelegramMessage} msg @param {string} text */
function addressedToBot(conn, msg, text) {
  const name = conn.username ? conn.username.toLowerCase() : null
  const replied = msg.reply_to_message
  if (replied && !repliesToTopicRoot(msg) && conn.botUserId !== null && replied.from?.id === conn.botUserId) {
    return true
  }
  const command = /^\/([a-z0-9_]+)(?:@([a-z0-9_]+))?(?:\s|$)/i.exec(text)
  if (command) {
    if (command[2]) return command[2].toLowerCase() === name
    if (CONTROL_COMMANDS.has(command[1].toLowerCase())) return true
  }
  if (name && new RegExp(`(^|[^A-Za-z0-9_])@${escapeRegExp(name)}(?![A-Za-z0-9_])`, 'i').test(text)) {
    return true
  }
  const entities = msg.text !== undefined ? msg.entities : msg.caption_entities
  return (entities ?? []).some(
    (entity) => entity.type === 'text_mention' && conn.botUserId !== null && entity.user?.id === conn.botUserId,
  )
}

/**
 * The message this one replies to, when someone other than the sender and this bot wrote it.
 * @param {Connection} conn @param {TelegramMessage} msg
 */
function quotedOf(conn, msg) {
  const replied = msg.reply_to_message
  if (!replied || repliesToTopicRoot(msg)) return null
  const author = replied.from
  if (author && (author.id === msg.from?.id || author.id === conn.botUserId)) return null
  const authorLabel = replied.sender_chat?.title ?? (author ? displayName(author) : null)
  const text = (msg.quote?.text ?? replied.text ?? replied.caption ?? '').trim()
  return authorLabel && text ? { authorLabel, text } : null
}

/** @param {TelegramDocument} doc */
function isTextFile(doc) {
  const mime = (doc.mime_type ?? '').toLowerCase()
  if (mime.startsWith('text/') || TEXT_MIME.has(mime)) return true
  const dot = (doc.file_name ?? '').lastIndexOf('.')
  return dot >= 0 && TEXT_EXTENSIONS.has((doc.file_name ?? '').slice(dot + 1).toLowerCase())
}

/**
 * A sent document as a file for Kettu. Only UTF-8 text survives network.fetch, so photos and
 * other binary files are left out.
 * @param {string} token @param {TelegramMessage} msg
 * @returns {Promise<{ name: string; base64: string }[]>}
 */
async function filesOf(token, msg) {
  const doc = msg.document
  if (!doc || !isTextFile(doc)) return []
  if (typeof doc.file_size === 'number' && doc.file_size > MAX_TEXT_FILE_BYTES) return []
  try {
    const file = /** @type {{ file_path?: string } | undefined} */ (
      await tgRequest(token, 'getFile', { file_id: doc.file_id }, 10_000)
    )
    if (!file?.file_path) return []
    const res = await kettu.call('network.fetch', `${TELEGRAM_API}/file/bot${token}/${file.file_path}`, {
      timeoutMs: 20_000,
    })
    if (res.status !== 200 || !res.body || res.body.includes('�')) return []
    const base64 = base64Encode(utf8Encode(res.body))
    if (base64.length > MAX_FILES_BASE64_CHARS) return []
    return [{ name: doc.file_name || 'file.txt', base64 }]
  } catch (error) {
    console.warn(`Could not read a Telegram file: ${errorMessage(error).split(token).join('<token>')}`)
    return []
  }
}

/** @param {Connection} conn @param {TelegramMessage} msg */
async function handleMessage(conn, msg) {
  if (!msg.from || msg.from.is_bot) return
  const isDirect = msg.chat.type === 'private'
  const isGroup = msg.chat.type === 'group' || msg.chat.type === 'supergroup'
  if (!isDirect && !isGroup) return

  const text = (msg.text ?? msg.caption ?? '').trim()
  if (isGroup && !addressedToBot(conn, msg, text)) return

  const files = await filesOf(conn.token, msg)
  if (!text && files.length === 0) return

  // message_thread_id also marks reply chains outside forums, where Telegram refuses it back.
  const topic = msg.is_topic_message && typeof msg.message_thread_id === 'number' ? msg.message_thread_id : null
  const chatId = String(msg.chat.id)

  void tgRequest(
    conn.token,
    'sendChatAction',
    { chat_id: chatId, action: 'typing', ...(topic !== null ? { message_thread_id: topic } : {}) },
    8_000,
  ).catch(() => {})

  await kettu.call('bots.inbound', {
    channel: CHANNEL,
    connection: conn.id,
    dedupId: `telegram:${chatId}:${msg.message_id}`,
    chatId,
    threadId: topic !== null ? `${chatId}:${topic}` : null,
    messageId: String(msg.message_id),
    senderId: String(msg.from.id),
    senderLabel: displayName(msg.from),
    isDirect,
    text,
    chatTitle: isGroup ? (msg.chat.title ?? null) : null,
    quoted: quotedOf(conn, msg),
    ...(files.length > 0 ? { files } : {}),
  })
}

/** @param {Connection} conn @param {number} gen */
async function pollOnce(conn, gen) {
  if (!isCurrent(conn, gen)) return
  try {
    const query =
      `timeout=${POLL_TIMEOUT_SEC}&allowed_updates=${encodeURIComponent(JSON.stringify(['message']))}` +
      (conn.offset > 0 ? `&offset=${conn.offset}` : '')
    const updates = /** @type {TelegramUpdate[]} */ (
      await tgRequest(conn.token, `getUpdates?${query}`, null, POLL_FETCH_TIMEOUT_MS)
    )
    if (!isCurrent(conn, gen)) return

    conn.retryDelayMs = RETRY_MIN_MS
    if (!conn.healthy) {
      conn.healthy = true
      await reportStatus(conn.id, 'connected', conn.username ? `@${conn.username}` : null, {
        identity: identityOf(conn),
      })
    }

    if (Array.isArray(updates)) {
      let advanced = false
      for (const update of updates) {
        if (typeof update.update_id === 'number' && update.update_id + 1 > conn.offset) {
          conn.offset = update.update_id + 1
          advanced = true
        }
        if (update.message) {
          try {
            await handleMessage(conn, update.message)
          } catch (error) {
            console.warn(`Telegram message not delivered: ${errorMessage(error)}`)
          }
        }
      }
      if (advanced) {
        await kettu.call('storage.set', `offset:${conn.id}`, conn.offset).catch(() => {})
      }
    }

    if (isCurrent(conn, gen)) schedulePoll(conn, gen, 50)
  } catch (error) {
    if (!isCurrent(conn, gen)) return
    const msg = errorMessage(error)
    const code = error instanceof TelegramError ? error.code : 0
    conn.healthy = false
    if (code === 401) {
      // A revoked or wrong token never starts working again by itself.
      connections.delete(conn.id)
      await reportStatus(conn.id, 'error', msg)
      return
    }
    console.warn(`Telegram poll error: ${msg}`)
    // 409: another getUpdates poller or a webhook takes this bot's updates too.
    await reportStatus(conn.id, 'reconnecting', msg, code === 409 ? { conflict: true } : {})
    const delay = conn.retryDelayMs
    conn.retryDelayMs = Math.min(RETRY_MAX_MS, conn.retryDelayMs * 2)
    schedulePoll(conn, gen, delay)
  }
}

/** @param {import('../../types/index').BotChannelConnectionRef} ref */
async function startConnection(ref) {
  stopConnection(ref.id)
  const token = await readToken(ref.id)
  if (!token) {
    await reportStatus(ref.id, 'error', 'Missing Telegram bot token')
    return
  }
  /** @type {Connection} */
  const conn = {
    id: ref.id,
    gen: ++generation,
    token,
    offset: 0,
    botUserId: null,
    username: null,
    healthy: false,
    retryDelayMs: RETRY_MIN_MS,
    timerId: null,
  }
  connections.set(conn.id, conn)
  await reportStatus(conn.id, 'connecting', null)
  await connectOnce(conn, conn.gen)
}

/**
 * Learns who the bot is and where its updates start, then polls; retries until it can.
 * @param {Connection} conn @param {number} gen
 */
async function connectOnce(conn, gen) {
  if (!isCurrent(conn, gen)) return
  try {
    const me = await probeMe(conn.token)
    if (!isCurrent(conn, gen)) return
    conn.botUserId = me.userId
    conn.username = me.username

    const stored = await kettu.call('storage.get', `offset:${conn.id}`).catch(() => null)
    if (typeof stored === 'number' && Number.isFinite(stored) && stored > 0) {
      conn.offset = stored
    } else {
      // A bot connected for the first time skips what was sent to it before.
      const last = /** @type {TelegramUpdate[]} */ (
        await tgRequest(conn.token, 'getUpdates?offset=-1&timeout=0', null, 10_000)
      )
      const latest = Array.isArray(last) ? last.at(-1) : undefined
      if (typeof latest?.update_id === 'number') conn.offset = latest.update_id + 1
      await kettu.call('storage.set', `offset:${conn.id}`, conn.offset).catch(() => {})
    }
    if (!isCurrent(conn, gen)) return
    conn.healthy = true
    conn.retryDelayMs = RETRY_MIN_MS
    await reportStatus(conn.id, 'connected', `@${me.username}`, { identity: me.identity })
    schedulePoll(conn, gen, 20)
  } catch (error) {
    if (!isCurrent(conn, gen)) return
    const msg = errorMessage(error)
    const code = error instanceof TelegramError ? error.code : 0
    if (code === 401) {
      connections.delete(conn.id)
      await reportStatus(conn.id, 'error', msg)
      return
    }
    await reportStatus(conn.id, 'reconnecting', msg, code === 409 ? { conflict: true } : {})
    const delay = conn.retryDelayMs
    conn.retryDelayMs = Math.min(RETRY_MAX_MS, conn.retryDelayMs * 2)
    clearTimer(conn)
    conn.timerId = setTimeout(() => {
      conn.timerId = null
      void connectOnce(conn, gen)
    }, delay)
  }
}

/** @param {string} connectionId */
function stopConnection(connectionId) {
  const conn = connections.get(connectionId)
  if (!conn) return
  clearTimer(conn)
  connections.delete(connectionId)
}

/**
 * The forum topic a reply goes to, from a thread key made of the chat id and the topic id.
 * @param {string | null} threadId @param {string} chatId
 */
function topicOf(threadId, chatId) {
  const match = typeof threadId === 'string' ? /^(-?\d+):(\d+)$/.exec(threadId) : null
  return match && match[1] === chatId ? Number(match[2]) : undefined
}

kettu.on('botChannel.start', async ({ channel, connection }) => {
  if (channel !== CHANNEL) return
  if (!connection) {
    console.warn('Telegram channel started without a connection; this Kettu is too old for the plugin')
    return
  }
  await startConnection(connection)
})

kettu.on('botChannel.stop', async ({ channel, connection }) => {
  if (channel !== CHANNEL || !connection) return
  stopConnection(connection)
  await reportStatus(connection, 'off', null)
})

kettu.on('botChannel.test', async ({ channel, connection }) => {
  if (channel !== CHANNEL) return undefined
  if (!connection) return { ok: false, error: 'Update Kettu to connect a Telegram bot to a Bot.' }
  const token = await readToken(connection.id)
  if (!token) return { ok: false, error: 'Missing Telegram bot token.' }
  try {
    const me = await probeMe(token)
    const hook = /** @type {{ url?: string } | undefined} */ (await tgRequest(token, 'getWebhookInfo', null, 10_000))
    if (hook?.url) {
      return {
        ok: false,
        identity: me.identity,
        conflict: true,
        error: `${me.identity.label} sends its messages to a webhook. Remove the webhook (deleteWebhook) to use the bot here.`,
      }
    }
    return { ok: true, identity: me.identity }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
})

kettu.on('botChannel.reply', async (event) => {
  if (event.channel !== CHANNEL) return
  if (!event.connection) throw new Error('No Telegram connection to reply on')
  const token = connections.get(event.connection)?.token || (await readToken(event.connection))
  if (!token) throw new Error('Missing Telegram bot token')

  const replyTo = digits(event.messageId)
  const topic = topicOf(event.threadId, event.chatId)

  if (event.payload.status === 'accepted' && replyTo !== undefined) {
    try {
      await tgRequest(token, 'setMessageReaction', {
        chat_id: event.chatId,
        message_id: replyTo,
        reaction: [{ type: 'emoji', emoji: ACK_REACTION }],
      })
      return
    } catch {
      // Reactions can be off in a chat; the acknowledgement then goes as a message.
    }
  }

  const header = event.payload.title ? `${event.payload.title}\n` : ''
  const footer = event.payload.meta ? `\n\n${event.payload.meta}` : ''
  const full = `${header}${event.payload.body}${footer}`.trim()
  if (!full) return

  const chunks = splitChunks(full, TELEGRAM_MAX_CHARS)
  for (let i = 0; i < chunks.length; i++) {
    /** @type {Record<string, unknown>} */
    const body = {
      chat_id: event.chatId,
      text: chunks[i],
      link_preview_options: { is_disabled: true },
    }
    if (i === 0 && replyTo !== undefined) {
      body.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true }
    }
    if (topic !== undefined) body.message_thread_id = topic
    await tgRequest(token, 'sendMessage', body, 15_000)
  }
})
