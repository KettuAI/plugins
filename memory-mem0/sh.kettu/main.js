// @ts-check
/// <reference path="../../types/index.d.ts" />

/**
 * @typedef {import('../../types/index.d.ts').FetchInit} FetchInit
 * @typedef {import('../../types/index.d.ts').FetchResponse} FetchResponse
 * @typedef {import('../../types/index.d.ts').DetailViewData} DetailViewData
 * @typedef {import('../../types/index.d.ts').ViewBadge} ViewBadge
 * @typedef {import('../../types/index.d.ts').PluginMemoryLayer} PluginMemoryLayer
 * @typedef {import('../../types/index.d.ts').PluginMemoryErrorCode} PluginMemoryErrorCode
 * @typedef {import('../../types/index.d.ts').PluginMemoryScope} PluginMemoryScope
 * @typedef {import('../../types/index.d.ts').PluginMemorySource} PluginMemorySource
 * @typedef {import('../../types/index.d.ts').PluginMemoryDraft} PluginMemoryDraft
 * @typedef {import('../../types/index.d.ts').PluginMemoryEntry} PluginMemoryEntry
 * @typedef {import('../../types/index.d.ts').PluginMemoryBackendStatus} PluginMemoryBackendStatus
 * @typedef {import('../../types/index.d.ts').PluginMemoryBackendSessionContextRequest} PluginMemoryBackendSessionContextRequest
 * @typedef {import('../../types/index.d.ts').PluginMemoryBackendSessionContextEntry} PluginMemoryBackendSessionContextEntry
 * @typedef {import('../../types/index.d.ts').PluginMemoryBackendSessionContextResult} PluginMemoryBackendSessionContextResult
 * @typedef {import('../../types/index.d.ts').PluginMemoryBackendListRequest} PluginMemoryBackendListRequest
 * @typedef {import('../../types/index.d.ts').PluginMemoryBackendListResult} PluginMemoryBackendListResult
 * @typedef {import('../../types/index.d.ts').PluginMemoryBackendGetRequest} PluginMemoryBackendGetRequest
 * @typedef {import('../../types/index.d.ts').PluginMemoryBackendCreateRequest} PluginMemoryBackendCreateRequest
 * @typedef {import('../../types/index.d.ts').PluginMemoryBackendCreateResult} PluginMemoryBackendCreateResult
 * @typedef {import('../../types/index.d.ts').PluginMemoryBackendUpdateRequest} PluginMemoryBackendUpdateRequest
 * @typedef {import('../../types/index.d.ts').PluginMemoryBackendUpdateResult} PluginMemoryBackendUpdateResult
 * @typedef {import('../../types/index.d.ts').PluginMemoryBackendDeleteRequest} PluginMemoryBackendDeleteRequest
 * @typedef {import('../../types/index.d.ts').PluginMemoryBackendDeleteResult} PluginMemoryBackendDeleteResult
 */

// Official Mem0 pluggable memory backend plugin for Kettu.
// Supports Mem0 Cloud (https://api.mem0.ai) and self-hosted Mem0 REST API servers.
// Runs strictly inside Kettu's QuickJS WebAssembly sandbox (no Node/Web globals).

'use strict'

const DEFAULT_ENDPOINT = 'https://api.mem0.ai'
const MEM0_CLOUD_HOST = 'api.mem0.ai'
const MEM0_CLOUD_APP_URL = 'https://app.mem0.ai/dashboard/memories'
const PROJECT_RUN_PREFIX = 'kettu:project:'
const BOT_AGENT_PREFIX = 'kettu:bot:'

const MEMORY_ID_RE = /^[A-Za-z0-9._:/-]{1,128}$/
const PATH_TRAVERSAL_RE = /(?:^|\/)\.\.(?:\/|$)/
const WINDOWS_ABS_PATH_RE = /^[A-Za-z]:[\\/]|^\\\\/
const UNSAFE_HEADER_RE = /[\r\n\u0000-\u001f\u007f]/

const MAX_TITLE_CHARS = 80
const MAX_DESCRIPTION_CHARS = 200
const MAX_BODY_CHARS = 8000
const MAX_SOURCE_CHARS = 128
const MAX_SUMMARY_CHARS = 500
const MAX_ERROR_MESSAGE_CHARS = 500
const MAX_LIST_LIMIT = 100
const DEFAULT_CONTEXT_LIMIT = 20
const MAX_LIST_PAGES = 5

const DEFAULT_FETCH_TIMEOUT_MS = 15000
const STATUS_FETCH_TIMEOUT_MS = 4500
const CONTEXT_FETCH_TIMEOUT_MS = 1400

/** @type {'v1' | 'v2' | 'oss' | null} */
let detectedSearchMode = null

/** @type {'v1' | 'oss' | null} */
let detectedCrudMode = null

/** @type {{ ok: boolean; at: number; summary: string } | null} */
let lastCheckResult = null

// ---------------------------------------------------------------------------
// Structured error helper
// ---------------------------------------------------------------------------

class Mem0Error extends Error {
  /**
   * @param {PluginMemoryErrorCode} code
   * @param {string} message
   * @param {number} [status]
   */
  constructor(code, message, status) {
    super(code + ': ' + message)
    this.name = 'Mem0Error'
    this.code = code
    this.rawMessage = message
    this.status = status
  }
}

/**
 * Normalizes any thrown error into a Mem0Error with a structured error code.
 * @param {unknown} err
 * @param {string | null} [secretToRedact]
 * @returns {Mem0Error}
 */
function toMem0Error(err, secretToRedact) {
  if (err instanceof Mem0Error) return err
  let msg = err instanceof Error ? err.message : String(err || 'Unknown error')
  if (secretToRedact) {
    msg = redactSecret(msg, secretToRedact)
  }
  if (/timeout|timed out|abort/i.test(msg)) {
    return new Mem0Error('timeout', msg)
  }
  if (/not among the domains|permission|origin/i.test(msg)) {
    return new Mem0Error('needs_setup', msg)
  }
  return new Mem0Error('failed', msg)
}

/**
 * @param {string} text
 * @param {string | null | undefined} secret
 * @returns {string}
 */
function redactSecret(text, secret) {
  if (!secret || secret.length < 4 || !text) return text
  return text.split(secret).join('[REDACTED]')
}

// ---------------------------------------------------------------------------
// Pure-JS text, UTF-8 byte length, and URL helpers (QuickJS Wasm safe)
// ---------------------------------------------------------------------------

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** @param {string} value @returns {boolean} */
function hasUnsafeChars(value) {
  return UNSAFE_HEADER_RE.test(value)
}

/**
 * Counts UTF-8 byte length without relying on TextEncoder or Buffer.
 * @param {string} str
 * @returns {number}
 */
function utf8ByteLength(str) {
  let bytes = 0
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i++
      } else {
        bytes += 3
      }
    } else {
      bytes += 3
    }
  }
  return bytes
}

