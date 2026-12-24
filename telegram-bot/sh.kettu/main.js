// @ts-check

const CHANNEL = 'telegram'
const TELEGRAM_API = 'https://api.telegram.org'
const POLL_TIMEOUT_SEC = 20
const POLL_FETCH_TIMEOUT_MS = 25_000
const TELEGRAM_MAX_CHARS = 3900
const RETRY_MIN_MS = 2_000
const RETRY_MAX_MS = 30_000
// The largest file Kettu holds for a plugin that downloads it.
const MAX_FILE_BYTES = 10 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 60_000
const UPLOAD_TIMEOUT_MS = 60_000
/** The longest pause Telegram may ask for that a message waits out. */
const RATE_LIMIT_MAX_WAIT_MS = 15_000
const MAX_TOPIC_NAMES = 500
// The topic every forum starts with, which Telegram counts as the group itself.
const GENERAL_TOPIC = 1
const ACK_REACTION = '👌'
const CONTROL_COMMANDS = new Set(['pair', 'status', 'stop', 'new'])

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
 * @typedef {{ file_id: string; width: number; height: number; file_size?: number }} TelegramPhotoSize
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
 *   photo?: TelegramPhotoSize[]
 *   quote?: { text?: string }
 *   forum_topic_created?: { name?: string }
 *   forum_topic_edited?: { name?: string }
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
 *   knowsRoles: boolean
 *   topicNames: Map<string, string>
 * }} Connection
 * @typedef {import('../../types/index').BotOutboundFile} OutboundFile
 */

/** @type {Map<string, Connection>} Running connections by id, one per Bot's own Telegram bot. */
const connections = new Map()
let generation = 0

class TelegramError extends Error {
  /** @param {string} message @param {number} code @param {number} [retryAfterMs] */
  constructor(message, code, retryAfterMs = 0) {
    super(message)
    this.code = code
    this.retryAfterMs = retryAfterMs
  }
}

/** @param {unknown} error */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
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

/** @param {string} text */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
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

/**
 * @param {string} token
 * @param {string} method
 * @param {Record<string, unknown> | null} body
 * @param {number} [timeoutMs]
 */
function tgRequest(token, method, body, timeoutMs) {
  return tgAnswer(token, () =>
    kettu.call('network.fetch', `${TELEGRAM_API}/bot${token}/${method}`, {
      method: body === null ? 'GET' : 'POST',
      headers: body === null ? undefined : { 'content-type': 'application/json' },
      body: body === null ? undefined : JSON.stringify(body),
      timeoutMs: timeoutMs ?? 15_000,
    }),
  )
}

/**
 * @param {string} token @param {string} method @param {'photo' | 'document'} field
 * @param {OutboundFile} file @param {Record<string, string>} fields
 */
function tgUpload(token, method, field, file, fields) {
  return tgAnswer(token, () =>
    kettu.call('network.upload', {
      url: `${TELEGRAM_API}/bot${token}/${method}`,
      timeoutMs: UPLOAD_TIMEOUT_MS,
      file: { handle: file.handle, field },
      fields,
    }),
  )
}

/**
 * What Telegram answered a request with, or its error.
 * @param {string} token @param {() => Promise<import('../../types/index').FetchResponse>} send
 */
async function tgAnswer(token, send) {
  /** @type {import('../../types/index').FetchResponse} */
  let response
  try {
    response = await send()
  } catch (error) {
    // Never let the token reach a status line or a log.
    throw new TelegramError(errorMessage(error).split(token).join('<token>'), 0)
  }
  /** @type {{ ok?: boolean; result?: unknown; description?: string; error_code?: number; parameters?: { retry_after?: number } }} */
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
      Math.ceil((Number(parsed.parameters?.retry_after) || 0) * 1000),
    )
  }
  return parsed.result
}

/**
 * Sends once more after the pause Telegram asks for. Only then: a message that failed in any other
 * way may have arrived.
 * @param {() => Promise<unknown>} send
 */
