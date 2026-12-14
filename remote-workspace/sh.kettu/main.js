// @ts-check
// Kettu Tier 2 QuickJS bridge & management UI for Remote Workspace.
// Runs inside Kettu's sandboxed plugin runtime (no filesystem/shell/URL/TextEncoder globals).
// - Displays paired Kettu hosts, local bridge status, and quick-start commands on the plugin page.
// - Relays encrypted frames between a local `remote-workspace --kettu-bus` loopback daemon and
//   Kettu's built-in `remote.stream.send` / `remote.message` Data Lane (official Kettu Relay).

/** @type {string | null} */
let busSocketId = null
/** @type {'off' | 'connecting' | 'connected' | 'error'} */
let busState = 'off'
/** @type {string | null} */
let busError = null
/** @type {Record<string, unknown> | null} */
let lastDaemonStatus = null
let forwardedOut = 0
let forwardedIn = 0

/**
 * Normalizes a configured loopback URL (`http://127.0.0.1:48720`) into a WebSocket URL.
 * QuickJS sandbox does not provide the global `URL` constructor, so parse strictly by prefix.
 * @param {string} raw
 * @returns {string | null}
 */
function toWsUrl(raw) {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return null
  const withoutTrailing = trimmed.replace(/\/+$/, '')
  if (withoutTrailing.startsWith('http://')) {
    return 'ws://' + withoutTrailing.slice(7) + '/kettu-bus'
  }
  if (withoutTrailing.startsWith('https://')) {
    return 'wss://' + withoutTrailing.slice(8) + '/kettu-bus'
  }
  if (withoutTrailing.startsWith('ws://') || withoutTrailing.startsWith('wss://')) {
    return withoutTrailing.endsWith('/kettu-bus') ? withoutTrailing : withoutTrailing + '/kettu-bus'
  }
  return null
}

/** @returns {Promise<'en' | 'zh-CN'>} */
async function locale() {
  try {
    const value = await kettu.call('app.locale')
    return value === 'zh-CN' ? 'zh-CN' : 'en'
  } catch {
    return 'en'
  }
}

/**
 * @param {'en' | 'zh-CN'} lang
 * @param {string} en
 * @param {string} zh
 */
function pick(lang, en, zh) {
  return lang === 'zh-CN' ? zh : en
}

async function listHosts() {
  try {
    return await kettu.call('remote.hosts.list')
  } catch {
    return []
  }
}

async function updateStatusLine() {
  const lang = await locale()
  if (busState === 'connected') {
    const label = pick(
      lang,
      `Kettu Bus connected (out ${forwardedOut} / in ${forwardedIn})`,
      `Kettu 中继通道已连接（发出 ${forwardedOut} / 收到 ${forwardedIn}）`,
    )
    await kettu.call('status.set', label)
  } else if (busState === 'error' && busError) {
    await kettu.call('status.set', busError.slice(0, 120))
  } else {
    await kettu.call('status.set', null)
  }
}

async function connectBus() {
  const rawUrl = String((await kettu.call('settings.get', 'bridgeUrl')) || '').trim()
  const wsUrl = toWsUrl(rawUrl)
  if (!wsUrl) {
    busState = 'off'
    busError = null
    await updateStatusLine()
    return { connected: false, reason: 'bridgeUrl not configured' }
  }

  const token = await kettu.call('settings.secret', 'bridgeToken')
  if (busSocketId) {
    try {
      await kettu.call('network.ws.close', { id: busSocketId, code: 1000, reason: 'Reconnecting' })
    } catch {
      // ignore close errors
    }
    busSocketId = null
  }

  busState = 'connecting'
  busError = null
  try {
    /** @type {Record<string, string>} */
    const headers = {}
    if (token) headers.Authorization = 'Bearer ' + token
    const res = await kettu.call('network.ws.open', { url: wsUrl, headers })
    busSocketId = res.id
    return { connected: true, socketId: res.id }
  } catch (err) {
    busState = 'error'
    busError = err instanceof Error ? err.message : String(err)
    await updateStatusLine()
    return { connected: false, error: busError }
  }
}

kettu.on('network.ws.open', async (ev) => {
  if (ev.id !== busSocketId) return
  busState = 'connected'
  busError = null
  try {
    await kettu.call('network.ws.send', {
      id: ev.id,
      data: JSON.stringify({ type: 'status_query', id: 'init' }),
      encoding: 'text',
    })
  } catch {
    // ignore
  }
  await updateStatusLine()
})

kettu.on('network.ws.message', async (ev) => {
  if (ev.id !== busSocketId || ev.encoding !== 'text') return
  /** @type {any} */
  let msg
  try {
    msg = JSON.parse(ev.data)
  } catch {
    return
  }
  if (msg.type === 'send_remote' && typeof msg.hostId === 'string' && typeof msg.connId === 'string') {
    try {
      await kettu.call('remote.stream.send', {
        hostId: msg.hostId,
        channel: 'ws-bridge',
        payload: { type: 'frame', connId: msg.connId, b64: msg.b64 },
      })
      forwardedOut += 1
    } catch (err) {
      busError = err instanceof Error ? err.message : String(err)
      await updateStatusLine()
    }
    return
  }
  if (msg.type === 'close_remote' && typeof msg.hostId === 'string' && typeof msg.connId === 'string') {
    try {
      await kettu.call('remote.stream.send', {
        hostId: msg.hostId,
        channel: 'ws-bridge',
        payload: { type: 'close', connId: msg.connId },
      })
    } catch {
      // ignore peer offline on close
    }
    return
  }
  if (msg.type === 'status_reply' && msg.status && typeof msg.status === 'object') {
    lastDaemonStatus = msg.status
  }
})