/**
 * Slices a string to at most `max` UTF-16 code units without splitting a surrogate pair.
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
function safeSlice(text, max) {
  if (text.length <= max) return text
  if (max <= 0) return ''
  let end = max
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1
  }
  return text.slice(0, end)
}

/**
 * Truncates text cleanly with an ellipsis when longer than `max`.
 * Prefers word/punctuation boundaries when available.
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
function truncateClean(text, max) {
  if (text.length <= max) return text
  if (max <= 1) return safeSlice(text, max)
  const budget = max - 1
  const raw = safeSlice(text, budget)
  const lastSpace = raw.lastIndexOf(' ')
  if (lastSpace >= Math.floor(budget * 0.55)) {
    return raw.slice(0, lastSpace).trimEnd() + '…'
  }
  return raw.trimEnd() + '…'
}

/**
 * Collapses whitespace/newlines to a single line and enforces a hard max length.
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
function oneLine(text, max) {
  const collapsed = String(text || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return truncateClean(collapsed, max)
}

/**
 * Normalizes line endings and clamps body length.
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
function clampBody(text, max) {
  const normalized = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()
  return safeSlice(normalized, max)
}

/**
 * @typedef {{
 *   scheme: 'http' | 'https'
 *   hostname: string
 *   port: string
 *   host: string
 *   origin: string
 *   basePath: string
 *   rootPath: string
 *   isCloud: boolean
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
    throw new Mem0Error(
      'invalid_params',
      'Mem0 Endpoint URL must not contain backslashes, query strings, or fragments.',
    )
  }
  const match = /^(https?):\/\/([^/?#\\]+)([^?#\\]*)$/i.exec(trimmed)
  if (!match) {
    throw new Mem0Error(
      'invalid_params',
      'Invalid Mem0 Endpoint URL. Expected http:// or https:// followed by a host.',
    )
  }
  const scheme = /** @type {'http' | 'https'} */ (match[1].toLowerCase())
  const authority = match[2]
  if (authority.indexOf('@') !== -1) {
    throw new Mem0Error(
      'invalid_params',
      'Mem0 Endpoint URL must not contain embedded userinfo credentials.',
    )
  }

  let hostname = ''
  let port = ''
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']')
    if (closeIdx === -1) {
      throw new Mem0Error('invalid_params', 'Invalid IPv6 host in Mem0 Endpoint URL.')
    }
    hostname = authority.slice(0, closeIdx + 1).toLowerCase()
    const rest = authority.slice(closeIdx + 1)
    if (rest.startsWith(':')) port = rest.slice(1)
    else if (rest !== '') {
      throw new Mem0Error('invalid_params', 'Invalid host in Mem0 Endpoint URL.')
    }
  } else {
    const colonIdx = authority.lastIndexOf(':')
    if (colonIdx !== -1) {
      hostname = authority.slice(0, colonIdx).toLowerCase()
      port = authority.slice(colonIdx + 1)
    } else {
      hostname = authority.toLowerCase()
    }
  }

  if (!hostname || hasUnsafeChars(hostname) || /\s/.test(hostname)) {
    throw new Mem0Error('invalid_params', 'Missing or invalid host in Mem0 Endpoint URL.')
  }
  if (port !== '' && (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)) {
    throw new Mem0Error('invalid_params', 'Invalid port in Mem0 Endpoint URL.')
  }

  const isDefaultPort =
    (scheme === 'https' && port === '443') || (scheme === 'http' && port === '80')
  const normalizedPort = isDefaultPort ? '' : port
  const host = normalizedPort ? hostname + ':' + normalizedPort : hostname
  const origin = scheme + '://' + host

  const rawPath = (match[3] || '').replace(/\/+$/, '')
  const segments = rawPath.split('/').filter(Boolean)
  for (let i = 0; i < segments.length; i++) {
    if (segments[i] === '.' || segments[i] === '..') {
      throw new Mem0Error(
        'invalid_params',
        'Mem0 Endpoint URL path must not contain "." or ".." segments.',
      )
    }
  }
  const basePath = rawPath === '' || rawPath === '/' ? '' : rawPath
  // If user configured a trailing /v1 or /v2 path, strip it from rootPath so /v1 and /v2 routes don't double-prefix.
  const rootPath = basePath.replace(/\/v[12]$/i, '')
  const isCloud = hostname === MEM0_CLOUD_HOST

  return { scheme, hostname, port: normalizedPort, host, origin, basePath, rootPath, isCloud }
}

/**
 * Builds an RFC 3986 query string from non-empty string/number entries.
 * @param {Record<string, string | number | undefined | null>} params
 * @returns {string}
 */
function buildQueryString(params) {
  /** @type {string[]} */
  const parts = []
  const keys = Object.keys(params)
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]
    const v = params[k]
    if (v === undefined || v === null || v === '') continue
    parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)))
  }
  return parts.length > 0 ? '?' + parts.join('&') : ''
}

// ---------------------------------------------------------------------------
// Configuration reading & validation
// ---------------------------------------------------------------------------

/**
 * @typedef {{
 *   endpoint: ParsedEndpoint
 *   apiKey: string | null
 *   userId: string
 *   orgId: string | null
 *   projectId: string | null
 *   contextLimit: number
 * }} Mem0Config
 */

/**
 * Reads and validates plugin settings and secrets.
 * @returns {Promise<Mem0Config>}
 */
async function readConfig() {
  const endpointRaw = String((await kettu.call('settings.get', 'endpoint')) || '').trim()
  const userId = String((await kettu.call('settings.get', 'userId')) || '').trim()
  const orgIdRaw = String((await kettu.call('settings.get', 'orgId')) || '').trim()
  const projectIdRaw = String((await kettu.call('settings.get', 'projectId')) || '').trim()
  const contextLimitRaw = String((await kettu.call('settings.get', 'contextLimit')) || '').trim()
  const apiKeySecret = await kettu.call('settings.secret', 'apiKey')
  const apiKey = apiKeySecret && String(apiKeySecret).trim() ? String(apiKeySecret).trim() : null

  if (!endpointRaw) {
    throw new Mem0Error('needs_setup', 'Mem0 Endpoint URL is not configured.')
  }
  const endpoint = parseEndpointUrl(endpointRaw)

  if (endpoint.isCloud && !apiKey) {
    throw new Mem0Error(
      'needs_setup',
      'Mem0 API Key is required for Mem0 Cloud (api.mem0.ai).',
    )
  }
  if (apiKey && hasUnsafeChars(apiKey)) {
    throw new Mem0Error('invalid_params', 'Mem0 API Key contains invalid control characters.')
  }
  if (!userId) {
    throw new Mem0Error('needs_setup', 'Mem0 User ID is not configured.')
  }
  if (hasUnsafeChars(userId)) {
    throw new Mem0Error('invalid_params', 'Mem0 User ID contains invalid control characters.')
  }
  if (orgIdRaw && hasUnsafeChars(orgIdRaw)) {
    throw new Mem0Error('invalid_params', 'Organization ID contains invalid control characters.')
  }
  if (projectIdRaw && hasUnsafeChars(projectIdRaw)) {
    throw new Mem0Error('invalid_params', 'Project ID contains invalid control characters.')
  }

  const parsedLimit = parseInt(contextLimitRaw, 10)
  const contextLimit =
    Number.isFinite(parsedLimit) && parsedLimit >= 1
      ? Math.min(MAX_LIST_LIMIT, parsedLimit)
      : DEFAULT_CONTEXT_LIMIT

  return {
    endpoint,
    apiKey,
    userId,
    orgId: orgIdRaw || null,
    projectId: projectIdRaw || null,
    contextLimit,
  }
}

// ---------------------------------------------------------------------------
// Scope validation & Mem0 namespace mapping (zero local paths)
// ---------------------------------------------------------------------------

/** @param {string} value @returns {boolean} */
function looksLikeFilesystemPath(value) {
  return value.startsWith('/') || value.startsWith('~') || WINDOWS_ABS_PATH_RE.test(value)
}

/** @param {string} value @returns {boolean} */
function isValidExternalId(value) {
  return MEMORY_ID_RE.test(value) && !PATH_TRAVERSAL_RE.test(value)
}

/**
 * Validates and normalizes an incoming PluginMemoryScope.
 * @param {unknown} raw
 * @returns {PluginMemoryScope}
 */
function normalizeScope(raw) {
  if (!isObject(raw)) {
    throw new Mem0Error('invalid_params', 'Memory scope must be an object.')
  }
  if (raw.layer === 'global') {
    return { layer: 'global' }
  }
  if (raw.layer === 'project') {
    const projectKey = typeof raw.projectKey === 'string' ? raw.projectKey.trim() : ''
    if (!projectKey || hasUnsafeChars(projectKey) || looksLikeFilesystemPath(projectKey)) {
      throw new Mem0Error('invalid_params', 'Project scope requires a portable projectKey.')
    }
    const projectName =
      typeof raw.projectName === 'string' && raw.projectName.trim()
        ? oneLine(raw.projectName, 200)
        : ''
    return { layer: 'project', projectKey, projectName }
  }
  if (raw.layer === 'bot') {
    const botId = typeof raw.botId === 'string' ? raw.botId.trim() : ''
    if (!botId || hasUnsafeChars(botId)) {
      throw new Mem0Error('invalid_params', 'Bot scope requires a valid botId.')
    }
    const botName =
      typeof raw.botName === 'string' && raw.botName.trim() ? oneLine(raw.botName, 200) : ''
    return { layer: 'bot', botId, botName }
  }
  throw new Mem0Error('invalid_params', 'Unsupported memory layer: ' + String(raw.layer))
}

