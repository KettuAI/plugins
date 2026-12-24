// @ts-check

/**
 * Reference Bot channel plugin using `network.custom` to talk to any self-hosted HTTP or
 * WebSocket bridge. Each Bot connects to its own bridge address; one process holds them all.
 *
 * @typedef {{
 *   id: string
 *   chatId: string
 *   threadId?: string | null
 *   messageId?: string | null
 *   senderId: string
 *   senderLabel?: string
 *   isDirect?: boolean
 *   text?: string
 *   chatTitle?: string | null
 *   quoted?: { authorLabel?: string; text?: string } | null
 *   files?: { name?: string; base64?: string }[]
 *   externalUrl?: string | null
 *   deliveryId?: string | null
 *   key?: string | number | null
 *   keyTitle?: string | null
 *   role?: string | null
 *   fromBot?: boolean
 * }} BridgeInbound
 * @typedef {import('../../types/index').PluginManifestBotChannelRole} Role
 * @typedef {import('../../types/index').BotOutboundFile} OutboundFile
 * @typedef {{ identity: { id: string; label: string }; roles: Role[]; takesFiles: boolean; takesSends: boolean }} Health
 * @typedef {{
 *   id: string
 *   gen: number
 *   endpoint: string
 *   token: string
 *   mode: 'ws' | 'poll'
 *   health: Health
 *   healthRead: boolean
 *   knowsRoles: boolean
 *   socketId: string | null
 *   connected: boolean
 *   retryDelayMs: number
 *   timerId: number | null
 *   pollCursor: string
 * }} Connection
 */

const CHANNEL = 'custom'
const RETRY_MIN_MS = 2_000
const RETRY_MAX_MS = 30_000
const MAX_FILES = 5
const UPLOAD_TIMEOUT_MS = 60_000
/** The longest pause a bridge may ask for that a message waits out. */
const RATE_LIMIT_MAX_WAIT_MS = 15_000
const MAX_REASON_CHARS = 300
// What Kettu takes of a role; one it would refuse is left out here, so the others still count.
const MAX_ROLES = 24
const ROLE_ID = /^[a-z][a-z0-9-]{0,39}$/
const ROLE_TITLE_CHARS = 40
const ROLE_DESCRIPTION_CHARS = 200
const ROLE_ACCESS = ['ignore', 'ask', 'act']

/** @type {Map<string, Connection>} Running connections by id, one per Bot. */
const connections = new Map()
/** @type {Map<string, string>} socket id to connection id */
const socketOwners = new Map()
let generation = 0

/** @param {unknown} error */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/** @param {string} raw */
function normalizeBase(raw) {
  return raw.trim().replace(/\/+$/, '')
}

/** @param {string} connectionId */
async function readConfig(connectionId) {
  const creds = await kettu.call('bots.credentials', { channel: CHANNEL, connection: connectionId })
  return {
    endpoint: normalizeBase(creds.endpoint ?? ''),
    token: (creds.token ?? '').trim(),
    mode: /** @type {'ws' | 'poll'} */ ((creds.mode ?? '').trim() === 'poll' ? 'poll' : 'ws'),
  }
}