async function whenAllowed(send) {
  try {
    return await send()
  } catch (error) {
    const pause = error instanceof TelegramError && error.code === 429 ? error.retryAfterMs : 0
    if (pause <= 0 || pause > RATE_LIMIT_MAX_WAIT_MS) throw error
    await new Promise((resolve) => setTimeout(() => resolve(undefined), pause))
    return send()
  }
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

/** @param {number | undefined} size */
const fits = (size) => typeof size !== 'number' || size <= MAX_FILE_BYTES

/**
 * What a message brings to hand to Kettu: its photo at the largest size that fits and its
 * document, any kind, each up to 10 MB; Kettu holds the bytes and the plugin passes on their
 * handles.
 * @param {string} token @param {TelegramMessage} msg
 * @returns {Promise<{ name: string; handle: string }[]>}
 */
async function filesOf(token, msg) {
  /** @type {{ fileId: string; name: string; size?: number }[]} */
  const wanted = []
  const photo = (msg.photo ?? []).reduce(
    /** @param {TelegramPhotoSize | null} best @param {TelegramPhotoSize} size */
    (best, size) =>
      fits(size.file_size) && (!best || size.width * size.height > best.width * best.height) ? size : best,
    null,
  )
  if (photo) wanted.push({ fileId: photo.file_id, name: `photo-${msg.message_id}.jpg`, size: photo.file_size })
  if (msg.document) {
    wanted.push({
      fileId: msg.document.file_id,
      name: msg.document.file_name || `file-${msg.message_id}`,
      size: msg.document.file_size,
    })
  }
  /** @type {{ name: string; handle: string }[]} */
  const files = []
  for (const item of wanted) {
    if (!fits(item.size)) continue
    try {
      const file = /** @type {{ file_path?: string } | undefined} */ (
        await tgRequest(token, 'getFile', { file_id: item.fileId }, 10_000)
      )
      if (!file?.file_path) continue
      const res = await kettu.call('network.download', `${TELEGRAM_API}/file/bot${token}/${file.file_path}`, {
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
      })
      if (res.file) files.push({ name: item.name, handle: res.file.handle })
    } catch (error) {
      console.warn(`Could not read a Telegram file: ${errorMessage(error).split(token).join('<token>')}`)
    }
  }
  return files
}

/**
 * The topic a message is in. `message_thread_id` alone also marks reply chains outside forums, where
 * Telegram refuses it back.
 * @param {TelegramMessage} msg
 */
function forumTopicOf(msg) {
  return msg.is_topic_message && typeof msg.message_thread_id === 'number' ? msg.message_thread_id : null
}

/**
 * Keeps the name of a topic, which Telegram tells only in the messages that create or rename it and
 * in replies to the first of them.
 * @param {Connection} conn @param {TelegramMessage} msg
 */
function learnTopicName(conn, msg) {
  if (typeof msg.message_thread_id !== 'number') return
  const id = `${msg.chat.id}:${msg.message_thread_id}`
  // The creating message keeps the first name, so a name already known is the newer one.
  const first = conn.topicNames.has(id) ? undefined : msg.reply_to_message?.forum_topic_created?.name
  const name = msg.forum_topic_edited?.name ?? msg.forum_topic_created?.name ?? first
  if (!name) return
  conn.topicNames.delete(id)
  conn.topicNames.set(id, name)
  if (conn.topicNames.size > MAX_TOPIC_NAMES) {
    conn.topicNames.delete(/** @type {string} */ (conn.topicNames.keys().next().value))
  }
}

/** @param {Connection} conn @param {TelegramMessage} msg */
async function handleMessage(conn, msg) {
  learnTopicName(conn, msg)
  if (!msg.from || msg.from.id === conn.botUserId) return
  const fromBot = msg.from.is_bot === true
  if (fromBot && !conn.knowsRoles) return
  const isDirect = msg.chat.type === 'private'
  const isGroup = msg.chat.type === 'group' || msg.chat.type === 'supergroup'
  if (!isDirect && !isGroup) return

  const text = (msg.text ?? msg.caption ?? '').trim()
  if (isGroup && !addressedToBot(conn, msg, text)) return

  // Kettu drops a bot's message, so its files are not worth fetching.
  const files = fromBot ? [] : await filesOf(conn.token, msg)
  if (!text && files.length === 0) return

  const topic = forumTopicOf(msg)
  const chatId = String(msg.chat.id)
  const threadId = topic !== null ? `${chatId}:${topic}` : null
  const key = isGroup && topic !== GENERAL_TOPIC ? threadId : null

  if (!fromBot) {
    void tgRequest(
      conn.token,
      'sendChatAction',
      { chat_id: chatId, action: 'typing', ...(topic !== null ? { message_thread_id: topic } : {}) },
      8_000,
    ).catch(() => {})
  }

  await kettu.call('bots.inbound', {
    channel: CHANNEL,
    connection: conn.id,
    dedupId: `telegram:${chatId}:${msg.message_id}`,
    chatId,
    threadId,
    messageId: String(msg.message_id),
    senderId: String(msg.from.id),
    senderLabel: displayName(msg.from),
    isDirect,
    text,
    chatTitle: isGroup ? (msg.chat.title ?? null) : null,
    quoted: quotedOf(conn, msg),
    // Kettu knows its owner by pairing; to Telegram everyone else is the same.
    role: 'member',
    ...(key ? { key, keyTitle: conn.topicNames.get(key) ?? null } : {}),
    ...(fromBot ? { fromBot: true } : {}),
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
      conn.knowsRoles = await hostKnowsRoles(conn.id)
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
    knowsRoles: false,
    topicNames: new Map(),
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
    conn.knowsRoles = await hostKnowsRoles(conn.id)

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

/**
 * Sends one file, an image as a photo. What Telegram does not take as a photo, such as one of too
 * many pixels, goes as a document.
 * @param {string} token @param {OutboundFile} file @param {Record<string, string>} fields
 */
async function sendFile(token, file, fields) {
  if (file.kind === 'image') {
    try {
      return await whenAllowed(() => tgUpload(token, 'sendPhoto', 'photo', file, fields))
    } catch (error) {
      const code = error instanceof TelegramError ? error.code : 0
      if (code !== 400 && code !== 413) throw error
    }
  }
  return whenAllowed(() => tgUpload(token, 'sendDocument', 'document', file, fields))
}

/** The line that tells the chat which files are missing. @param {string[]} names */
async function unsentLine(names) {
  const locale = await kettu.call('app.locale').catch(() => 'en')
  return locale.toLowerCase().startsWith('zh')
    ? `这些文件没能发出去：${names.join('、')}`
    : `Could not be sent: ${names.join(', ')}`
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

  await deliver(token, event, replyTo)
})

kettu.on('botChannel.send', async (event) => {
  if (event.channel !== CHANNEL) return undefined
  if (!event.connection) return { ok: false, error: 'No Telegram connection to send on' }
  try {
    const token = connections.get(event.connection)?.token || (await readToken(event.connection))
    if (!token) return { ok: false, error: 'Missing Telegram bot token' }
    return { ok: true, messageId: await deliver(token, event) }
  } catch (error) {
    const limited = error instanceof TelegramError && error.code === 429
    return { ok: false, error: errorMessage(error), ...(limited ? { code: 'rate_limited' } : {}) }
  }
})

/**
 * Sends a message with its files to a chat and gives the id of its first part.
 * @param {string} token
 * @param {Pick<import('../../types/index').BotChannelSendEvent, 'chatId' | 'threadId' | 'payload'>} event
 * @param {number} [replyTo] the message it answers
 */
async function deliver(token, event, replyTo) {
  const topic = topicOf(event.threadId, event.chatId)
  /** @type {string | undefined} */
  let first
  /** @param {unknown} sent */
  const sentAs = (sent) => {
    const id = /** @type {{ message_id?: number } | undefined} */ (sent)?.message_id
    if (first === undefined && id !== undefined) first = String(id)
  }

  const header = event.payload.title ? `${event.payload.title}\n` : ''
  const footer = event.payload.meta ? `\n\n${event.payload.meta}` : ''
  const full = `${header}${event.payload.body}${footer}`.trim()
  const files = event.payload.files ?? []
  const quote = replyTo !== undefined ? { message_id: replyTo, allow_sending_without_reply: true } : null

  /** @param {string} text @param {boolean} quotes */
  const sendText = async (text, quotes) => {
    const body = {
      chat_id: event.chatId,
      text,
      link_preview_options: { is_disabled: true },
      ...(quotes ? { reply_parameters: quote } : {}),
      ...(topic !== undefined ? { message_thread_id: topic } : {}),
    }
    sentAs(await whenAllowed(() => tgRequest(token, 'sendMessage', body, 15_000)))
  }

  // The first message quotes the one it answers.
  let quotes = quote !== null
  for (const chunk of full ? splitChunks(full, TELEGRAM_MAX_CHARS) : []) {
    await sendText(chunk, quotes)
    quotes = false
  }

  /** @type {string[]} */
  const unsent = []
  for (const file of files) {
    try {
      sentAs(
        await sendFile(token, file, {
          chat_id: event.chatId,
          ...(quotes ? { reply_parameters: JSON.stringify(quote) } : {}),
          ...(topic !== undefined ? { message_thread_id: String(topic) } : {}),
        }),
      )
      quotes = false
    } catch (error) {
      console.warn(`Could not send ${file.name} to Telegram: ${errorMessage(error)}`)
      unsent.push(file.name)
    }
  }
  if (unsent.length === 0) return first
  try {
    await sendText(await unsentLine(unsent), quotes)
  } catch (error) {
    // The answer itself is there, so the reply did not fail.
    if (!full) throw error
    console.warn(`Could not say which files are missing: ${errorMessage(error)}`)
  }
  return first
}