/**
 * Validates an external memory entry ID.
 * @param {unknown} rawId
 * @returns {string}
 */
function validateMemoryId(rawId) {
  const id = typeof rawId === 'string' ? rawId.trim() : ''
  if (!id || !isValidExternalId(id) || id === '.' || id === '..') {
    throw new Mem0Error('invalid_params', 'Invalid memory entry ID.')
  }
  return id
}

/**
 * Validates a write draft (`title`, `description`, `body`).
 * @param {unknown} rawDraft
 * @returns {PluginMemoryDraft}
 */
function validateDraft(rawDraft) {
  if (!isObject(rawDraft)) {
    throw new Mem0Error('invalid_params', 'Memory draft must be an object.')
  }
  const title = typeof rawDraft.title === 'string' ? oneLine(rawDraft.title, MAX_TITLE_CHARS) : ''
  const description =
    typeof rawDraft.description === 'string'
      ? oneLine(rawDraft.description, MAX_DESCRIPTION_CHARS)
      : ''
  const body = typeof rawDraft.body === 'string' ? clampBody(rawDraft.body, MAX_BODY_CHARS) : ''

  if (!title) {
    throw new Mem0Error('invalid_params', 'Memory draft title must not be empty.')
  }
  if (!body && !description) {
    throw new Mem0Error('invalid_params', 'Memory draft body must not be empty.')
  }
  return {
    title,
    description: description || oneLine(body, MAX_DESCRIPTION_CHARS) || title,
    body: body || description || title,
  }
}

/**
 * Normalizes an optional memory source object.
 * @param {unknown} rawSource
 * @returns {PluginMemorySource}
 */
function normalizeSource(rawSource) {
  if (!isObject(rawSource)) {
    return { agentId: null, sessionId: null }
  }
  const agentId =
    typeof rawSource.agentId === 'string' && rawSource.agentId.trim()
      ? safeSlice(rawSource.agentId.trim(), MAX_SOURCE_CHARS)
      : null
  const sessionId =
    typeof rawSource.sessionId === 'string' && rawSource.sessionId.trim()
      ? safeSlice(rawSource.sessionId.trim(), MAX_SOURCE_CHARS)
      : null
  return { agentId, sessionId }
}

/**
 * Builds Mem0 scoping identifiers for a request body or query parameters.
 * @param {Mem0Config} cfg
 * @param {PluginMemoryScope} scope
 * @returns {{
 *   user_id: string
 *   run_id?: string
 *   agent_id?: string
 *   org_id?: string
 *   project_id?: string
 * }}
 */
function scopeIdentifiers(cfg, scope) {
  /** @type {{ user_id: string; run_id?: string; agent_id?: string; org_id?: string; project_id?: string }} */
  const ids = { user_id: cfg.userId }
  if (scope.layer === 'project') {
    ids.run_id = PROJECT_RUN_PREFIX + scope.projectKey
  } else if (scope.layer === 'bot') {
    ids.agent_id = BOT_AGENT_PREFIX + scope.botId
  }
  if (cfg.orgId) ids.org_id = cfg.orgId
  if (cfg.projectId) ids.project_id = cfg.projectId
  return ids
}

/**
 * Builds structured Mem0 v2 filter expression for a scope.
 * @param {Mem0Config} cfg
 * @param {PluginMemoryScope} scope
 * @returns {Record<string, unknown>}
 */
function buildV2Filters(cfg, scope) {
  /** @type {Array<Record<string, string>>} */
  const clauses = [{ user_id: cfg.userId }]
  if (scope.layer === 'project') {
    clauses.push({ run_id: PROJECT_RUN_PREFIX + scope.projectKey })
  } else if (scope.layer === 'bot') {
    clauses.push({ agent_id: BOT_AGENT_PREFIX + scope.botId })
  }
  return clauses.length === 1 ? clauses[0] : { AND: clauses }
}

/**
 * Builds structured Kettu metadata attached to Mem0 writes.
 * @param {PluginMemoryScope} scope
 * @param {PluginMemoryDraft} draft
 * @param {PluginMemorySource} source
 * @returns {Record<string, string>}
 */
function buildWriteMetadata(scope, draft, source) {
  /** @type {Record<string, string>} */
  const meta = {
    kettu_layer: scope.layer,
    kettu_title: draft.title,
    kettu_description: draft.description,
  }
  if (scope.layer === 'project') {
    meta.kettu_project_key = scope.projectKey
    if (scope.projectName) meta.kettu_project_name = scope.projectName
  } else if (scope.layer === 'bot') {
    meta.kettu_bot_id = scope.botId
    if (scope.botName) meta.kettu_bot_name = scope.botName
  }
  if (source.agentId) meta.kettu_source_agent = source.agentId
  if (source.sessionId) meta.kettu_source_session = source.sessionId
  return meta
}

/**
 * Classifies which Kettu layer a raw Mem0 memory record belongs to.
 * External Mem0 records (no kettu_* tags and no kettu:* run_id/agent_id) belong to `global`.
 * @param {Record<string, unknown>} raw
 * @returns {PluginMemoryLayer}
 */
function classifyRecordLayer(raw) {
  const meta = isObject(raw.metadata) ? raw.metadata : null
  const tag = meta && typeof meta.kettu_layer === 'string' ? meta.kettu_layer : null
  if (tag === 'project' || tag === 'bot' || tag === 'global') return tag
  if (typeof raw.run_id === 'string' && raw.run_id.startsWith(PROJECT_RUN_PREFIX)) {
    return 'project'
  }
  if (typeof raw.agent_id === 'string' && raw.agent_id.startsWith(BOT_AGENT_PREFIX)) {
    return 'bot'
  }
  return 'global'
}

/**
 * Strictly checks whether a raw Mem0 memory record belongs to the requested scope.
 * Prevents cross-layer bleed when Mem0 queries by `user_id` return project/bot memories.
 * @param {Record<string, unknown>} raw
 * @param {PluginMemoryScope} scope
 * @param {Mem0Config} cfg
 * @returns {boolean}
 */
function matchesScope(raw, scope, cfg) {
  if (typeof raw.user_id === 'string' && raw.user_id !== '' && raw.user_id !== cfg.userId) {
    return false
  }
  const meta = isObject(raw.metadata) ? raw.metadata : null
  const layer = classifyRecordLayer(raw)
  if (layer !== scope.layer) return false

  if (scope.layer === 'project') {
    const expectedRun = PROJECT_RUN_PREFIX + scope.projectKey
    const metaKey =
      meta && typeof meta.kettu_project_key === 'string' ? meta.kettu_project_key : null
    if (metaKey !== null) return metaKey === scope.projectKey
    return raw.run_id === expectedRun
  }

  if (scope.layer === 'bot') {
    const expectedAgent = BOT_AGENT_PREFIX + scope.botId
    const metaBot = meta && typeof meta.kettu_bot_id === 'string' ? meta.kettu_bot_id : null
    if (metaBot !== null) return metaBot === scope.botId
    return raw.agent_id === expectedAgent
  }

  // Global layer: excludes any record bound to a Kettu project run_id or bot agent_id.
  if (typeof raw.run_id === 'string' && raw.run_id.startsWith(PROJECT_RUN_PREFIX)) {
    return false
  }
  if (typeof raw.agent_id === 'string' && raw.agent_id.startsWith(BOT_AGENT_PREFIX)) {
    return false
  }
  return true
}

// ---------------------------------------------------------------------------
// Entry encoding & decoding (Kettu-written + external Mem0 memories)
// ---------------------------------------------------------------------------

/**
 * Encodes title, description, and body into a clean text payload so Mem0's
 * semantic embeddings index all fields naturally while supporting lossless decode.
 * @param {PluginMemoryDraft} draft
 * @returns {string}
 */
function encodeMemoryText(draft) {
  const header =
    draft.description && draft.description !== draft.title
      ? draft.title + ' — ' + draft.description
      : draft.title
  if (!draft.body || draft.body === draft.title || draft.body === draft.description) {
    return header
  }
  return header + '\n\n' + draft.body
}

