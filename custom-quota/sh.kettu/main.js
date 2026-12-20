// @ts-check
/// <reference path="../../types/index.d.ts" />

/**
 * @typedef {import('../../types/index.d.ts').DetailViewData} DetailViewData
 * @typedef {import('../../types/index.d.ts').ExternalQuotaCardInput} ExternalQuotaCardInput
 * @typedef {import('../../types/index.d.ts').ExternalQuotaResponse} ExternalQuotaResponse
 * @typedef {import('../../types/index.d.ts').PluginProviderSummary} PluginProviderSummary
 */

// Official reference implementation for Kettu's Tier 2 `quotaSource` extension point.
// Fetches read-only plan quotas from any self-hosted, local, or custom HTTP(S) endpoint
// returning Kettu v1 external quota JSON, auto-links matching Kettu Model Providers via
// `providers.list`, and demonstrates zero-PII SHA-256 identity hashing via `crypto.sha256`.

'use strict'

const FETCH_TIMEOUT_MS = 8000
const QUOTA_ACCOUNT_HASH_PREFIX = 'kettu:quota-account:v1\0'
const QUOTA_IDENTITY_HASH_RE = /^[0-9a-f]{64}$/i
const UNSAFE_HEADER_RE = /[\r\n\u0000-\u001f\u007f]/

/** @type {Record<string, string>} */
const BRAND_ALIASES = {
  claude: 'claude',
  'claude-code': 'claude',
  anthropic: 'claude',
  codex: 'codex',
  openai: 'codex',
  chatgpt: 'codex',
  antigravity: 'antigravity',
  agy: 'antigravity',
  'agy-cli': 'antigravity',
  gemini: 'gemini',
  'gemini-cli': 'gemini',
  google: 'gemini',
  copilot: 'copilot',
  'github-copilot': 'copilot',
  'copilot-cli': 'copilot',
  deepseek: 'deepseek',
  kimi: 'kimi',
  'kimi-code': 'kimi',
  glm: 'glm',
  zhipu: 'glm',
  grok: 'grok',
  'grok-build': 'grok',
  minimax: 'minimax',
  'minimax-code': 'minimax',
  qwen: 'qwen',
  'qwen-code': 'qwen',
  qoder: 'qoder',
  'qoder-cn': 'qoder-cn',
  cursor: 'cursor',
  'cursor-cli': 'cursor',
}

/**
 * @typedef {{
 *   ok: boolean
 *   at: number
 *   url: string
 *   cardCount: number
 *   matchedProviderName: string | null
 *   error: string | null
 * }} LastReadState
 */

/** @type {LastReadState | null} */
let lastRead = null

/**
 * Pure-JS HTTP(S) URL parser (QuickJS Wasm sandbox does not expose global `URL`).
 * Rejects embedded credentials (`user:pass@host`) and non-http(s) schemes.
 * @param {string} raw
 * @returns {{ protocol: 'http:' | 'https:'; host: string; origin: string; pathname: string; query: string } | null}
 */
function parseHttpUrl(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  const match = /^(https?):\/\/([^/?#]+)([^?#]*)(\?[^#]*)?(?:#.*)?$/i.exec(trimmed)
  if (!match) return null
  const scheme = match[1].toLowerCase()
  const authority = match[2]
  if (!authority || authority.indexOf('@') !== -1) return null
  const protocol = scheme === 'https' ? 'https:' : 'http:'
  const host = normalizeHostPort(protocol, authority.toLowerCase())
  if (!host) return null
  const pathname = match[3] || '/'
  const query = match[4] || ''
  return {
    protocol,
    host,
    origin: `${protocol}//${host}`,
    pathname,
    query,
  }
}

/**
 * Strips default HTTP(S) ports so origin comparisons match Kettu's provider endpoints cleanly.
 * @param {'http:' | 'https:'} protocol
 * @param {string} authority
 * @returns {string | null}
 */
function normalizeHostPort(protocol, authority) {
  if (/[\s]/.test(authority)) return null
  if (protocol === 'http:' && authority.endsWith(':80')) {
    return authority.slice(0, -3)
  }
  if (protocol === 'https:' && authority.endsWith(':443')) {
    return authority.slice(0, -4)
  }
  return authority
}

/**
 * Resolves the configured URL into a concrete quota GET endpoint:
 * - Bare origin (`http://127.0.0.1:8317`), `/` or `/v1` appends `/v1/kettu/quotas`.
 * - Any other explicit path (such as `/api/quotas` or `/v1/kettu/quotas?scope=all`) is kept verbatim.
 * @param {string} rawEndpoint
 * @returns {{ url: string; origin: string } | null}
 */
function resolveQuotaEndpoint(rawEndpoint) {
  const parsed = parseHttpUrl(rawEndpoint)
  if (!parsed) return null
  const cleanPath = parsed.pathname.replace(/\/+$/, '')
  if (!parsed.query && (cleanPath === '' || cleanPath === '/v1')) {
    return {
      url: `${parsed.origin}/v1/kettu/quotas`,
      origin: parsed.origin,
    }
  }
  return {
    url: `${parsed.origin}${parsed.pathname}${parsed.query}`,
    origin: parsed.origin,
  }
}

/**
 * @param {unknown} raw
 * @returns {string | null}
 */
function canonicalBrand(raw) {
  if (typeof raw !== 'string') return null
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!normalized || normalized.length > 32) return null
  return Object.prototype.hasOwnProperty.call(BRAND_ALIASES, normalized)
    ? BRAND_ALIASES[normalized]
    : normalized
}

/**
 * @param {string} text
 * @param {string | null} token
 * @returns {string}
 */
function redact(text, token) {
  let out = String(text || '')
  if (token && token.length >= 4) {
    out = out.split(token).join('[redacted]')
  }
  return out.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 240)
}