kettu.on('network.ws.close', async (ev) => {
  if (ev.id !== busSocketId) return
  busSocketId = null
  busState = 'off'
  await updateStatusLine()
})

kettu.on('network.ws.error', async (ev) => {
  if (ev.id !== busSocketId) return
  busState = 'error'
  busError = ev.message
  await updateStatusLine()
})

kettu.on('remote.message', async (ev) => {
  if (ev.channel !== 'ws-bridge') return
  if (!busSocketId || busState !== 'connected') {
    await connectBus()
  }
  if (!busSocketId || busState !== 'connected') return

  /** @type {any} */
  const payload = ev.payload
  if (!payload || typeof payload !== 'object') return

  if (payload.type === 'frame' && typeof payload.connId === 'string' && typeof payload.b64 === 'string') {
    await kettu.call('network.ws.send', {
      id: busSocketId,
      data: JSON.stringify({
        type: 'remote_frame',
        fromHostId: ev.fromHostId,
        connId: payload.connId,
        b64: payload.b64,
      }),
      encoding: 'text',
    })
    forwardedIn += 1
  } else if (payload.type === 'close' && typeof payload.connId === 'string') {
    await kettu.call('network.ws.send', {
      id: busSocketId,
      data: JSON.stringify({
        type: 'remote_close',
        fromHostId: ev.fromHostId,
        connId: payload.connId,
      }),
      encoding: 'text',
    })
  }
})

kettu.on('view.data', async (req) => {
  if (req.view !== 'status') return
  const lang = await locale()
  const hosts = await listHosts()
  const bridgeUrl = String((await kettu.call('settings.get', 'bridgeUrl')) || '').trim()
  const relayLink = String((await kettu.call('settings.get', 'relayLink')) || '').trim()
  const onlineHosts = hosts.filter((h) => h.online)

  /** @type {{ label: string; value: string }[]} */
  const fields = [
    {
      label: pick(lang, 'Kettu Bus bridge', 'Kettu 中继通道桥'),
      value:
        busState === 'connected'
          ? pick(lang, `Connected (${bridgeUrl})`, `已连接（${bridgeUrl}）`)
          : busState === 'error'
            ? pick(lang, `Error: ${busError || 'connection failed'}`, `出错：${busError || '连接失败'}`)
            : bridgeUrl
              ? pick(lang, `Configured, not connected (${bridgeUrl})`, `已配置，未连接（${bridgeUrl}）`)
              : pick(
                  lang,
                  'Not configured (optional; only needed to reuse official Kettu Relay)',
                  '未配置（可选，仅在复用 Kettu 官方中继时需要填写）',
                ),
    },
    {
      label: pick(lang, 'Paired hosts', '已配对主机'),
      value:
        hosts.length === 0
          ? pick(lang, 'No paired hosts found', '暂未发现已配对主机')
          : `${onlineHosts.length}/${hosts.length} ` +
            pick(lang, 'online: ', '在线：') +
            hosts.map((h) => `${h.name} (${h.platform}${h.online ? ', online' : ', offline'})`).join(', '),
    },
    {
      label: pick(lang, 'Step 1 (Local computer)', '第一步（本地项目所在电脑）'),
      value: relayLink
        ? `node remote-workspace/bin/remote-workspace.mjs serve /path/to/project --relay "${relayLink}" --exec-policy safe`
        : 'node remote-workspace/bin/remote-workspace.mjs serve /path/to/project --relay "<kettu-relay-link>" --exec-policy safe',
    },
    {
      label: pick(lang, 'Step 2 (Mac Mini / Remote)', '第二步（Mac Mini / 远端 Claude Code）'),
      value: 'node remote-workspace/bin/remote-workspace.mjs mount "<pair-link>" ~/kettu-remote-workspaces/my-project',
    },
  ]

  if (lastDaemonStatus) {
    fields.push({
      label: pick(lang, 'Local daemon status', '本机守护进程状态'),
      value: JSON.stringify(lastDaemonStatus),
    })
  }

  return {
    kind: /** @type {const} */ ('detail'),
    title: pick(lang, 'Remote Workspace Bridge', '反向远程工作区'),
    subtitle: pick(
      lang,
      'Develop your local project from Claude Code running on another computer via encrypted sync + local_exec MCP.',
      '让远端电脑上的 Claude Code 通过端到端加密实时镜像与受控本地命令桥开发你本机的项目。',
    ),
    fields,
  }
})

kettu.on('action.run', async (req) => {
  if (req.action !== 'reconnect_bus') return
  const lang = await locale()
  const res = await connectBus()
  if (res.connected) {
    return {
      notice: pick(lang, 'Connected to local Remote Workspace bridge.', '已连接到本机反向远程工作区桥接服务。'),
    }
  }
  return {
    error: pick(
      lang,
      `Bridge did not connect: ${res.error || res.reason || 'unknown error'}`,
      `未能连接桥接服务：${res.error || res.reason || '未知错误'}`,
    ),
  }
})

/** Agent tool: inspect Kettu Bus bridge & paired hosts. */
async function bridge_status() {
  const hosts = await listHosts()
  const bridgeUrl = String((await kettu.call('settings.get', 'bridgeUrl')) || '').trim()
  return {
    busState,
    busError,
    bridgeUrl: bridgeUrl || null,
    forwardedOut,
    forwardedIn,
    daemonStatus: lastDaemonStatus,
    pairedHosts: hosts,
  }
}

/** Agent tool: list paired Kettu hosts. */
async function bridge_hosts() {
  return { hosts: await listHosts() }
}

module.exports = { bridge_status, bridge_hosts }