/**
 * Parses an ISO-8601 string or epoch timestamp (seconds or ms) into an epoch ms integer.
 * @param {unknown} raw
 * @param {number} fallback
 * @returns {number}
 */
function parseTimestamp(raw, fallback) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    // Treat Unix seconds (< 1e12) as seconds and convert to milliseconds.
    return Math.floor(raw < 1e12 ? raw * 1000 : raw)
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim()
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed)
      if (Number.isFinite(n) && n >= 0) {
        return Math.floor(n < 1e12 ? n * 1000 : n)
      }
    }
    const ms = Date.parse(trimmed)
    if (Number.isFinite(ms) && ms >= 0) {
      return Math.floor(ms)
    }
  }
  return Math.floor(fallback)
}

/**
 * Extracts raw text content from a Mem0 memory object across v1/v2/OSS shapes.
 * @param {Record<string, unknown>} raw
 * @returns {string}
 */
function extractRawText(raw) {
  if (typeof raw.memory === 'string') return raw.memory
  if (isObject(raw.data) && typeof raw.data.memory === 'string') return raw.data.memory
  if (typeof raw.text === 'string') return raw.text
  if (typeof raw.content === 'string') return raw.content
  return ''
}

/**
 * Derives a concise title (<= 80 chars) from raw text when no title metadata is present.
 * @param {string} rawText
 * @param {string} id
 * @returns {string}
 */
function deriveExternalTitle(rawText, id) {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').replace(/^[-*]\s+/, '').trim())
    .filter(Boolean)
  const firstLine = lines[0] || ''
  if (!firstLine) return 'Memory ' + id.slice(0, 16)
  if (firstLine.length <= MAX_TITLE_CHARS) return oneLine(firstLine, MAX_TITLE_CHARS)
  // Prefer stopping at the end of the first sentence if it fits nicely.
  const sentenceMatch = /^(.{12,79}?[.!?。！？])(?:\s|$)/.exec(firstLine)
  if (sentenceMatch) {
    return oneLine(sentenceMatch[1], MAX_TITLE_CHARS)
  }
  return oneLine(firstLine, MAX_TITLE_CHARS)
}

/**
 * Decodes a raw Mem0 memory object (either Kettu-created or created externally
 * by another app without `kettu_*` metadata) into a validated `PluginMemoryEntry`.
 * Returns `null` if the record has no valid ID.
 * @param {Record<string, unknown>} raw
 * @param {Mem0Config} cfg
 * @param {{ draft?: PluginMemoryDraft; source?: PluginMemorySource }} [fallback]
 * @returns {PluginMemoryEntry | null}
 */
function decodeMemoryEntry(raw, cfg, fallback) {
  const rawId =
    typeof raw.id === 'string'
      ? raw.id.trim()
      : typeof raw.memory_id === 'string'
        ? raw.memory_id.trim()
        : ''
  if (!rawId || !isValidExternalId(rawId)) return null

  const meta = isObject(raw.metadata) ? raw.metadata : {}
  const rawText = extractRawText(raw)
  const hasKettuTitle = typeof meta.kettu_title === 'string' && meta.kettu_title.trim().length > 0
  const hasKettuDesc =
    typeof meta.kettu_description === 'string' && meta.kettu_description.trim().length > 0

  const title = hasKettuTitle
    ? oneLine(/** @type {string} */ (meta.kettu_title), MAX_TITLE_CHARS)
    : typeof meta.title === 'string' && meta.title.trim()
      ? oneLine(meta.title, MAX_TITLE_CHARS)
      : fallback && fallback.draft
        ? fallback.draft.title
        : deriveExternalTitle(rawText, rawId)

  const description = hasKettuDesc
    ? oneLine(/** @type {string} */ (meta.kettu_description), MAX_DESCRIPTION_CHARS)
    : typeof meta.description === 'string' && meta.description.trim()
      ? oneLine(meta.description, MAX_DESCRIPTION_CHARS)
      : fallback && fallback.draft
        ? fallback.draft.description
        : oneLine(rawText, MAX_DESCRIPTION_CHARS) || title

  let body = clampBody(rawText, MAX_BODY_CHARS)
  if (hasKettuTitle && rawText) {
    const expectedHeader =
      hasKettuDesc && description !== title ? title + ' — ' + description : title
    const normalizedRaw = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const prefix = expectedHeader + '\n\n'
    if (normalizedRaw.startsWith(prefix)) {
      body = clampBody(normalizedRaw.slice(prefix.length), MAX_BODY_CHARS)
    }
  }
  if (!body && fallback && fallback.draft) {
    body = fallback.draft.body
  }
  if (!body) {
    body = description || title
  }

  const now = Date.now()
  const createdAt = parseTimestamp(raw.created_at !== undefined ? raw.created_at : raw.createdAt, now)
  const updatedAt = parseTimestamp(
    raw.updated_at !== undefined ? raw.updated_at : raw.updatedAt,
    createdAt,
  )

  /** @type {PluginMemorySource} */
  const source = {
    agentId:
      typeof meta.kettu_source_agent === 'string' && meta.kettu_source_agent.trim()
        ? safeSlice(meta.kettu_source_agent.trim(), MAX_SOURCE_CHARS)
        : fallback && fallback.source
          ? fallback.source.agentId
          : null,
    sessionId:
      typeof meta.kettu_source_session === 'string' && meta.kettu_source_session.trim()
        ? safeSlice(meta.kettu_source_session.trim(), MAX_SOURCE_CHARS)
        : fallback && fallback.source
          ? fallback.source.sessionId
          : null,
  }

  /** @type {PluginMemoryEntry} */
  const entry = {
    id: rawId,
    title,
    description,
    body,
    createdAt,
    updatedAt: updatedAt >= createdAt ? updatedAt : createdAt,
    source,
  }

  if (cfg.endpoint.isCloud) {
    entry.externalUrl = MEM0_CLOUD_APP_URL + '?memory_id=' + encodeURIComponent(rawId)
  }

  return entry
}

/**
 * Sorts memory entries newest-first, breaking ties deterministically by ID.
 * @param {PluginMemoryEntry} a
 * @param {PluginMemoryEntry} b
 * @returns {number}
 */
function newestFirst(a, b) {
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
  if (a.id < b.id) return -1
  if (a.id > b.id) return 1
  return 0
}

// ---------------------------------------------------------------------------
// Mem0 HTTP transport & error mapping
// ---------------------------------------------------------------------------

/**
 * Extracts a concise, redacted message from a Mem0 HTTP error response body.
 * @param {number} status
 * @param {string} body
 * @param {string | null} apiKey
 * @returns {string}
 */
function parseErrorDetail(status, body, apiKey) {
  let detail = ''
  if (body && body.trim()) {
    try {
      const parsed = JSON.parse(body)
      if (isObject(parsed)) {
        if (typeof parsed.detail === 'string') detail = parsed.detail
        else if (typeof parsed.message === 'string') detail = parsed.message
        else if (typeof parsed.error === 'string') detail = parsed.error
        else if (isObject(parsed.error) && typeof parsed.error.message === 'string') {
          detail = parsed.error.message
        } else if (Array.isArray(parsed.detail) && parsed.detail.length > 0) {
          const first = parsed.detail[0]
          if (isObject(first) && typeof first.msg === 'string') detail = first.msg
        }
      }
    } catch {
      detail = body.replace(/\s+/g, ' ').trim()
    }
  }
  detail = redactSecret(detail, apiKey).slice(0, 240)
  return detail || 'Mem0 API request failed with HTTP ' + status
}

/**
 * Maps a non-2xx HTTP status from Mem0 into a structured Mem0Error.
 * @param {number} status
 * @param {string} body
 * @param {string | null} apiKey
 * @returns {Mem0Error}
 */
function mapHttpError(status, body, apiKey) {
  const detail = parseErrorDetail(status, body, apiKey)
  if (status === 401 || status === 403) {
    return new Mem0Error('auth_failed', detail, status)
  }
  if (status === 402) {
    return new Mem0Error('quota_exceeded', detail, status)
  }
  if (status === 404) {
    return new Mem0Error('not_found', detail, status)
  }
  if (status === 408 || status === 504) {
    return new Mem0Error('timeout', detail, status)
  }
  if (status === 409) {
    return new Mem0Error('duplicate', detail, status)
  }
  if (status === 429) {
    return new Mem0Error('rate_limited', detail, status)
  }
  if (status === 400 || status === 422) {
    if (/quota|limit exceeded|plan limit/i.test(detail)) {
      return new Mem0Error('quota_exceeded', detail, status)
    }
    if (/invalid api key|unauthorized|authentication/i.test(detail)) {
      return new Mem0Error('auth_failed', detail, status)
    }
    return new Mem0Error('invalid_params', detail, status)
  }
  return new Mem0Error('failed', detail, status)
}