/**
 * @param {string} origin
 * @returns {Promise<PluginProviderSummary | null>}
 */
async function findMatchingProvider(origin) {
  try {
    const providers = await kettu.call('providers.list')
    if (!Array.isArray(providers)) return null
    /** @type {PluginProviderSummary[]} */
    const matches = []
    for (const provider of providers) {
      if (!provider || typeof provider !== 'object' || !provider.endpoints) continue
      const urls = Object.values(provider.endpoints)
      const matched = urls.some((rawUrl) => {
        if (typeof rawUrl !== 'string') return false
        const parsed = parseHttpUrl(rawUrl)
        return parsed !== null && parsed.origin === origin
      })
      if (matched) matches.push(provider)
    }
    return matches.length === 1 ? matches[0] : null
  } catch {
    return null
  }
}

/**
 * Computes Kettu's canonical zero-PII identity fingerprint via `crypto.sha256`.
 * @param {string} brand
 * @param {string} email
 * @returns {Promise<string | null>}
 */
async function computeAccountIdentityHash(brand, email) {
  const canonical = canonicalBrand(brand)
  if (!canonical || typeof email !== 'string') return null
  const normalizedEmail = email.trim().toLowerCase()
  if (!normalizedEmail || normalizedEmail.indexOf('@') === -1 || normalizedEmail.length > 320) {
    return null
  }
  const digest = await kettu.call('crypto.sha256', {
    data: `${QUOTA_ACCOUNT_HASH_PREFIX}${canonical}\0${normalizedEmail}`,
    encoding: 'utf8',
  })
  return typeof digest?.hex === 'string' && QUOTA_IDENTITY_HASH_RE.test(digest.hex)
    ? digest.hex.toLowerCase()
    : null
}

/**
 * Reads plugin settings and secret token.
 * @returns {Promise<{
 *   endpoint: string
 *   authMode: 'bearer' | 'x-api-key' | 'none'
 *   token: string | null
 *   matchProvider: boolean
 *   hashEmails: boolean
 * }>}
 */
async function loadConfig() {
  const endpointRaw = await kettu.call('settings.get', 'endpoint')
  const authModeRaw = await kettu.call('settings.get', 'authMode')
  const matchProviderRaw = await kettu.call('settings.get', 'matchProvider')
  const hashEmailsRaw = await kettu.call('settings.get', 'hashEmails')
  const tokenRaw = await kettu.call('settings.secret', 'token')
  const authMode =
    authModeRaw === 'x-api-key' || authModeRaw === 'none' ? authModeRaw : 'bearer'
  const token = typeof tokenRaw === 'string' && tokenRaw.trim() !== '' ? tokenRaw.trim() : null
  return {
    endpoint: typeof endpointRaw === 'string' ? endpointRaw.trim() : '',
    authMode,
    token,
    matchProvider: matchProviderRaw !== false,
    hashEmails: hashEmailsRaw !== false,
  }
}

/**
 * Updates the compact plugin status line shown on the Plugin Home page.
 * @param {LastReadState} state
 */
async function updateStatusLine(state) {
  const locale = await kettu.call('app.locale')
  const zh = typeof locale === 'string' && locale.toLowerCase().startsWith('zh')
  if (!state.ok) {
    const text = zh
      ? `读取失败：${state.error || '未知错误'}`
      : `Read failed: ${state.error || 'unknown error'}`
    await kettu.call('status.set', text.slice(0, 120))
    return
  }
  const linked = state.matchedProviderName
    ? zh
      ? ` · 已关联 ${state.matchedProviderName}`
      : ` · linked to ${state.matchedProviderName}`
    : ''
  const text = zh
    ? `已读取 ${state.cardCount} 张额度卡片${linked}`
    : `${state.cardCount} ${state.cardCount === 1 ? 'quota card' : 'quota cards'}${linked}`
  await kettu.call('status.set', text.slice(0, 120))
}