/** @param {string} token @param {boolean} [json] */
function authHeaders(token, json = false) {
  /** @type {Record<string, string>} */
  const headers = {}
  if (json) headers['content-type'] = 'application/json'
  if (token) headers.authorization = `Bearer ${token}`
  return headers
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

/** Whether a role's text is one line or one per language, none too long. @param {unknown} value @param {number} max */
function isRoleText(value, max) {
  const texts = typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.values(value) : [value]
  return texts.length > 0 && texts.every((text) => typeof text === 'string' && text.trim() && text.length <= max)
}

/** What is wrong with a role a bridge lists; null when nothing is. @param {any} role */
function roleProblem(role) {
  if (typeof role?.id !== 'string' || !ROLE_ID.test(role.id)) return 'its id is not lower-case letters, digits and hyphens'
  if (role.title === undefined ? role.id !== 'owner' : !isRoleText(role.title, ROLE_TITLE_CHARS)) {
    return `it needs a title of at most ${ROLE_TITLE_CHARS} characters`
  }
  if (role.description !== undefined && !isRoleText(role.description, ROLE_DESCRIPTION_CHARS)) {
    return `its description is no text of at most ${ROLE_DESCRIPTION_CHARS} characters`
  }
  if (!ROLE_ACCESS.includes(role.default)) return `its default is none of ${ROLE_ACCESS.join(', ')}`
  const { choices } = role
  if (choices === undefined) return null
  const listed = Array.isArray(choices) && choices.every((choice) => ROLE_ACCESS.includes(choice))
  return listed && choices.includes(role.default) ? null : 'its choices leave out its default or name something else'
}

/** The roles in a bridge's `/health`, without those Kettu would refuse. @param {unknown} listed @returns {Role[]} */
function rolesFrom(listed) {
  if (!Array.isArray(listed)) return []
  /** @type {Role[]} */
  const roles = []
  for (const role of listed.slice(0, MAX_ROLES)) {
    const problem = roles.some((other) => other.id === role?.id) ? 'its id is listed twice' : roleProblem(role)
    if (problem) {
      console.warn(`Custom Bridge left out the role ${JSON.stringify(role?.id ?? null)}: ${problem}`)
      continue
    }
    const { id, title, description, default: suggested, choices } = role
    roles.push({ id, title, description, default: suggested, choices })
  }
  return roles
}

/**
 * What the bridge says about itself in `/health`: its id and name, else its address, the roles
 * people have there, and whether it takes files and messages the Bot sends of its own.
 * @param {string} endpoint @param {string} body @returns {Health}
 */
function healthFrom(endpoint, body) {
  /** @type {{ id?: unknown; name?: unknown; roles?: unknown; files?: unknown; send?: unknown } | null} */
  let health = null
  try {
    health = JSON.parse(body)
  } catch {
    // A bridge may answer /health with plain text.
  }
  const id = typeof health?.id === 'string' || typeof health?.id === 'number' ? String(health.id) : endpoint
  const label = typeof health?.name === 'string' && health.name.trim() ? health.name.trim() : endpoint
  return {
    identity: { id: id.slice(0, 200), label: label.slice(0, 120) },
    roles: rolesFrom(health?.roles),
    takesFiles: health?.files === true,
    takesSends: health?.send === true,
  }
}

/** @param {string} endpoint @param {string} token */
async function checkHealth(endpoint, token) {
  const res = await kettu.call('network.fetch', `${endpoint}/health`, {
    method: 'GET',
    headers: authHeaders(token),
    timeoutMs: 10_000,
  })
  if (res.status < 200 || res.status >= 300) throw new Error(`Bridge /health returned HTTP ${res.status}`)
  return healthFrom(endpoint, res.body)
}

/**
 * Reads what may have changed since the last connection. A bridge without `/health` keeps working.
 * @param {Connection} conn
 */
async function prepare(conn) {
  try {
    conn.health = await checkHealth(conn.endpoint, conn.token)
    conn.healthRead = true
  } catch (error) {
    console.warn(`Custom Bridge /health failed: ${errorMessage(error)}`)
  }
  conn.knowsRoles = await hostKnowsRoles(conn.id)
}

/**
 * @param {string} connectionId
 * @param {import('../../types/index').BotChannelConnectionState} state
 * @param {string | null} [detail]
 * @param {{ identity?: { id: string; label: string }; roles?: Role[] }} [extra]
 */
async function reportStatus(connectionId, state, detail = null, extra = {}) {
  try {
    await kettu.call('bots.channelStatus', {
      channel: CHANNEL,
      connection: connectionId,
      state,
      detail,
      ...extra,
    })
  } catch (error) {
    console.warn(`Could not report Custom Bridge status: ${errorMessage(error)}`)
  }
}

/** @param {Connection} conn */
function reportConnected(conn) {
  const { identity, roles } = conn.health
  // An empty list takes back the roles an earlier connection had.
  return reportStatus(conn.id, 'connected', conn.endpoint, { identity, ...(conn.healthRead ? { roles } : {}) })
}

/** @param {Connection} conn */
function clearTimer(conn) {
  if (conn.timerId !== null) {
    clearTimeout(conn.timerId)
    conn.timerId = null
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

/** @param {Connection} conn @param {number} gen @param {() => void} retry */
function backOff(conn, gen, retry) {
  clearTimer(conn)
  const delay = conn.retryDelayMs
  conn.retryDelayMs = Math.min(RETRY_MAX_MS, conn.retryDelayMs * 2)
  conn.timerId = setTimeout(() => {
    conn.timerId = null
    if (isCurrent(conn, gen)) retry()
  }, delay)
}

/** @param {Connection} conn @param {BridgeInbound} msg */
async function deliverInbound(conn, msg) {
  if (!msg || !msg.id || !msg.chatId || !msg.senderId) return
  if (msg.fromBot === true && !conn.knowsRoles) return
  const files = Array.isArray(msg.files)
    ? msg.files
        .filter((file) => typeof file?.name === 'string' && typeof file.base64 === 'string')
        .slice(0, MAX_FILES)
        .map((file) => ({ name: String(file.name), base64: String(file.base64) }))
    : []
  const text = typeof msg.text === 'string' ? msg.text : ''
  if (!text && files.length === 0) return
  const quoted =
    msg.quoted && typeof msg.quoted.authorLabel === 'string' && typeof msg.quoted.text === 'string'
      ? { authorLabel: msg.quoted.authorLabel, text: msg.quoted.text }
      : null
  await kettu.call('bots.inbound', {
    channel: CHANNEL,
    connection: conn.id,
    dedupId: `custom:${msg.id}`,
    chatId: String(msg.chatId),
    threadId: msg.threadId ?? null,
    messageId: msg.messageId ?? null,
    senderId: String(msg.senderId),
    senderLabel: msg.senderLabel || String(msg.senderId),
    isDirect: msg.isDirect !== false,
    text,
    chatTitle: msg.chatTitle ?? null,
    quoted,
    externalUrl: msg.externalUrl ?? null,
    deliveryId: msg.deliveryId ?? null,
    ...(msg.key ? { key: String(msg.key), keyTitle: msg.keyTitle ?? null } : {}),
    ...(msg.role ? { role: String(msg.role) } : {}),
    ...(msg.fromBot === true ? { fromBot: true } : {}),
    ...(files.length > 0 ? { files } : {}),
  })
}

/** @param {Connection} conn @param {number} gen */
async function connectWs(conn, gen) {
  if (!isCurrent(conn, gen)) return
  await closeSocket(conn)
  await prepare(conn)
  if (!isCurrent(conn, gen)) return
  try {
    const opened = await kettu.call('network.ws.open', {
      url: `${conn.endpoint.replace(/^http/i, 'ws')}/ws`,
      headers: authHeaders(conn.token),
    })
    if (!isCurrent(conn, gen)) {
      await kettu.call('network.ws.close', { id: opened.id, code: 1000 }).catch(() => {})
      return
    }
    conn.socketId = opened.id
    socketOwners.set(opened.id, conn.id)
  } catch (error) {
    if (!isCurrent(conn, gen)) return
    await reportStatus(conn.id, 'reconnecting', errorMessage(error))
    backOff(conn, gen, () => void connectWs(conn, gen))
  }
}

/** @param {Connection} conn @param {number} gen */
async function pollOnce(conn, gen) {
  if (!isCurrent(conn, gen)) return
  if (!conn.connected) {
    await prepare(conn)
    if (!isCurrent(conn, gen)) return
  }
  try {
    const url = conn.pollCursor
      ? `${conn.endpoint}/poll?cursor=${encodeURIComponent(conn.pollCursor)}`
      : `${conn.endpoint}/poll`
    const res = await kettu.call('network.fetch', url, {
      method: 'GET',
      headers: authHeaders(conn.token),
      timeoutMs: 25_000,
    })
    if (!isCurrent(conn, gen)) return
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`)

    if (!conn.connected) {
      conn.retryDelayMs = RETRY_MIN_MS
      conn.connected = true
      await reportConnected(conn)
    }
    /** @type {{ cursor?: string; messages?: BridgeInbound[] }} */
    const body = res.body ? JSON.parse(res.body) : {}
    if (typeof body.cursor === 'string' && body.cursor !== conn.pollCursor) {
      conn.pollCursor = body.cursor
      await kettu.call('storage.set', `cursor:${conn.id}`, conn.pollCursor).catch(() => {})
    }
    for (const item of Array.isArray(body.messages) ? body.messages : []) {
      await deliverInbound(conn, item)
    }
    if (isCurrent(conn, gen)) {
      clearTimer(conn)
      conn.timerId = setTimeout(() => {
        conn.timerId = null
        void pollOnce(conn, gen)
      }, 200)
    }
  } catch (error) {
    if (!isCurrent(conn, gen)) return
    conn.connected = false
    await reportStatus(conn.id, 'reconnecting', errorMessage(error))
    backOff(conn, gen, () => void pollOnce(conn, gen))
  }
}

/** @param {string} connectionId */
async function stopConnection(connectionId) {
  const conn = connections.get(connectionId)
  if (!conn) return
  connections.delete(connectionId)
  clearTimer(conn)
  await closeSocket(conn)
}

kettu.on('network.ws.open', async ({ id }) => {
  const conn = connectionOfSocket(id)
  if (!conn) return
  conn.connected = true
  conn.retryDelayMs = RETRY_MIN_MS
  await reportConnected(conn)
})

kettu.on('network.ws.message', async ({ id, data }) => {
  const conn = connectionOfSocket(id)
  if (!conn) return
  try {
    const parsed = /** @type {{ type?: string } & Partial<BridgeInbound>} */ (JSON.parse(data))
    if (parsed.type === 'inbound') {
      await deliverInbound(conn, /** @type {BridgeInbound} */ (parsed))
    }
  } catch (error) {
    console.warn(`Custom Bridge message ignored: ${errorMessage(error)}`)
  }
})

kettu.on('network.ws.close', ({ id, reason }) => {
  const conn = connectionOfSocket(id)
  socketOwners.delete(id)
  if (!conn) return
  conn.socketId = null
  conn.connected = false
  const gen = conn.gen
  void reportStatus(conn.id, 'reconnecting', reason || 'Connection closed')
  backOff(conn, gen, () => void connectWs(conn, gen))
})

kettu.on('botChannel.start', async ({ channel, connection }) => {
  if (channel !== CHANNEL) return
  if (!connection) {
    console.warn('Custom Bridge started without a connection; this Kettu is too old for the plugin')
    return
  }
  await stopConnection(connection.id)
  const { endpoint, token, mode } = await readConfig(connection.id)
  if (!endpoint) {
    await reportStatus(connection.id, 'error', 'Missing bridge endpoint URL')
    return
  }
  /** @type {Connection} */
  const conn = {
    id: connection.id,
    gen: ++generation,
    endpoint,
    token,
    mode,
    health: healthFrom(endpoint, ''),
    healthRead: false,
    knowsRoles: false,
    socketId: null,
    connected: false,
    retryDelayMs: RETRY_MIN_MS,
    timerId: null,
    pollCursor: '',
  }
  connections.set(conn.id, conn)
  await reportStatus(conn.id, 'connecting', null)
  if (mode === 'poll') {
    const saved = await kettu.call('storage.get', `cursor:${conn.id}`).catch(() => null)
    if (typeof saved === 'string') conn.pollCursor = saved
    void pollOnce(conn, conn.gen)
  } else {
    await connectWs(conn, conn.gen)
  }
})

kettu.on('botChannel.stop', async ({ channel, connection }) => {
  if (channel !== CHANNEL || !connection) return
  await stopConnection(connection)
  await reportStatus(connection, 'off', null)
})

kettu.on('botChannel.test', async ({ channel, connection }) => {
  if (channel !== CHANNEL) return undefined
  if (!connection) return { ok: false, error: 'Update Kettu to connect a bridge to a Bot.' }
  const { endpoint, token } = await readConfig(connection.id)
  if (!endpoint) return { ok: false, error: 'Missing bridge endpoint URL.' }
  try {
    const { identity, roles } = await checkHealth(endpoint, token)
    return { ok: true, identity, ...(roles.length > 0 ? { roles } : {}) }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
})

/**
 * Sends a reply over the open WebSocket, else to `/reply`.
 * @param {Connection | undefined} conn @param {{ endpoint: string; token: string }} bridge
 * @param {Record<string, unknown>} reply
 */
async function sendReply(conn, { endpoint, token }, reply) {
  if (conn?.socketId && conn.connected) {
    await kettu.call('network.ws.send', { id: conn.socketId, data: JSON.stringify(reply) })
    return
  }
  const res = await kettu.call('network.fetch', `${endpoint}/reply`, {
    method: 'POST',
    headers: authHeaders(token, true),
    body: JSON.stringify(reply),
    timeoutMs: 15_000,
  })
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Bridge /reply failed with HTTP ${res.status}`)
  }
}

/**
 * Posts one file to `/files`, with where it goes beside it.
 * @param {{ endpoint: string; token: string }} bridge @param {OutboundFile} file
 * @param {Record<string, string | null | undefined>} place
 */
async function sendFile({ endpoint, token }, file, place) {
  /** @type {Record<string, string>} */
  const fields = { kind: file.kind }
  for (const [name, value] of Object.entries(place)) if (value) fields[name] = value
  const res = await kettu.call('network.upload', {
    url: `${endpoint}/files`,
    headers: authHeaders(token),
    timeoutMs: UPLOAD_TIMEOUT_MS,
    file: { handle: file.handle, field: 'file' },
    fields,
  })
  if (res.status < 200 || res.status >= 300) throw new Error(`Bridge /files failed with HTTP ${res.status}`)
}

/** The bridge refused a message; `limited` when only for now. */
class SendRefused extends Error {
  /** @param {string} message @param {boolean} limited */
  constructor(message, limited) {
    super(message)
    this.limited = limited
  }
}

/**
 * Posts a message the Bot sends of its own to `/send`, which says whether it arrived, and gives its
 * id. A bridge that asks for a short pause is asked once more; one that failed in another way is
 * not, since the message may have arrived.
 * @param {{ endpoint: string; token: string }} bridge @param {Record<string, unknown>} message
 * @returns {Promise<string | undefined>}
 */
async function postSend({ endpoint, token }, message, retry = true) {
  const res = await kettu.call('network.fetch', `${endpoint}/send`, {
    method: 'POST',
    headers: authHeaders(token, true),
    body: JSON.stringify(message),
    timeoutMs: 15_000,
  })
  /** @type {{ ok?: unknown; messageId?: unknown; error?: unknown } | null} */
  let answer = null
  try {
    answer = JSON.parse(res.body)
  } catch {
    // The status says enough.
  }
  const limited = res.status === 429
  const pauseMs = Math.max(1, Number(res.headers['retry-after']) || 0) * 1000
  if (limited && retry && pauseMs <= RATE_LIMIT_MAX_WAIT_MS) {
    await new Promise((resolve) => setTimeout(() => resolve(undefined), pauseMs))
    return postSend({ endpoint, token }, message, false)
  }
  if (res.status < 200 || res.status >= 300 || answer?.ok === false) {
    const reason = typeof answer?.error === 'string' ? answer.error.trim().slice(0, MAX_REASON_CHARS) : ''
    throw new SendRefused(reason || `Bridge /send failed with HTTP ${res.status}`, limited)
  }
  const id = answer?.messageId
  return typeof id === 'string' || typeof id === 'number' ? String(id) : undefined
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
  if (!event.connection) throw new Error('No bridge connection to reply on')
  const conn = connections.get(event.connection)
  const bridge = conn ?? (await readConfig(event.connection))
  if (!bridge.endpoint) throw new Error('Missing bridge endpoint URL')

  const { files = [], ...payload } = event.payload
  const place = {
    connection: event.connection,
    botId: event.botId,
    chatId: event.chatId,
    threadId: event.threadId,
    messageId: event.messageId,
    deliveryId: event.deliveryId,
  }
  /** @param {Record<string, unknown>} content */
  const send = (content) =>
    sendReply(conn, bridge, {
      type: 'reply',
      ...place,
      botName: event.botName,
      botHandle: event.botHandle,
      replyMode: event.replyMode,
      ...content,
    })

  let takesFiles = false
  if (files.length > 0) {
    const health = conn?.health ?? (await checkHealth(bridge.endpoint, bridge.token).catch(() => null))
    takesFiles = health?.takesFiles === true
  }
  if (files.length > 0 && !takesFiles) {
    const line = await unsentLine(files.map((file) => file.name))
    payload.body = payload.body ? `${payload.body}\n\n${line}` : line
  }
  const hasText = Boolean(payload.body || payload.title || payload.meta) || files.length === 0
  if (hasText) await send(payload)
  if (!takesFiles) return

  /** @type {string[]} */
  const unsent = []
  for (const file of files) {
    try {
      await sendFile(bridge, file, place)
    } catch (error) {
      console.warn(`Could not send ${file.name} to the bridge: ${errorMessage(error)}`)
      unsent.push(file.name)
    }
  }
  if (unsent.length === 0) return
  try {
    await send({ body: await unsentLine(unsent), status: payload.status })
  } catch (error) {
    // The answer itself is there, so the reply did not fail.
    if (!hasText) throw error
    console.warn(`Could not say which files are missing: ${errorMessage(error)}`)
  }
})

kettu.on('botChannel.send', async (event) => {
  if (event.channel !== CHANNEL) return undefined
  if (!event.connection) return { ok: false, error: 'No bridge connection to send on' }
  try {
    const conn = connections.get(event.connection)
    const bridge = conn ?? (await readConfig(event.connection))
    if (!bridge.endpoint) return { ok: false, error: 'Missing bridge endpoint URL' }
    const health = conn?.healthRead ? conn.health : await checkHealth(bridge.endpoint, bridge.token)
    if (!health.takesSends) {
      const error = 'This bridge can only answer messages: its /health does not say "send": true.'
      return { ok: false, code: 'unsupported', error }
    }

    const { files = [], ...payload } = event.payload
    const place = {
      connection: event.connection,
      botId: event.botId,
      chatId: event.chatId,
      threadId: event.threadId,
    }
    const about = {
      type: 'send',
      ...place,
      isDirect: event.isDirect,
      botName: event.botName,
      botHandle: event.botHandle,
    }
    if (files.length > 0 && !health.takesFiles) {
      payload.body = `${payload.body}\n\n${await unsentLine(files.map((file) => file.name))}`
    }
    const messageId = await postSend(bridge, { ...about, ...payload })

    /** @type {string[]} */
    const unsent = []
    for (const file of health.takesFiles ? files : []) {
      try {
        await sendFile(bridge, file, place)
      } catch (error) {
        console.warn(`Could not send ${file.name} to the bridge: ${errorMessage(error)}`)
        unsent.push(file.name)
      }
    }
    if (unsent.length > 0) {
      // The message itself is there, so it did not fail.
      await postSend(bridge, { ...about, body: await unsentLine(unsent) }).catch((error) =>
        console.warn(`Could not say which files are missing: ${errorMessage(error)}`),
      )
    }
    return { ok: true, messageId }
  } catch (error) {
    const limited = error instanceof SendRefused && error.limited
    return { ok: false, error: errorMessage(error), ...(limited ? { code: 'rate_limited' } : {}) }
  }
})