/**
 * Performs an HTTP JSON request against Mem0 via Kettu's sandboxed `network.fetch`.
 * @param {Mem0Config} cfg
 * @param {'GET' | 'POST' | 'PUT' | 'DELETE'} method
 * @param {string} pathAndQuery
 * @param {{ body?: unknown; timeoutMs?: number }} [opts]
 * @returns {Promise<FetchResponse>}
 */
async function mem0Fetch(cfg, method, pathAndQuery, opts) {
  const options = opts || {}
  const url = cfg.endpoint.origin + cfg.endpoint.rootPath + pathAndQuery
  /** @type {Record<string, string>} */
  const headers = {
    Accept: 'application/json',
  }
  if (cfg.apiKey) {
    headers['Authorization'] = 'Token ' + cfg.apiKey
  }
  /** @type {FetchInit} */
  const init = {
    method,
    headers,
    timeoutMs: options.timeoutMs || DEFAULT_FETCH_TIMEOUT_MS,
  }
  if (options.body !== undefined && method !== 'GET') {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(options.body)
  }
  try {
    return await kettu.call('network.fetch', url, init)
  } catch (err) {
    throw toMem0Error(err, cfg.apiKey)
  }
}

/**
 * Parses a JSON response body, throwing `invalid_response` if malformed.
 * @param {FetchResponse} res
 * @param {boolean} [allowEmpty]
 * @returns {unknown}
 */
function parseJsonBody(res, allowEmpty) {
  const text = typeof res.body === 'string' ? res.body.trim() : ''
  if (!text) {
    if (allowEmpty) return null
    throw new Mem0Error('invalid_response', 'Mem0 API returned an empty response body.', res.status)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Mem0Error('invalid_response', 'Mem0 API returned invalid JSON.', res.status)
  }
}

/**
 * Extracts the array of raw memory objects and pagination metadata from Mem0 v1/v2/OSS responses.
 * Handles bare arrays `[...]`, `{ results: [...] }`, and `{ memories: [...] }`.
 * @param {unknown} payload
 * @returns {{ records: Record<string, unknown>[]; count: number | null; hasNext: boolean }}
 */
function extractMemoryList(payload) {
  if (Array.isArray(payload)) {
    return {
      records: payload.filter(isObject),
      count: null,
      hasNext: false,
    }
  }
  if (isObject(payload)) {
    const rawList = Array.isArray(payload.results)
      ? payload.results
      : Array.isArray(payload.memories)
        ? payload.memories
        : Array.isArray(payload.data)
          ? payload.data
          : null
    if (rawList) {
      const count =
        typeof payload.count === 'number' && Number.isFinite(payload.count) && payload.count >= 0
          ? Math.floor(payload.count)
          : typeof payload.total === 'number' && Number.isFinite(payload.total) && payload.total >= 0
            ? Math.floor(payload.total)
            : null
      const hasNext =
        (typeof payload.next === 'string' && payload.next.trim().length > 0) ||
        payload.has_more === true
      return {
        records: rawList.filter(isObject),
        count,
        hasNext,
      }
    }
  }
  throw new Mem0Error('invalid_response', 'Unexpected Mem0 memories response shape.')
}

// ---------------------------------------------------------------------------
// Mem0 REST API operations (Cloud v1/v2 + Self-hosted OSS compatibility)
// ---------------------------------------------------------------------------

/**
 * Fetches one page from Mem0's list endpoint (`/v1/memories/`, with OSS `/memories` fallback).
 * @param {Mem0Config} cfg
 * @param {Record<string, string | number | undefined | null>} queryParams
 * @param {number} [timeoutMs]
 * @returns {Promise<{ records: Record<string, unknown>[]; count: number | null; hasNext: boolean }>}
 */
async function listMemoriesPage(cfg, queryParams, timeoutMs) {
  const qs = buildQueryString(queryParams)
  const useOss = !cfg.endpoint.isCloud && detectedCrudMode === 'oss'
  const primaryPath = (useOss ? '/memories' : '/v1/memories/') + qs

  let res = await mem0Fetch(cfg, 'GET', primaryPath, { timeoutMs })
  if (!useOss && !cfg.endpoint.isCloud && res.status === 404) {
    const ossRes = await mem0Fetch(cfg, 'GET', '/memories' + qs, { timeoutMs })
    if (ossRes.status >= 200 && ossRes.status < 300) {
      detectedCrudMode = 'oss'
      res = ossRes
    } else if (ossRes.status !== 404) {
      res = ossRes
    }
  }

  if (res.status < 200 || res.status >= 300) {
    throw mapHttpError(res.status, res.body, cfg.apiKey)
  }
  if (!useOss && detectedCrudMode === null) {
    detectedCrudMode = 'v1'
  }
  return extractMemoryList(parseJsonBody(res))
}

/**
 * Runs a semantic search query against Mem0 (`/v1/memories/search/`, falling back
 * to `/v2/memories/search/` on 404/410 and OSS `/search` for self-hosted servers).
 * @param {Mem0Config} cfg
 * @param {PluginMemoryScope} scope
 * @param {string} query
 * @param {number} topK
 * @param {number} [timeoutMs]
 * @returns {Promise<Record<string, unknown>[]>}
 */
async function searchMemoriesRaw(cfg, scope, query, topK, timeoutMs) {
  const ids = scopeIdentifiers(cfg, scope)
  const v1Body = {
    query,
    user_id: ids.user_id,
    ...(ids.run_id ? { run_id: ids.run_id } : {}),
    ...(ids.agent_id ? { agent_id: ids.agent_id } : {}),
    ...(ids.org_id ? { org_id: ids.org_id } : {}),
    ...(ids.project_id ? { project_id: ids.project_id } : {}),
    limit: topK,
    top_k: topK,
  }
  const v2Body = {
    query,
    filters: buildV2Filters(cfg, scope),
    top_k: topK,
    ...(ids.org_id ? { org_id: ids.org_id } : {}),
    ...(ids.project_id ? { project_id: ids.project_id } : {}),
  }

  /** @type {Array<{ mode: 'v1' | 'v2' | 'oss'; path: string; body: Record<string, unknown> }>} */
  const candidates = []
  if (detectedSearchMode === 'v2') {
    candidates.push({ mode: 'v2', path: '/v2/memories/search/', body: v2Body })
    candidates.push({ mode: 'v1', path: '/v1/memories/search/', body: v1Body })
  } else if (detectedSearchMode === 'oss' && !cfg.endpoint.isCloud) {
    candidates.push({ mode: 'oss', path: '/search', body: v1Body })
    candidates.push({ mode: 'v1', path: '/v1/memories/search/', body: v1Body })
  } else {
    candidates.push({ mode: 'v1', path: '/v1/memories/search/', body: v1Body })
    candidates.push({ mode: 'v2', path: '/v2/memories/search/', body: v2Body })
    if (!cfg.endpoint.isCloud) {
      candidates.push({ mode: 'oss', path: '/search', body: v1Body })
    }
  }

  /** @type {FetchResponse | null} */
  let lastRes = null
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i]
    const res = await mem0Fetch(cfg, 'POST', candidate.path, {
      body: candidate.body,
      timeoutMs,
    })
    lastRes = res
    if (res.status >= 200 && res.status < 300) {
      detectedSearchMode = candidate.mode
      return extractMemoryList(parseJsonBody(res)).records
    }
    // Only fall back to alternate search endpoint versions on route-not-found / deprecated.
    if (res.status !== 404 && res.status !== 405 && res.status !== 410) {
      throw mapHttpError(res.status, res.body, cfg.apiKey)
    }
  }

  throw mapHttpError(lastRes ? lastRes.status : 404, lastRes ? lastRes.body : '', cfg.apiKey)
}