/**
 * Fetches, validates, enriches (provider route + zero-PII email hash), and returns Kettu v1 quotas.
 * @returns {Promise<ExternalQuotaResponse>}
 */
async function readExternalQuotas() {
  const cfg = await loadConfig()
  const resolved = resolveQuotaEndpoint(cfg.endpoint)
  if (!resolved) {
    throw new Error('Configure a valid http(s) quota endpoint URL without embedded credentials.')
  }
  if (cfg.token && UNSAFE_HEADER_RE.test(cfg.token)) {
    throw new Error('The configured token contains invalid header characters.')
  }

  /** @type {Record<string, string>} */
  const headers = {
    Accept: 'application/json',
  }
  if (cfg.token && cfg.authMode === 'bearer') {
    headers.Authorization = `Bearer ${cfg.token}`
  } else if (cfg.token && cfg.authMode === 'x-api-key') {
    headers['x-api-key'] = cfg.token
  }

  let response
  try {
    response = await kettu.call('network.fetch', resolved.url, {
      method: 'GET',
      headers,
      timeoutMs: FETCH_TIMEOUT_MS,
    })
  } catch (err) {
    const message = redact(err instanceof Error ? err.message : String(err), cfg.token)
    lastRead = {
      ok: false,
      at: Date.now(),
      url: resolved.url,
      cardCount: 0,
      matchedProviderName: null,
      error: message,
    }
    await updateStatusLine(lastRead)
    throw new Error(message)
  }

  if (response.status < 200 || response.status >= 300) {
    const detail = redact(response.body, cfg.token)
    const message = detail
      ? `HTTP ${response.status}: ${detail}`
      : `Quota endpoint returned HTTP ${response.status}`
    lastRead = {
      ok: false,
      at: Date.now(),
      url: resolved.url,
      cardCount: 0,
      matchedProviderName: null,
      error: message,
    }
    await updateStatusLine(lastRead)
    throw new Error(message)
  }

  /** @type {unknown} */
  let payload
  try {
    payload = JSON.parse(response.body)
  } catch {
    const message = 'Quota endpoint did not return valid JSON.'
    lastRead = {
      ok: false,
      at: Date.now(),
      url: resolved.url,
      cardCount: 0,
      matchedProviderName: null,
      error: message,
    }
    await updateStatusLine(lastRead)
    throw new Error(message)
  }

  if (
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    /** @type {Record<string, unknown>} */ (payload).version !== 1 ||
    !Array.isArray(/** @type {Record<string, unknown>} */ (payload).cards)
  ) {
    const message = 'Quota response must be a Kettu v1 object: { "version": 1, "cards": [...] }.'
    lastRead = {
      ok: false,
      at: Date.now(),
      url: resolved.url,
      cardCount: 0,
      matchedProviderName: null,
      error: message,
    }
    await updateStatusLine(lastRead)
    throw new Error(message)
  }

  const matchedProvider = cfg.matchProvider ? await findMatchingProvider(resolved.origin) : null
  const rawObj = /** @type {Record<string, unknown>} */ (payload)
  const rawCards = /** @type {unknown[]} */ (rawObj.cards)

  /** @type {ExternalQuotaCardInput[]} */
  const cards = []
  for (const item of rawCards) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    /** @type {Record<string, unknown>} */
    const card = { .../** @type {Record<string, unknown>} */ (item) }

    // Demonstrate client-side zero-PII identity hashing for non-pooled cards with accountEmail.
    const isPooled = Boolean(card.pooled && typeof card.pooled === 'object')
    if (
      cfg.hashEmails &&
      !isPooled &&
      typeof card.accountIdentityHash !== 'string' &&
      typeof card.accountEmail === 'string' &&
      typeof card.brand === 'string'
    ) {
      const hash = await computeAccountIdentityHash(card.brand, card.accountEmail)
      if (hash) {
        card.accountIdentityHash = hash
        delete card.accountEmail
      }
    }

    // Bind matched Model Provider id when cards do not specify route.providerId explicitly.
    if (matchedProvider) {
      const existingRoute =
        card.route && typeof card.route === 'object' && !Array.isArray(card.route)
          ? /** @type {Record<string, unknown>} */ (card.route)
          : null
      if (!existingRoute || !existingRoute.providerId) {
        card.route = {
          ...(existingRoute ?? {}),
          providerId: matchedProvider.id,
        }
      }
    }

    cards.push(/** @type {ExternalQuotaCardInput} */ (/** @type {unknown} */ (card)))
  }

  /** @type {ExternalQuotaResponse} */
  const result = {
    version: 1,
    cards,
  }
  if (typeof rawObj.nextRefreshSeconds === 'number' && Number.isFinite(rawObj.nextRefreshSeconds)) {
    result.nextRefreshSeconds = rawObj.nextRefreshSeconds
  }

  lastRead = {
    ok: true,
    at: Date.now(),
    url: resolved.url,
    cardCount: cards.length,
    matchedProviderName: matchedProvider ? matchedProvider.name : null,
    error: null,
  }
  await updateStatusLine(lastRead)
  return result
}

