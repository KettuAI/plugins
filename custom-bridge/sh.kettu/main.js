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
 * }} BridgeInbound
 * @typedef {{
 *   id: string
 *   gen: number
 *   endpoint: string
 *   token: string
 *   mode: 'ws' | 'poll'
 *   identity: { id: string; label: string }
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
 * Who the bridge is: the id and name its `/health` answers, else its address.
 * @param {string} endpoint @param {string} body
 */
function identityFrom(endpoint, body) {
  /** @type {{ id?: unknown; name?: unknown }} */
  let health = {}
  try {
    health = JSON.parse(body)
  } catch {
    // A bridge may answer /health with plain text.
  }
  const id = typeof health.id === 'string' || typeof health.id === 'number' ? String(health.id) : endpoint
  const label = typeof health.name === 'string' && health.name.trim() ? health.name.trim() : endpoint
  return { id: id.slice(0, 200), label: label.slice(0, 120) }
}

/** @param {string} endpoint @param {string} token */
async function checkHealth(endpoint, token) {
  const res = await kettu.call('network.fetch', `${endpoint}/health`, {
    method: 'GET',
    headers: authHeaders(token),
    timeoutMs: 10_000,
  })
  if (res.status < 200 || res.status >= 300) throw new Error(`Bridge /health returned HTTP ${res.status}`)
  return identityFrom(endpoint, res.body)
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
    console.warn(`Could not report Custom Bridge status: ${errorMessage(error)}`)
  }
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
    ...(files.length > 0 ? { files } : {}),
  })
}

/** @param {Connection} conn @param {number} gen */
async function connectWs(conn, gen) {
  if (!isCurrent(conn, gen)) return
  await closeSocket(conn)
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
      await reportStatus(conn.id, 'connected', conn.endpoint, conn.identity)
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
  await reportStatus(conn.id, 'connected', conn.endpoint, conn.identity)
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
    identity: { id: endpoint, label: endpoint },
    socketId: null,
    connected: false,
    retryDelayMs: RETRY_MIN_MS,
    timerId: null,
    pollCursor: '',
  }
  connections.set(conn.id, conn)
  await reportStatus(conn.id, 'connecting', null)
  try {
    conn.identity = await checkHealth(endpoint, token)
  } catch (error) {
    console.warn(`Custom Bridge /health failed: ${errorMessage(error)}`)
  }
  if (!isCurrent(conn, conn.gen)) return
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
    return { ok: true, identity: await checkHealth(endpoint, token) }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
})

kettu.on('botChannel.reply', async (event) => {
  if (event.channel !== CHANNEL) return
  if (!event.connection) throw new Error('No bridge connection to reply on')
  const replyPayload = {
    type: 'reply',
    connection: event.connection,
    botId: event.botId,
    botName: event.botName,
    botHandle: event.botHandle,
    chatId: event.chatId,
    threadId: event.threadId,
    messageId: event.messageId,
    deliveryId: event.deliveryId,
    replyMode: event.replyMode,
    ...event.payload,
  }
  const conn = connections.get(event.connection)
  if (conn?.socketId && conn.connected) {
    await kettu.call('network.ws.send', { id: conn.socketId, data: JSON.stringify(replyPayload) })
    return
  }
  const { endpoint, token } = conn ?? (await readConfig(event.connection))
  if (!endpoint) throw new Error('Missing bridge endpoint URL')
  const res = await kettu.call('network.fetch', `${endpoint}/reply`, {
    method: 'POST',
    headers: authHeaders(token, true),
    body: JSON.stringify(replyPayload),
    timeoutMs: 15_000,
  })
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Bridge /reply failed with HTTP ${res.status}`)
  }
})