/**
 * Lists and decodes scoped memories, walking server pages when `next` is present.
 * @param {Mem0Config} cfg
 * @param {PluginMemoryScope} scope
 * @param {{ needed: number; timeoutMs?: number }} opts
 * @returns {Promise<{ entries: PluginMemoryEntry[]; hasMoreServer: boolean; serverCount: number | null; droppedCrossScope: boolean }>}
 */
async function listScopedMemories(cfg, scope, opts) {
  const ids = scopeIdentifiers(cfg, scope)
  const pageSize = Math.min(MAX_LIST_LIMIT, Math.max(opts.needed, 50))
  /** @type {PluginMemoryEntry[]} */
  const entries = []
  /** @type {Record<string, boolean>} */
  const seen = Object.create(null)
  let page = 1
  let hasMoreServer = false
  /** @type {number | null} */
  let serverCount = null
  let droppedCrossScope = false

  while (page <= MAX_LIST_PAGES) {
    const res = await listMemoriesPage(
      cfg,
      {
        user_id: ids.user_id,
        run_id: ids.run_id,
        agent_id: ids.agent_id,
        org_id: ids.org_id,
        project_id: ids.project_id,
        page,
        page_size: pageSize,
      },
      opts.timeoutMs,
    )
    if (res.count !== null) serverCount = res.count
    for (let i = 0; i < res.records.length; i++) {
      const rec = res.records[i]
      if (!matchesScope(rec, scope, cfg)) {
        droppedCrossScope = true
        continue
      }
      const entry = decodeMemoryEntry(rec, cfg)
      if (!entry || seen[entry.id]) continue
      seen[entry.id] = true
      entries.push(entry)
    }

    hasMoreServer = res.hasNext
    if (!res.hasNext || res.records.length === 0) break
    if (entries.length > opts.needed) break
    page++
  }

  entries.sort(newestFirst)
  return { entries, hasMoreServer, serverCount, droppedCrossScope }
}

// ---------------------------------------------------------------------------
// 7 Standard `memory.*` hook handlers
// ---------------------------------------------------------------------------

/**
 * `memory.getStatus` — verifies settings and probes Mem0 API connectivity.
 * @returns {Promise<PluginMemoryBackendStatus>}
 */
async function handleGetStatus() {
  /** @type {Mem0Config} */
  let cfg
  try {
    cfg = await readConfig()
  } catch (err) {
    const mErr = toMem0Error(err)
    return {
      healthy: false,
      summary: safeSlice(mErr.code + ': ' + mErr.rawMessage, MAX_SUMMARY_CHARS),
    }
  }

  try {
    const started = Date.now()
    let globalCount = 0
    let projectCount = 0
    let botCount = 0
    /** @type {Record<string, boolean>} */
    const seen = Object.create(null)
    /** @type {number | null} */
    let serverCount = null
    let page = 1

    while (page <= MAX_LIST_PAGES) {
      const elapsed = Date.now() - started
      if (page > 1 && elapsed >= 3000) break
      const remainingTimeout = Math.max(1000, STATUS_FETCH_TIMEOUT_MS - elapsed)
      const res = await listMemoriesPage(
        cfg,
        {
          user_id: cfg.userId,
          org_id: cfg.orgId,
          project_id: cfg.projectId,
          page,
          page_size: MAX_LIST_LIMIT,
        },
        remainingTimeout,
      )
      if (res.count !== null) serverCount = res.count
      for (let i = 0; i < res.records.length; i++) {
        const rec = res.records[i]
        if (typeof rec.user_id === 'string' && rec.user_id !== '' && rec.user_id !== cfg.userId) {
          continue
        }
        const recId =
          typeof rec.id === 'string'
            ? rec.id
            : typeof rec.memory_id === 'string'
              ? rec.memory_id
              : ''
        if (recId) {
          if (seen[recId]) continue
          seen[recId] = true
        }
        const layer = classifyRecordLayer(rec)
        if (layer === 'project') projectCount++
        else if (layer === 'bot') botCount++
        else globalCount++
      }
      if (!res.hasNext || res.records.length === 0) break
      page++
    }
    const modeLabel = cfg.endpoint.isCloud ? 'Mem0 Cloud' : cfg.endpoint.host
    const total = serverCount !== null ? serverCount : globalCount + projectCount + botCount
    return {
      healthy: true,
      summary: safeSlice(
        'Connected to ' + modeLabel + ' (' + total + ' memories for ' + cfg.userId + ')',
        MAX_SUMMARY_CHARS,
      ),
      counts: {
        global: globalCount,
        project: projectCount,
        bot: botCount,
      },
    }
  } catch (err) {
    const mErr = toMem0Error(err, cfg.apiKey)
    return {
      healthy: false,
      summary: safeSlice(mErr.code + ': ' + mErr.rawMessage, MAX_SUMMARY_CHARS),
    }
  }
}

/**
 * `memory.getSessionContext` — fetches bounded recent memories for session-start injection.
 * @param {PluginMemoryBackendSessionContextRequest} req
 * @returns {Promise<PluginMemoryBackendSessionContextResult>}
 */
async function handleGetSessionContext(req) {
  const cfg = await readConfig()
  const scope = normalizeScope(req && req.scope)
  const maxBytes =
    req && typeof req.maxBytes === 'number' && Number.isFinite(req.maxBytes) && req.maxBytes > 0
      ? Math.floor(req.maxBytes)
      : 0

  const { entries: scoped, hasMoreServer, serverCount, droppedCrossScope } =
    await listScopedMemories(cfg, scope, {
      needed: cfg.contextLimit,
      timeoutMs: CONTEXT_FETCH_TIMEOUT_MS,
    })

  /** @type {PluginMemoryBackendSessionContextEntry[]} */
  const selected = []
  let usedBytes = 0
  const maxEntries = Math.min(cfg.contextLimit, scoped.length)

  for (let i = 0; i < maxEntries; i++) {
    const item = scoped[i]
    const lineCost = utf8ByteLength('- [' + item.id + '] ' + item.title + ': ' + item.description + '\n')
    if (maxBytes > 0 && selected.length > 0 && usedBytes + lineCost > maxBytes) {
      break
    }
    if (maxBytes > 0 && selected.length === 0 && lineCost > maxBytes) {
      break
    }
    usedBytes += lineCost
    selected.push({
      id: item.id,
      title: item.title,
      description: item.description,
      updatedAt: item.updatedAt,
    })
  }

  const total =
    !droppedCrossScope && hasMoreServer && serverCount !== null
      ? Math.max(scoped.length, serverCount)
      : scoped.length

  return {
    kind: 'entries',
    entries: selected,
    total,
  }
}

/**
 * `memory.list` — semantic search when `query` is non-empty, or paginated list otherwise.
 * @param {PluginMemoryBackendListRequest} req
 * @returns {Promise<PluginMemoryBackendListResult>}
 */
async function handleList(req) {
  const cfg = await readConfig()
  const scope = normalizeScope(req && req.scope)
  const offset =
    req && typeof req.offset === 'number' && Number.isFinite(req.offset) && req.offset > 0
      ? Math.floor(req.offset)
      : 0
  const limit =
    req && typeof req.limit === 'number' && Number.isFinite(req.limit) && req.limit >= 1
      ? Math.min(MAX_LIST_LIMIT, Math.floor(req.limit))
      : 20
  const query = req && typeof req.query === 'string' ? req.query.trim() : ''

  if (query.length > 0) {
    const topK = Math.min(MAX_LIST_LIMIT, Math.max(offset + limit + 20, 20))
    const rawRecords = await searchMemoriesRaw(cfg, scope, query, topK)
    /** @type {PluginMemoryEntry[]} */
    const matched = []
    /** @type {Record<string, boolean>} */
    const seen = Object.create(null)
    for (let i = 0; i < rawRecords.length; i++) {
      const rec = rawRecords[i]
      if (!matchesScope(rec, scope, cfg)) continue
      const entry = decodeMemoryEntry(rec, cfg)
      if (!entry || seen[entry.id]) continue
      seen[entry.id] = true
      matched.push(entry)
    }
    const items = matched.slice(offset, offset + limit)
    return {
      items,
      hasMore: offset + items.length < matched.length,
      total: matched.length,
      mode: 'semantic',
    }
  }

  const { entries, hasMoreServer, serverCount, droppedCrossScope } = await listScopedMemories(
    cfg,
    scope,
    { needed: offset + limit },
  )
  const items = entries.slice(offset, offset + limit)
  const hasMore = offset + items.length < entries.length || hasMoreServer
  const total =
    !droppedCrossScope && hasMoreServer && serverCount !== null
      ? Math.max(entries.length, serverCount)
      : entries.length

  return {
    items,
    hasMore,
    total,
    mode: 'keyword',
  }
}