/**
 * Builds the Plugin Home detail view showing configuration, matched Model API, and latest check.
 * @returns {Promise<DetailViewData>}
 */
async function buildStatusView() {
  const locale = await kettu.call('app.locale')
  const zh = typeof locale === 'string' && locale.toLowerCase().startsWith('zh')
  const cfg = await loadConfig()
  const resolved = resolveQuotaEndpoint(cfg.endpoint)
  const matchedProvider =
    resolved && cfg.matchProvider ? await findMatchingProvider(resolved.origin) : null

  /** @type {DetailViewData['fields']} */
  const fields = [
    {
      label: zh ? '解析后的额度地址' : 'Resolved quota URL',
      value: resolved ? resolved.url : zh ? '未配置有效地址' : 'Not configured',
      mono: Boolean(resolved),
    },
    {
      label: zh ? '鉴权方式' : 'Auth header',
      value:
        cfg.authMode === 'none'
          ? zh
            ? '无鉴权头'
            : 'None'
          : `${cfg.authMode}${cfg.token ? (zh ? '（已配置令牌）' : ' (token set)') : zh ? '（未填令牌）' : ' (no token)'}`,
    },
    {
      label: zh ? '关联模型 API' : 'Linked Model API',
      value: cfg.matchProvider
        ? matchedProvider
          ? `${matchedProvider.name} (${matchedProvider.id})`
          : zh
            ? '未匹配到同源服务商'
            : 'No matching provider origin'
        : zh
          ? '已关闭自动关联'
          : 'Auto-link off',
    },
    {
      label: zh ? '邮箱本地哈希去重' : 'Local email hashing',
      value: cfg.hashEmails
        ? zh
          ? '已开启（SHA-256 零 PII 指纹）'
          : 'Enabled (SHA-256 zero-PII fingerprint)'
        : zh
          ? '已关闭'
          : 'Disabled',
    },
  ]

  if (lastRead) {
    fields.push({
      label: zh ? '最近一次读取' : 'Last read',
      value: lastRead.ok
        ? zh
          ? `成功 · ${lastRead.cardCount} 张卡片`
          : `OK · ${lastRead.cardCount} ${lastRead.cardCount === 1 ? 'card' : 'cards'}`
        : zh
          ? `失败 · ${lastRead.error || '未知错误'}`
          : `Failed · ${lastRead.error || 'unknown error'}`,
    })
  }

  return {
    title: zh ? '自定义额度源' : 'Custom Quota Source',
    badges: [
      {
        text: !resolved
          ? zh
            ? '待配置'
            : 'Setup needed'
          : lastRead
            ? lastRead.ok
              ? zh
                ? '正常'
                : 'Connected'
              : zh
                ? '异常'
                : 'Error'
            : zh
              ? '已配置'
              : 'Configured',
        tone: !resolved ? 'warning' : lastRead ? (lastRead.ok ? 'success' : 'danger') : 'info',
      },
    ],
    fields,
  }
}

kettu.on('quota.read', async () => {
  return await readExternalQuotas()
})

kettu.on('view.data', async ({ view }) => {
  if (view !== 'status') return
  return await buildStatusView()
})

kettu.on('action.run', async ({ action }) => {
  const locale = await kettu.call('app.locale')
  const zh = typeof locale === 'string' && locale.toLowerCase().startsWith('zh')
  if (action === 'test') {
    try {
      const res = await readExternalQuotas()
      await kettu.call('quota.invalidate')
      return {
        notice: zh
          ? `探测成功：读取到 ${res.cards.length} 张外部额度卡片。`
          : `Quota check passed: read ${res.cards.length} ${res.cards.length === 1 ? 'card' : 'cards'}.`,
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return {
        error: zh ? `探测失败：${detail}` : `Quota check failed: ${detail}`,
      }
    }
  }
  if (action === 'refresh') {
    const res = await kettu.call('quota.invalidate')
    return res.accepted
      ? {
          notice: zh
            ? '已通知 Kettu 刷新此外部额度源。'
            : 'Requested Kettu to refresh this external quota source.',
        }
      : {
          error: zh
            ? '刷新过于频繁，请 5 秒后再试。'
            : 'Refresh is throttled; please try again in 5 seconds.',
        }
  }
  return
})