/**
 * `memory.get` — fetches a single memory entry by ID and enforces scope isolation.
 * @param {PluginMemoryBackendGetRequest} req
 * @returns {Promise<PluginMemoryEntry | null>}
 */
async function handleGet(req) {
  const cfg = await readConfig()
  const scope = normalizeScope(req && req.scope)
  const id = validateMemoryId(req && req.id)

  const qs = buildQueryString({
    org_id: cfg.orgId,
    project_id: cfg.projectId,
  })
  const base = !cfg.endpoint.isCloud && detectedCrudMode === 'oss' ? '/memories/' : '/v1/memories/'
  const suffix = !cfg.endpoint.isCloud && detectedCrudMode === 'oss' ? '' : '/'
  const path = base + encodeURIComponent(id) + suffix + qs

  const res = await mem0Fetch(cfg, 'GET', path)
  if (res.status === 404) return null
  if (res.status < 200 || res.status >= 300) {
    throw mapHttpError(res.status, res.body, cfg.apiKey)
  }

  const parsed = parseJsonBody(res)
  if (!isObject(parsed)) {
    throw new Mem0Error('invalid_response', 'Mem0 get response must be an object.', res.status)
  }
  const record = isObject(parsed.memory) ? parsed.memory : parsed
  if (!matchesScope(record, scope, cfg)) {
    return null
  }
  return decodeMemoryEntry(record, cfg)
}

/**
 * `memory.create` — creates a memory in Mem0 with `infer: false` and structured metadata.
 * @param {PluginMemoryBackendCreateRequest} req
 * @returns {Promise<PluginMemoryBackendCreateResult>}
 */
async function handleCreate(req) {
  /** @type {Mem0Config | null} */
  let cfg = null
  try {
    cfg = await readConfig()
    const scope = normalizeScope(req && req.scope)
    const draft = validateDraft(req && req.draft)
    const source = normalizeSource(req && req.source)

    const ids = scopeIdentifiers(cfg, scope)
    const metadata = buildWriteMetadata(scope, draft, source)
    const text = encodeMemoryText(draft)

    const payload = {
      messages: [{ role: 'user', content: text }],
      user_id: ids.user_id,
      ...(ids.run_id ? { run_id: ids.run_id } : {}),
      ...(ids.agent_id ? { agent_id: ids.agent_id } : {}),
      ...(ids.org_id ? { org_id: ids.org_id } : {}),
      ...(ids.project_id ? { project_id: ids.project_id } : {}),
      infer: false,
      metadata,
    }

    const useOss = !cfg.endpoint.isCloud && detectedCrudMode === 'oss'
    let res = await mem0Fetch(cfg, 'POST', useOss ? '/memories' : '/v1/memories/', {
      body: payload,
    })
    if (!useOss && !cfg.endpoint.isCloud && res.status === 404) {
      const ossRes = await mem0Fetch(cfg, 'POST', '/memories', { body: payload })
      if (ossRes.status >= 200 && ossRes.status < 300) {
        detectedCrudMode = 'oss'
        res = ossRes
      } else if (ossRes.status !== 404) {
        res = ossRes
      }
    }

    if (res.status < 200 || res.status >= 300) {
      throw mapHttpError(res.status, res.body, cfg.apiKey)
    }

    const parsed = parseJsonBody(res)
    /** @type {Record<string, unknown> | null} */
    let created = null
    if (Array.isArray(parsed)) {
      created = parsed.find(isObject) || null
    } else if (isObject(parsed)) {
      if (Array.isArray(parsed.results)) {
        created = parsed.results.find(isObject) || null
      } else if (typeof parsed.id === 'string' || typeof parsed.memory_id === 'string') {
        created = parsed
      }
    }
    if (!created) {
      throw new Mem0Error('invalid_response', 'Mem0 create response did not contain a memory record.')
    }

    // Merge sent metadata if Mem0's add response omitted it (common in v1 add responses).
    const enriched = {
      ...created,
      memory: extractRawText(created) || text,
      metadata: isObject(created.metadata) ? { ...metadata, ...created.metadata } : metadata,
    }
    const entry = decodeMemoryEntry(enriched, cfg, { draft, source })
    if (!entry) {
      throw new Mem0Error('invalid_response', 'Mem0 create response did not contain a valid memory ID.')
    }
    return { ok: true, entry }
  } catch (err) {
    const mErr = toMem0Error(err, cfg ? cfg.apiKey : null)
    return {
      ok: false,
      code: mErr.code,
      message: safeSlice(mErr.rawMessage, MAX_ERROR_MESSAGE_CHARS) || 'Mem0 request failed',
    }
  }
}

/**
 * `memory.update` — updates an existing Mem0 memory's text and metadata.
 * @param {PluginMemoryBackendUpdateRequest} req
 * @returns {Promise<PluginMemoryBackendUpdateResult>}
 */
async function handleUpdate(req) {
  /** @type {Mem0Config | null} */
  let cfg = null
  try {
    cfg = await readConfig()
    const scope = normalizeScope(req && req.scope)
    const id = validateMemoryId(req && req.id)
    const draft = validateDraft(req && req.draft)
    const source = normalizeSource(req && req.source)

    const metadata = buildWriteMetadata(scope, draft, source)
    const text = encodeMemoryText(draft)
    const payload = {
      text,
      metadata,
      ...(cfg.orgId ? { org_id: cfg.orgId } : {}),
      ...(cfg.projectId ? { project_id: cfg.projectId } : {}),
    }

    const useOss = !cfg.endpoint.isCloud && detectedCrudMode === 'oss'
    const path = (useOss ? '/memories/' : '/v1/memories/') + encodeURIComponent(id) + (useOss ? '' : '/')
    const res = await mem0Fetch(cfg, 'PUT', path, { body: payload })
    if (res.status < 200 || res.status >= 300) {
      throw mapHttpError(res.status, res.body, cfg.apiKey)
    }

    const parsed = parseJsonBody(res, true)
    const rawRecord = isObject(parsed) ? parsed : {}
    const enriched = {
      ...rawRecord,
      id: typeof rawRecord.id === 'string' && rawRecord.id.trim() ? rawRecord.id.trim() : id,
      memory: extractRawText(rawRecord) || text,
      metadata: isObject(rawRecord.metadata) ? { ...metadata, ...rawRecord.metadata } : metadata,
    }
    const entry = decodeMemoryEntry(enriched, cfg, { draft, source })
    if (!entry) {
      throw new Mem0Error('invalid_response', 'Mem0 update response did not contain a valid memory ID.')
    }
    return { ok: true, entry }
  } catch (err) {
    const mErr = toMem0Error(err, cfg ? cfg.apiKey : null)
    return {
      ok: false,
      code: mErr.code,
      message: safeSlice(mErr.rawMessage, MAX_ERROR_MESSAGE_CHARS) || 'Mem0 request failed',
    }
  }
}

/**
 * `memory.delete` — deletes a memory entry by ID (404 resolves cleanly with `deleted: false`).
 * @param {PluginMemoryBackendDeleteRequest} req
 * @returns {Promise<PluginMemoryBackendDeleteResult>}
 */
async function handleDelete(req) {
  /** @type {Mem0Config | null} */
  let cfg = null
  try {
    cfg = await readConfig()
    normalizeScope(req && req.scope)
    const id = validateMemoryId(req && req.id)

    const qs = buildQueryString({
      org_id: cfg.orgId,
      project_id: cfg.projectId,
    })
    const useOss = !cfg.endpoint.isCloud && detectedCrudMode === 'oss'
    const path =
      (useOss ? '/memories/' : '/v1/memories/') +
      encodeURIComponent(id) +
      (useOss ? '' : '/') +
      qs

    const res = await mem0Fetch(cfg, 'DELETE', path)
    if (res.status === 404) {
      return { ok: true, deleted: false }
    }
    if (res.status < 200 || res.status >= 300) {
      throw mapHttpError(res.status, res.body, cfg.apiKey)
    }
    return { ok: true, deleted: true }
  } catch (err) {
    const mErr = toMem0Error(err, cfg ? cfg.apiKey : null)
    return {
      ok: false,
      code: mErr.code,
      message: safeSlice(mErr.rawMessage, MAX_ERROR_MESSAGE_CHARS) || 'Mem0 request failed',
    }
  }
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

/**
 * Probes Mem0 connectivity and updates the plugin status line.
 * @param {string} [hintLocale]
 * @returns {Promise<{ ok: boolean; message: string }>}
 */
async function runConnectionTest(hintLocale) {
  const zh = await isChineseLocale(hintLocale)
  const started = Date.now()
  const status = await handleGetStatus()
  const elapsed = Date.now() - started

  if (status.healthy) {
    const counts = status.counts || {}
    const total = (counts.global || 0) + (counts.project || 0) + (counts.bot || 0)
    const summary = zh
      ? '连接成功（' + elapsed + ' ms）· 共 ' + total + ' 条记忆'
      : 'Connected (' + elapsed + ' ms) - ' + total + ' memories accessible'
    lastCheckResult = { ok: true, at: Date.now(), summary }
    try {
      await kettu.call('status.set', summary.slice(0, 120))
    } catch {
      // Ignore status line update errors.
    }
    return { ok: true, message: summary }
  }

  const raw = status.summary || (zh ? '未知错误' : 'Unknown error')
  const summary = (zh ? '连接失败：' : 'Connection failed: ') + raw
  lastCheckResult = { ok: false, at: Date.now(), summary }
  try {
    await kettu.call('status.set', summary.slice(0, 120))
  } catch {
    // Ignore status line update errors.
  }
  return { ok: false, message: summary }
}

/**
 * Renders the plugin detail status view on the plugin's Marketplace page.
 * @param {string} [hintLocale]
 * @returns {Promise<DetailViewData>}
 */
async function renderStatusView(hintLocale) {
  const zh = await isChineseLocale(hintLocale)
  const endpointRaw = String((await kettu.call('settings.get', 'endpoint')) || DEFAULT_ENDPOINT).trim()
  const userId = String((await kettu.call('settings.get', 'userId')) || '').trim()
  const orgId = String((await kettu.call('settings.get', 'orgId')) || '').trim()
  const projectId = String((await kettu.call('settings.get', 'projectId')) || '').trim()
  const contextLimit = String((await kettu.call('settings.get', 'contextLimit')) || String(DEFAULT_CONTEXT_LIMIT)).trim()
  const hasApiKey = Boolean(await kettu.call('settings.secret', 'apiKey'))

  let endpointDisplay = endpointRaw || (zh ? '未配置' : 'Not set')
  let isCloud = false
  let endpointValid = false
  if (endpointRaw) {
    try {
      const parsed = parseEndpointUrl(endpointRaw)
      endpointDisplay = parsed.origin + (parsed.basePath || '')
      isCloud = parsed.isCloud
      endpointValid = true
    } catch {
      endpointDisplay = endpointRaw + (zh ? '（地址格式无效）' : ' (invalid URL)')
    }
  }

  const readyToTest = endpointValid && Boolean(userId) && (!isCloud || hasApiKey)

  /** @type {Array<{ label: string; value: string; mono?: boolean }>} */
  const fields = [
    {
      label: zh ? '端点地址' : 'Endpoint',
      value: endpointDisplay,
      mono: Boolean(endpointRaw),
    },
    {
      label: zh ? '部署模式' : 'Mode',
      value: isCloud
        ? zh
          ? 'Mem0 Cloud'
          : 'Mem0 Cloud'
        : zh
          ? '自托管 Mem0 服务'
          : 'Self-hosted Mem0',
    },
    {
      label: zh ? '用户 ID (user_id)' : 'User ID',
      value: userId || (zh ? '未配置' : 'Not set'),
      mono: Boolean(userId),
    },
    {
      label: zh ? 'API 密钥' : 'API Key',
      value: hasApiKey
        ? zh
          ? '已配置（系统钥匙串加密保存）'
          : 'Configured (stored in system keychain)'
        : isCloud
          ? zh
            ? '未配置（Mem0 Cloud 必填）'
            : 'Missing (required for Mem0 Cloud)'
          : zh
            ? '未配置（本地/无鉴权自托管可选）'
            : 'Not set (optional for self-hosted)',
    },
    {
      label: zh ? '组织 / 项目范围' : 'Org / Project',
      value:
        orgId || projectId
          ? (orgId ? 'org=' + orgId : '') +
            (orgId && projectId ? ' · ' : '') +
            (projectId ? 'project=' + projectId : '')
          : zh
            ? '默认工作区'
            : 'Default workspace',
      mono: Boolean(orgId || projectId),
    },
    {
      label: zh ? '开场注入上限' : 'Session context limit',
      value: zh ? contextLimit + ' 条记忆' : contextLimit + ' memories',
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
  } else if (readyToTest) {
    badges.push({ text: zh ? '待测试' : 'Ready to test', tone: 'info' })
  } else {
    badges.push({ text: zh ? '待配置' : 'Needs setup', tone: 'warning' })
  }

  const body = zh
    ? [
        '### 作用域隔离映射',
        '',
        '| Kettu 记忆层 | Mem0 标识符 | 说明 |',
        '| --- | --- | --- |',
        '| 全局记忆 (`global`) | `user_id` | 跨应用共享偏好，可读取其他 Mem0 应用写入的记忆 |',
        '| 项目记忆 (`project`) | `user_id` + `run_id` | 按归一化跨机项目键隔离，不发送本机文件路径 |',
        '| Bot 记忆 (`bot`) | `user_id` + `agent_id` | 按 Bot ID 独立隔离 |',
        '',
        '测试通过后，前往 **设置 › 记忆** 将全局、项目或 Bot 层切换为 **Mem0 记忆** 即可启用。',
      ].join('\n')
    : [
        '### Scope isolation mapping',
        '',
        '| Kettu layer | Mem0 identifiers | Behavior |',
        '| --- | --- | --- |',
        '| Global (`global`) | `user_id` | Shared across apps; also decodes external Mem0 memories |',
        '| Project (`project`) | `user_id` + `run_id` | Isolated per normalized project key (never sends local paths) |',
        '| Bot (`bot`) | `user_id` + `agent_id` | Isolated per Bot ID |',
        '',
        'After testing succeeds, open **Settings > Memory** and select **Mem0** for your preferred layers.',
      ].join('\n')

  return {
    title: zh ? 'Mem0 语义记忆' : 'Mem0 Semantic Memory',
    subtitle: zh
      ? '支持 Mem0 Cloud 与自托管 Mem0 服务的可插拔语义记忆后端'
      : 'Pluggable semantic memory backend for Mem0 Cloud and self-hosted Mem0',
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

kettu.on('memory.getStatus', () => handleGetStatus())
kettu.on('memory.getSessionContext', (req) => handleGetSessionContext(req))
kettu.on('memory.list', (req) => handleList(req))
kettu.on('memory.get', (req) => handleGet(req))
kettu.on('memory.create', (req) => handleCreate(req))
kettu.on('memory.update', (req) => handleUpdate(req))
kettu.on('memory.delete', (req) => handleDelete(req))

kettu.on('view.data', async ({ view, locale }) => {
  if (view !== 'status') return
  return renderStatusView(locale)
})

kettu.on('view.action', async ({ view, action, locale }) => {
  if (view !== 'status' || action !== 'test') return
  const result = await runConnectionTest(locale)
  return result.ok ? { notice: result.message } : { error: result.message }
})

kettu.on('action.run', async ({ action, locale }) => {
  if (action !== 'test') return
  const result = await runConnectionTest(locale)
  return result.ok ? { notice: result.message } : { error: result.message }
})

kettu.on('settings.changed', () => {
  detectedSearchMode = null
  detectedCrudMode = null
  lastCheckResult = null
})
