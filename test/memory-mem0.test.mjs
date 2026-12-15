import assert from 'node:assert/strict'
import test from 'node:test'
import { loadPlugin } from '../test-support/harness.mjs'

const VALID_ID_RE = /^[A-Za-z0-9._:/-]{1,128}$/

/**
 * In-memory Mem0 REST API mock supporting:
 * - Mem0 Cloud v1/v2 routes (`/v1/memories/`, `/v1/memories/search/`, `/v2/memories/search/`, `/v1/memories/{id}/`)
 * - Self-hosted OSS unversioned routes (`/memories`, `/search`, `/memories/{id}`)
 * - Both bare-array and `{ results, count, next }` paginated response shapes
 * - Realistic Mem0 behavior where `GET /v1/memories/?user_id=X` without `run_id`/`agent_id`
 *   returns all memories for user X (testing plugin-side scope isolation!)
 */
function createMockMem0(opts = {}) {
  const apiKey = opts.apiKey ?? 'm0-test-secret-key-9999'
  const requireAuth = opts.requireAuth ?? true
  const mode = opts.mode ?? 'v1' // 'v1' | 'v2-search' | 'oss'
  const envelope = opts.envelope ?? 'results' // 'results' | 'array'
  const pageSizeCap = opts.pageSizeCap ?? 100
  const basePath = opts.basePath ?? ''
  const forcedStatus = opts.forcedStatus ?? null // { status, body }

  /** @type {Map<string, Record<string, unknown>>} */
  const store = new Map()
  let nextId = 1
  let nowCounter = Date.UTC(2026, 11, 15, 10, 0, 0)

  function seed(record) {
    const id = record.id ?? `mem-${String(nextId++).padStart(4, '0')}`
    const ts = new Date((nowCounter += 1000)).toISOString()
    const full = {
      id,
      memory: record.memory ?? '',
      user_id: record.user_id ?? 'alice',
      ...(record.run_id ? { run_id: record.run_id } : {}),
      ...(record.agent_id ? { agent_id: record.agent_id } : {}),
      ...(record.org_id ? { org_id: record.org_id } : {}),
      ...(record.project_id ? { project_id: record.project_id } : {}),
      metadata: record.metadata ?? {},
      created_at: record.created_at ?? ts,
      updated_at: record.updated_at ?? record.created_at ?? ts,
    }
    store.set(id, full)
    return full
  }

  function matchesFilters(item, { userId, runId, agentId, orgId, projectId }) {
    if (userId && item.user_id !== userId) return false
    if (runId && item.run_id !== runId) return false
    if (agentId && item.agent_id !== agentId) return false
    if (orgId && item.org_id !== orgId) return false
    if (projectId && item.project_id !== projectId) return false
    return true
  }

  function parseV2Filter(filters) {
    const out = {}
    if (!filters || typeof filters !== 'object') return out
    const list = Array.isArray(filters.AND) ? filters.AND : [filters]
    for (const clause of list) {
      if (clause.user_id) out.userId = clause.user_id
      if (clause.run_id) out.runId = clause.run_id
      if (clause.agent_id) out.agentId = clause.agent_id
    }
    return out
  }

  function fetch(req) {
    if (forcedStatus) {
      return { status: forcedStatus.status, body: forcedStatus.body ?? { detail: 'forced error' } }
    }

    if (requireAuth) {
      const auth = req.headers['authorization']
      if (auth !== `Token ${apiKey}`) {
        return { status: 401, body: { detail: 'Invalid API key' } }
      }
    }

    const parsed = new URL(req.url)
    let pathname = parsed.pathname
    if (basePath && pathname.startsWith(basePath)) {
      pathname = pathname.slice(basePath.length) || '/'
    }

    const listPath = mode === 'oss' ? '/memories' : '/v1/memories/'
    const searchPath =
      mode === 'oss'
        ? '/search'
        : mode === 'v2-search'
          ? '/v2/memories/search/'
          : '/v1/memories/search/'
    const itemPrefix = mode === 'oss' ? '/memories/' : '/v1/memories/'

    // Search endpoint
    if (req.method === 'POST' && pathname === searchPath) {
      const body = req.body ?? {}
      const query = String(body.query ?? '').toLowerCase()
      const filterIds =
        mode === 'v2-search'
          ? {
              ...parseV2Filter(body.filters),
              orgId: body.org_id,
              projectId: body.project_id,
            }
          : {
              userId: body.user_id,
              runId: body.run_id,
              agentId: body.agent_id,
              orgId: body.org_id,
              projectId: body.project_id,
            }
      const limit = Number(body.top_k ?? body.limit ?? 20)
      const tokens = query.split(/\s+/).filter(Boolean)
      const scored = [...store.values()]
        .filter((item) => matchesFilters(item, filterIds))
        .map((item) => {
          const hay = `${item.memory} ${JSON.stringify(item.metadata ?? {})}`.toLowerCase()
          let score = 0
          for (const tok of tokens) {
            if (hay.includes(tok)) score += 1
          }
          return { item, score }
        })
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((r) => ({ ...r.item, score: r.score / Math.max(1, tokens.length) }))

      return {
        status: 200,
        body: envelope === 'array' ? scored : { results: scored },
      }
    }

    // Return 410 on v1 search when testing v2-search fallback
    if (req.method === 'POST' && mode === 'v2-search' && pathname === '/v1/memories/search/') {
      return { status: 410, body: { detail: 'v1 search deprecated, use /v2/memories/search/' } }
    }

    // List endpoint
    if (req.method === 'GET' && (pathname === listPath || pathname === listPath.replace(/\/$/, ''))) {
      const userId = parsed.searchParams.get('user_id') ?? undefined
      const runId = parsed.searchParams.get('run_id') ?? undefined
      const agentId = parsed.searchParams.get('agent_id') ?? undefined
      const orgId = parsed.searchParams.get('org_id') ?? undefined
      const projectId = parsed.searchParams.get('project_id') ?? undefined
      const page = Math.max(1, Number(parsed.searchParams.get('page') ?? '1'))
      const reqPageSize = Math.max(1, Number(parsed.searchParams.get('page_size') ?? '100'))
      const pageSize = Math.min(pageSizeCap, reqPageSize)

      const all = [...store.values()].filter((item) =>
        matchesFilters(item, { userId, runId, agentId, orgId, projectId }),
      )

      if (envelope === 'array') {
        return { status: 200, body: all }
      }
      const start = (page - 1) * pageSize
      const slice = all.slice(start, start + pageSize)
      const hasNext = start + slice.length < all.length
      return {
        status: 200,
        body: {
          count: all.length,
          next: hasNext ? `${parsed.origin}${pathname}?page=${page + 1}&page_size=${pageSize}` : null,
          previous: page > 1 ? `${parsed.origin}${pathname}?page=${page - 1}&page_size=${pageSize}` : null,
          results: slice,
        },
      }
    }

    // Create endpoint
    if (req.method === 'POST' && (pathname === listPath || pathname === listPath.replace(/\/$/, ''))) {
      const body = req.body ?? {}
      const content = Array.isArray(body.messages) && body.messages[0] ? String(body.messages[0].content ?? '') : ''
      const created = seed({
        memory: content,
        user_id: body.user_id,
        run_id: body.run_id,
        agent_id: body.agent_id,
        org_id: body.org_id,
        project_id: body.project_id,
        metadata: body.metadata ?? {},
      })
      if (envelope === 'array') {
        return { status: 200, body: [{ id: created.id, memory: created.memory, event: 'ADD' }] }
      }
      return {
        status: 200,
        body: {
          results: [
            {
              id: created.id,
              memory: created.memory,
              event: 'ADD',
              metadata: created.metadata,
              created_at: created.created_at,
              updated_at: created.updated_at,
            },
          ],
        },
      }
    }

    // Single memory GET / PUT / DELETE
    if (pathname.startsWith(itemPrefix)) {
      const rest = pathname.slice(itemPrefix.length).replace(/\/$/, '')
      if (rest && !rest.includes('/')) {
        const id = decodeURIComponent(rest)
        const existing = store.get(id)

        if (req.method === 'GET') {
          if (!existing) return { status: 404, body: { detail: 'Memory not found' } }
          return { status: 200, body: existing }
        }

        if (req.method === 'PUT') {
          if (!existing) return { status: 404, body: { detail: 'Memory not found' } }
          const body = req.body ?? {}
          const updated = {
            ...existing,
            memory: typeof body.text === 'string' ? body.text : existing.memory,
            metadata: body.metadata ? { ...body.metadata } : existing.metadata,
            updated_at: new Date((nowCounter += 1000)).toISOString(),
          }
          store.set(id, updated)
          return { status: 200, body: updated }
        }

        if (req.method === 'DELETE') {
          if (!existing) return { status: 404, body: { detail: 'Memory not found' } }
          store.delete(id)
          return { status: 204, body: '' }
        }
      }
    }

    return { status: 404, body: { detail: `Route not found: ${req.method} ${pathname}` } }
  }

  return { store, seed, fetch, apiKey }
}

test('memory-mem0: Mem0 Cloud 7-event lifecycle, org/project params, semantic search, pagination, and externalUrl', async () => {
  const mem0 = createMockMem0({ envelope: 'results', pageSizeCap: 2 })
  const plugin = loadPlugin('memory-mem0', {
    settings: {
      endpoint: 'https://api.mem0.ai',
      userId: 'alice',
      orgId: 'org-acme',
      projectId: 'proj-workspace',
      contextLimit: '20',
    },
    secrets: { apiKey: mem0.apiKey },
    fetch: mem0.fetch,
  })

  // 1. Create global memories
  const c1 = await plugin.hook('memory.create', {
    scope: { layer: 'global' },
    draft: {
      title: 'Package manager preference',
      description: 'Always use pnpm instead of npm for Node workspaces',
      body: 'Use pnpm for installing dependencies and running scripts across all repos.',
    },
    source: { agentId: 'claude-code', sessionId: 'sess-101' },
  })
  assert.equal(c1.ok, true)
  assert.match(c1.entry.id, VALID_ID_RE)
  assert.equal(c1.entry.title, 'Package manager preference')
  assert.equal(c1.entry.description, 'Always use pnpm instead of npm for Node workspaces')
  assert.equal(c1.entry.body, 'Use pnpm for installing dependencies and running scripts across all repos.')
  assert.deepEqual(c1.entry.source, { agentId: 'claude-code', sessionId: 'sess-101' })
  assert.ok(c1.entry.externalUrl?.startsWith('https://app.mem0.ai/dashboard/memories?memory_id='))
  assert.equal(Number.isSafeInteger(c1.entry.createdAt), true)
  assert.equal(Number.isSafeInteger(c1.entry.updatedAt), true)

  // Verify request payload & headers
  const createReq = plugin.requests[0]
  assert.equal(createReq.method, 'POST')
  assert.equal(createReq.url, 'https://api.mem0.ai/v1/memories/')
  assert.equal(createReq.headers['authorization'], `Token ${mem0.apiKey}`)
  assert.equal(createReq.body.infer, false)
  assert.equal(createReq.body.user_id, 'alice')
  assert.equal(createReq.body.org_id, 'org-acme')
  assert.equal(createReq.body.project_id, 'proj-workspace')
  assert.equal(createReq.body.metadata.kettu_layer, 'global')
  assert.equal(createReq.body.metadata.kettu_source_agent, 'claude-code')
  assert.equal(createReq.body.metadata.kettu_source_session, 'sess-101')

  const c2 = await plugin.hook('memory.create', {
    scope: { layer: 'global' },
    draft: {
      title: 'Concise Chinese replies',
      description: 'Respond in Simplified Chinese with English technical terms',
      body: 'Keep explanations concise and avoid unnecessary preamble.',
    },
    source: { agentId: null, sessionId: null },
  })
  assert.equal(c2.ok, true)

  const c3 = await plugin.hook('memory.create', {
    scope: { layer: 'global' },
    draft: {
      title: 'Docker loopback binding',
      description: 'Bind local test containers strictly to 127.0.0.1',
      body: 'Never expose local Docker test ports to 0.0.0.0.',
    },
    source: { agentId: 'codex', sessionId: 'sess-202' },
  })
  assert.equal(c3.ok, true)

  // 2. Get single memory (and null on missing)
  const fetched = await plugin.hook('memory.get', { scope: { layer: 'global' }, id: c1.entry.id })
  assert.equal(fetched.id, c1.entry.id)
  assert.equal(fetched.body, 'Use pnpm for installing dependencies and running scripts across all repos.')
  const missing = await plugin.emit('memory.get', { scope: { layer: 'global' }, id: 'does-not-exist' })
  assert.deepEqual(missing, [null])

  // 3. Update memory
  const updated = await plugin.hook('memory.update', {
    scope: { layer: 'global' },
    id: c1.entry.id,
    draft: {
      title: 'Package manager preference',
      description: 'Prefer pnpm v10 with strict lockfiles',
      body: 'Always run pnpm install --frozen-lockfile in CI.',
    },
    source: { agentId: 'claude-code', sessionId: 'sess-105' },
  })
  assert.equal(updated.ok, true)
  assert.equal(updated.entry.description, 'Prefer pnpm v10 with strict lockfiles')
  assert.equal(updated.entry.body, 'Always run pnpm install --frozen-lockfile in CI.')
  assert.equal(updated.entry.source.sessionId, 'sess-105')

  // 4. Paginated list (empty query -> mode: 'keyword', walks server pages cleanly)
  const page1 = await plugin.hook('memory.list', {
    scope: { layer: 'global' },
    offset: 0,
    limit: 2,
  })
  assert.equal(page1.mode, 'keyword')
  assert.equal(page1.items.length, 2)
  assert.equal(page1.hasMore, true)
  assert.equal(page1.total, 3)

  const page2 = await plugin.hook('memory.list', {
    scope: { layer: 'global' },
    offset: 2,
    limit: 2,
  })
  assert.equal(page2.mode, 'keyword')
  assert.equal(page2.items.length, 1)
  assert.equal(page2.hasMore, false)
  assert.equal(page2.total, 3)

  // 5. Semantic search (non-empty query -> mode: 'semantic')
  const searchRes = await plugin.hook('memory.list', {
    scope: { layer: 'global' },
    query: 'docker loopback',
    offset: 0,
    limit: 10,
  })
  assert.equal(searchRes.mode, 'semantic')
  assert.equal(searchRes.items.length, 1)
  assert.equal(searchRes.items[0].id, c3.entry.id)
  assert.equal(searchRes.hasMore, false)

  // 6. Session context with maxBytes budget
  const fullCtx = await plugin.hook('memory.getSessionContext', {
    scope: { layer: 'global' },
    maxBytes: 4096,
  })
  assert.equal(fullCtx.kind, 'entries')
  assert.equal(fullCtx.entries.length, 3)
  assert.equal(fullCtx.total, 3)
  assert.ok(plugin.requests.at(-1).timeoutMs <= 1500)

  const tightCtx = await plugin.hook('memory.getSessionContext', {
    scope: { layer: 'global' },
    maxBytes: 110,
  })
  assert.equal(tightCtx.kind, 'entries')
  assert.equal(tightCtx.entries.length, 1)
  assert.equal(tightCtx.total, 3)

  // 7. Status check
  const status = await plugin.hook('memory.getStatus', {})
  assert.equal(status.healthy, true)
  assert.equal(status.counts.global, 3)
  assert.equal(status.counts.project, 0)
  assert.equal(status.counts.bot, 0)

  // 8. Delete existing + delete missing (idempotent deleted: false)
  const del1 = await plugin.hook('memory.delete', { scope: { layer: 'global' }, id: c2.entry.id })
  assert.deepEqual(del1, { ok: true, deleted: true })
  const del2 = await plugin.hook('memory.delete', { scope: { layer: 'global' }, id: c2.entry.id })
  assert.deepEqual(del2, { ok: true, deleted: false })
})

test('memory-mem0: strict scope isolation across global, projectKey, and botId with zero local paths', async () => {
  const mem0 = createMockMem0({ envelope: 'array' })
  const plugin = loadPlugin('memory-mem0', {
    settings: { endpoint: 'https://api.mem0.ai', userId: 'dev-user' },
    secrets: { apiKey: mem0.apiKey },
    fetch: mem0.fetch,
  })

  const g = await plugin.hook('memory.create', {
    scope: { layer: 'global' },
    draft: { title: 'Global note', description: 'Shared preference', body: 'Global body text' },
    source: { agentId: null, sessionId: null },
  })
  const pA = await plugin.hook('memory.create', {
    scope: { layer: 'project', projectKey: 'github.com/acme/alpha', projectName: 'Alpha' },
    draft: { title: 'Alpha build', description: 'Run make test', body: 'Alpha uses Go 1.24' },
    source: { agentId: 'claude-code', sessionId: 's-alpha' },
  })
  const pB = await plugin.hook('memory.create', {
    scope: { layer: 'project', projectKey: 'github.com/acme/beta', projectName: 'Beta' },
    draft: { title: 'Beta build', description: 'Run cargo test', body: 'Beta uses Rust 1.85' },
    source: { agentId: 'codex', sessionId: 's-beta' },
  })
  const b1 = await plugin.hook('memory.create', {
    scope: { layer: 'bot', botId: 'bot-triage', botName: 'Triage Bot' },
    draft: { title: 'Triage policy', description: 'Never add ready label', body: 'Only maintainer approves' },
    source: { agentId: 'claude-code', sessionId: 's-bot' },
  })
  assert.ok(g.ok && pA.ok && pB.ok && b1.ok)

  // Check Mem0 scoping identifiers sent on create
  const postReqs = plugin.requests.filter((r) => r.method === 'POST')
  assert.equal(postReqs[0].body.run_id, undefined)
  assert.equal(postReqs[0].body.agent_id, undefined)
  assert.equal(postReqs[1].body.run_id, 'kettu:project:github.com/acme/alpha')
  assert.equal(postReqs[1].body.metadata.kettu_project_key, 'github.com/acme/alpha')
  assert.equal(postReqs[1].body.metadata.kettu_project_name, 'Alpha')
  assert.equal(postReqs[3].body.agent_id, 'kettu:bot:bot-triage')
  assert.equal(postReqs[3].body.metadata.kettu_bot_id, 'bot-triage')
  assert.equal(postReqs[3].body.metadata.kettu_bot_name, 'Triage Bot')

  // Global list must NOT leak project or bot records even though mock returns all user_id items!
  const globalList = await plugin.hook('memory.list', {
    scope: { layer: 'global' },
    offset: 0,
    limit: 50,
  })
  assert.deepEqual(
    globalList.items.map((i) => i.id),
    [g.entry.id],
  )

  // Project A sees only Project A
  const projAList = await plugin.hook('memory.list', {
    scope: { layer: 'project', projectKey: 'github.com/acme/alpha', projectName: 'Alpha' },
    offset: 0,
    limit: 50,
  })
  assert.deepEqual(
    projAList.items.map((i) => i.id),
    [pA.entry.id],
  )

  // Bot sees only Bot
  const botList = await plugin.hook('memory.list', {
    scope: { layer: 'bot', botId: 'bot-triage', botName: 'Triage Bot' },
    offset: 0,
    limit: 50,
  })
  assert.deepEqual(
    botList.items.map((i) => i.id),
    [b1.entry.id],
  )

  // Cross-scope memory.get returns null (blocks cross-layer ID probing)
  const crossGet = await plugin.emit('memory.get', {
    scope: { layer: 'global' },
    id: pA.entry.id,
  })
  assert.deepEqual(crossGet, [null])

  // Status counts reflect all 3 layers accurately
  const status = await plugin.hook('memory.getStatus', {})
  assert.equal(status.healthy, true)
  assert.deepEqual(status.counts, { global: 1, project: 2, bot: 1 })

  // Filesystem paths as projectKey are rejected
  const badPathCreate = await plugin.hook('memory.create', {
    scope: { layer: 'project', projectKey: '/Users/alice/secret-repo', projectName: 'Secret' },
    draft: { title: 'Test', description: 'Desc', body: 'Body' },
    source: { agentId: null, sessionId: null },
  })
  assert.equal(badPathCreate.ok, false)
  assert.equal(badPathCreate.code, 'invalid_params')
})

test('memory-mem0: decodes external non-Kettu Mem0 memories gracefully within strict caps', async () => {
  const mem0 = createMockMem0({ envelope: 'results' })
  const longText =
    'User strongly prefers functional TypeScript patterns without class inheritance, uses strict null checks, ' +
    'and wants every PR verified with unit tests before merge. ' +
    'A'.repeat(9000)

  mem0.seed({
    id: 'ext-mem-01',
    user_id: 'alice',
    memory: longText,
    metadata: { app: 'chatgpt' },
    created_at: 1765000000, // Unix seconds
    updated_at: '2026-12-15T12:30:00Z',
  })
  mem0.seed({
    id: 'ext-mem-02',
    user_id: 'alice',
    memory: '## Favorite editor\nUses Neovim with lazy.nvim and catppuccin mocha.',
    metadata: null,
  })
  // Malformed external ID (path traversal) should be safely ignored
  mem0.seed({
    id: '../bad-id',
    user_id: 'alice',
    memory: 'Should be skipped',
    metadata: {},
  })

  const plugin = loadPlugin('memory-mem0', {
    settings: { endpoint: 'https://api.mem0.ai', userId: 'alice' },
    secrets: { apiKey: mem0.apiKey },
    fetch: mem0.fetch,
  })

  const listed = await plugin.hook('memory.list', {
    scope: { layer: 'global' },
    offset: 0,
    limit: 20,
  })
  assert.equal(listed.items.length, 2)

  const ext1 = listed.items.find((i) => i.id === 'ext-mem-01')
  assert.ok(ext1)
  assert.ok(ext1.title.length >= 1 && ext1.title.length <= 80)
  assert.ok(!ext1.title.includes('\n'))
  assert.ok(ext1.description.length >= 1 && ext1.description.length <= 200)
  assert.ok(!ext1.description.includes('\n'))
  assert.equal(ext1.body.length, 8000)
  assert.equal(ext1.createdAt, 1765000000000)
  assert.equal(ext1.updatedAt, Date.parse('2026-12-15T12:30:00Z'))
  assert.deepEqual(ext1.source, { agentId: null, sessionId: null })

  const ext2 = listed.items.find((i) => i.id === 'ext-mem-02')
  assert.ok(ext2)
  assert.equal(ext2.title, 'Favorite editor')
  assert.ok(ext2.description.includes('Neovim'))
})

test('memory-mem0: self-hosted unauthenticated OSS server and v2 search fallback work cleanly', async () => {
  // 1. Self-hosted OSS server without API key and unversioned routes (`/memories`, `/search`)
  const oss = createMockMem0({ requireAuth: false, mode: 'oss', envelope: 'array' })
  const selfHosted = loadPlugin('memory-mem0', {
    settings: {
      endpoint: 'http://127.0.0.1:8000',
      userId: 'local-dev',
    },
    fetch: oss.fetch,
  })

  const created = await selfHosted.hook('memory.create', {
    scope: { layer: 'global' },
    draft: {
      title: 'Local GPU setup',
      description: 'Ollama listens on port 11434',
      body: 'Use qwen3:32b for local embeddings and memory extraction.',
    },
    source: { agentId: null, sessionId: null },
  })
  assert.equal(created.ok, true)
  assert.equal(created.entry.externalUrl, undefined)
  // Verify no Authorization header was sent
  assert.equal(selfHosted.requests.every((r) => r.headers['authorization'] === undefined), true)

  const found = await selfHosted.hook('memory.list', {
    scope: { layer: 'global' },
    query: 'ollama gpu',
    offset: 0,
    limit: 10,
  })
  assert.equal(found.mode, 'semantic')
  assert.equal(found.items.length, 1)
  assert.equal(found.items[0].id, created.entry.id)

  const got = await selfHosted.hook('memory.get', { scope: { layer: 'global' }, id: created.entry.id })
  assert.equal(got.id, created.entry.id)

  // 2. Mem0 v2 search fallback when `/v1/memories/search/` returns 410
  const v2 = createMockMem0({ mode: 'v2-search', envelope: 'results' })
  v2.seed({
    id: 'v2-mem-1',
    user_id: 'alice',
    run_id: 'kettu:project:acme/web',
    memory: 'Next.js app router migration notes',
    metadata: {
      kettu_layer: 'project',
      kettu_project_key: 'acme/web',
      kettu_title: 'App Router',
      kettu_description: 'Next.js migration notes',
    },
  })
  const v2Plugin = loadPlugin('memory-mem0', {
    settings: { endpoint: 'https://api.mem0.ai', userId: 'alice' },
    secrets: { apiKey: v2.apiKey },
    fetch: v2.fetch,
  })
  const v2Search = await v2Plugin.hook('memory.list', {
    scope: { layer: 'project', projectKey: 'acme/web', projectName: 'Web' },
    query: 'router migration',
    offset: 0,
    limit: 10,
  })
  assert.equal(v2Search.mode, 'semantic')
  assert.equal(v2Search.items.length, 1)
  assert.equal(v2Search.items[0].id, 'v2-mem-1')
  assert.ok(v2Plugin.requests.some((r) => r.url.endsWith('/v2/memories/search/')))
})

test('memory-mem0: error code mapping (needs_setup, auth_failed, rate_limited, quota_exceeded, not_found) & secret redaction', async () => {
  // Missing API key on Mem0 Cloud -> needs_setup
  const noKeyCloud = loadPlugin('memory-mem0', {
    settings: { endpoint: 'https://api.mem0.ai', userId: 'alice' },
    fetch: () => {
      throw new Error('Should not perform HTTP request when API key is missing')
    },
  })
  const st = await noKeyCloud.hook('memory.getStatus', {})
  assert.equal(st.healthy, false)
  assert.match(st.summary, /needs_setup/i)

  const cr = await noKeyCloud.hook('memory.create', {
    scope: { layer: 'global' },
    draft: { title: 'A', description: 'B', body: 'C' },
    source: { agentId: null, sessionId: null },
  })
  assert.equal(cr.ok, false)
  assert.equal(cr.code, 'needs_setup')
  await assert.rejects(
    () => noKeyCloud.hook('memory.list', { scope: { layer: 'global' }, offset: 0, limit: 10 }),
    /needs_setup/,
  )

  // Missing userId -> needs_setup
  const noUser = loadPlugin('memory-mem0', {
    settings: { endpoint: 'http://127.0.0.1:8000', userId: '' },
    fetch: () => ({ status: 200, body: [] }),
  })
  const noUserCreate = await noUser.hook('memory.create', {
    scope: { layer: 'global' },
    draft: { title: 'A', description: 'B', body: 'C' },
    source: { agentId: null, sessionId: null },
  })
  assert.equal(noUserCreate.ok, false)
  assert.equal(noUserCreate.code, 'needs_setup')

  // HTTP 401 -> auth_failed + redacts leaked secret
  const secretKey = 'm0-super-sensitive-token-xyz'
  const authFail = loadPlugin('memory-mem0', {
    settings: { endpoint: 'https://api.mem0.ai', userId: 'alice' },
    secrets: { apiKey: secretKey },
    fetch: () => ({
      status: 401,
      body: { detail: `Rejected token ${secretKey}` },
    }),
  })
  const authRes = await authFail.hook('memory.create', {
    scope: { layer: 'global' },
    draft: { title: 'A', description: 'B', body: 'C' },
    source: { agentId: null, sessionId: null },
  })
  assert.equal(authRes.ok, false)
  assert.equal(authRes.code, 'auth_failed')
  assert.ok(!authRes.message.includes(secretKey), 'API key must be redacted from error messages')

  // HTTP 429 -> rate_limited
  const rateLimited = loadPlugin('memory-mem0', {
    settings: { endpoint: 'https://api.mem0.ai', userId: 'alice' },
    secrets: { apiKey: 'm0-key' },
    fetch: () => ({ status: 429, body: { detail: 'Too many requests' } }),
  })
  const rlRes = await rateLimited.hook('memory.create', {
    scope: { layer: 'global' },
    draft: { title: 'A', description: 'B', body: 'C' },
    source: { agentId: null, sessionId: null },
  })
  assert.equal(rlRes.ok, false)
  assert.equal(rlRes.code, 'rate_limited')

  // HTTP 402 -> quota_exceeded
  const quotaExceeded = loadPlugin('memory-mem0', {
    settings: { endpoint: 'https://api.mem0.ai', userId: 'alice' },
    secrets: { apiKey: 'm0-key' },
    fetch: () => ({ status: 402, body: { detail: 'Plan memory limit reached' } }),
  })
  const qRes = await quotaExceeded.hook('memory.create', {
    scope: { layer: 'global' },
    draft: { title: 'A', description: 'B', body: 'C' },
    source: { agentId: null, sessionId: null },
  })
  assert.equal(qRes.ok, false)
  assert.equal(qRes.code, 'quota_exceeded')

  // HTTP 404 on update -> not_found
  const notFound = loadPlugin('memory-mem0', {
    settings: { endpoint: 'https://api.mem0.ai', userId: 'alice' },
    secrets: { apiKey: 'm0-key' },
    fetch: () => ({ status: 404, body: { detail: 'Memory not found' } }),
  })
  const nfRes = await notFound.hook('memory.update', {
    scope: { layer: 'global' },
    id: 'missing-id',
    draft: { title: 'A', description: 'B', body: 'C' },
    source: { agentId: null, sessionId: null },
  })
  assert.equal(nfRes.ok, false)
  assert.equal(nfRes.code, 'not_found')

  // Invalid response JSON -> invalid_response
  const badJson = loadPlugin('memory-mem0', {
    settings: { endpoint: 'https://api.mem0.ai', userId: 'alice' },
    secrets: { apiKey: 'm0-key' },
    fetch: () => ({ status: 200, body: '<html>bad gateway</html>' }),
  })
  const bjRes = await badJson.hook('memory.create', {
    scope: { layer: 'global' },
    draft: { title: 'A', description: 'B', body: 'C' },
    source: { agentId: null, sessionId: null },
  })
  assert.equal(bjRes.ok, false)
  assert.equal(bjRes.code, 'invalid_response')
})

test('memory-mem0: status detail view (en & zh-CN), view.action, action.run, and settings.changed', async () => {
  const mem0 = createMockMem0({ envelope: 'results' })
  mem0.seed({ id: 'm1', user_id: 'alice', memory: 'Prefers dark mode', metadata: { kettu_layer: 'global' } })

  const plugin = loadPlugin('memory-mem0', {
    locale: 'zh-CN',
    settings: {
      endpoint: 'https://api.mem0.ai',
      userId: 'alice',
      orgId: 'org-1',
      projectId: 'proj-1',
      contextLimit: '30',
    },
    secrets: { apiKey: mem0.apiKey },
    fetch: mem0.fetch,
  })

  // Before test -> Ready to test
  const beforeZh = await plugin.hook('view.data', { view: 'status', params: {}, locale: 'zh-CN' })
  assert.equal(beforeZh.title, 'Mem0 语义记忆')
  assert.equal(beforeZh.badges[0].tone, 'info')
  assert.equal(beforeZh.actions[0].id, 'test')

  // Run connectivity test via view.action
  const viewAct = await plugin.hook('view.action', {
    view: 'status',
    action: 'test',
    params: {},
    locale: 'zh-CN',
  })
  assert.ok(viewAct.notice && viewAct.notice.includes('连接成功'))
  assert.equal(plugin.statuses.length, 1)

  // After test -> Connected badge in English view too
  const afterEn = await plugin.hook('view.data', { view: 'status', params: {}, locale: 'en' })
  assert.equal(afterEn.title, 'Mem0 Semantic Memory')
  assert.equal(afterEn.badges[0].tone, 'success')
  assert.equal(afterEn.fields.find((f) => f.label === 'User ID').value, 'alice')
  assert.equal(afterEn.fields.find((f) => f.label === 'Org / Project').value, 'org=org-1 · project=proj-1')

  // Run connectivity test via Search action (`action.run`)
  const searchAct = await plugin.hook('action.run', { action: 'test', locale: 'en' })
  assert.ok(searchAct.notice && searchAct.notice.includes('Connected'))

  // Changing settings resets cached status
  await plugin.emit('settings.changed', { key: 'apiKey', secret: true, value: null })
  plugin.setSecret('apiKey', '')
  const needsSetupView = await plugin.hook('view.data', { view: 'status', params: {}, locale: 'en' })
  assert.equal(needsSetupView.badges[0].tone, 'warning')
  assert.equal(needsSetupView.badges[0].text, 'Needs setup')

  const failAct = await plugin.hook('action.run', { action: 'test', locale: 'en' })
  assert.ok(failAct.error && failAct.error.includes('needs_setup'))
})

test('memory-mem0: cross-scope semantic search filtering, project/bot sessionContext, flat create, and 204 update', async () => {
  const mem0 = createMockMem0({ envelope: 'results' })
  mem0.seed({
    id: 'g-search-1',
    user_id: 'alice',
    memory: 'Always run vitest for TypeScript checks',
    metadata: { kettu_layer: 'global', kettu_title: 'Global Vitest', kettu_description: 'Global test runner' },
  })
  mem0.seed({
    id: 'p-search-1',
    user_id: 'alice',
    run_id: 'kettu:project:acme/core',
    memory: 'Always run vitest in acme/core with --run',
    metadata: {
      kettu_layer: 'project',
      kettu_project_key: 'acme/core',
      kettu_project_name: 'Core',
      kettu_title: 'Core Vitest',
      kettu_description: 'Core test command',
    },
  })
  mem0.seed({
    id: 'b-search-1',
    user_id: 'alice',
    agent_id: 'kettu:bot:qa-bot',
    memory: 'QA bot runs vitest smoke suite on PRs',
    metadata: {
      kettu_layer: 'bot',
      kettu_bot_id: 'qa-bot',
      kettu_bot_name: 'QA Bot',
      kettu_title: 'QA Vitest',
      kettu_description: 'Bot smoke tests',
    },
  })

  const plugin = loadPlugin('memory-mem0', {
    settings: { endpoint: 'https://api.mem0.ai', userId: 'alice' },
    secrets: { apiKey: mem0.apiKey },
    fetch: mem0.fetch,
  })

  // Global semantic search must exclude project and bot records even when Mem0 returns all user_id hits
  const globalSearch = await plugin.hook('memory.list', {
    scope: { layer: 'global' },
    query: 'vitest',
    offset: 0,
    limit: 10,
  })
  assert.equal(globalSearch.mode, 'semantic')
  assert.deepEqual(
    globalSearch.items.map((i) => i.id),
    ['g-search-1'],
  )

  // Project and bot getSessionContext stay strictly isolated
  const projCtx = await plugin.hook('memory.getSessionContext', {
    scope: { layer: 'project', projectKey: 'acme/core', projectName: 'Core' },
    maxBytes: 4096,
    projectName: 'Core',
  })
  assert.equal(projCtx.kind, 'entries')
  assert.deepEqual(
    projCtx.entries.map((e) => e.id),
    ['p-search-1'],
  )

  const botCtx = await plugin.hook('memory.getSessionContext', {
    scope: { layer: 'bot', botId: 'qa-bot', botName: 'QA Bot' },
    maxBytes: 4096,
  })
  assert.equal(botCtx.kind, 'entries')
  assert.deepEqual(
    botCtx.entries.map((e) => e.id),
    ['b-search-1'],
  )

  // Flat single-object POST response and 204 empty-body PUT response
  const customPlugin = loadPlugin('memory-mem0', {
    settings: { endpoint: 'http://127.0.0.1:8080/v1', userId: 'alice' },
    fetch: (req) => {
      assert.ok(!req.url.includes('/v1/v1/'), `Must not double-prefix /v1: ${req.url}`)
      if (req.method === 'POST') {
        return { status: 201, body: { id: 'flat-001', memory: 'Flat created text' } }
      }
      if (req.method === 'PUT') {
        return { status: 204, body: '' }
      }
      return { status: 200, body: [] }
    },
  })
  const flatCreated = await customPlugin.hook('memory.create', {
    scope: { layer: 'global' },
    draft: { title: 'Flat Title', description: 'Flat Desc', body: 'Flat Body' },
    source: { agentId: 'codex', sessionId: 's-flat' },
  })
  assert.equal(flatCreated.ok, true)
  assert.equal(flatCreated.entry.id, 'flat-001')
  assert.equal(flatCreated.entry.title, 'Flat Title')

  const emptyUpdated = await customPlugin.hook('memory.update', {
    scope: { layer: 'global' },
    id: 'flat-001',
    draft: { title: 'Updated Title', description: 'Updated Desc', body: 'Updated Body' },
    source: { agentId: 'codex', sessionId: 's-flat-2' },
  })
  assert.equal(emptyUpdated.ok, true)
  assert.equal(emptyUpdated.entry.id, 'flat-001')
  assert.equal(emptyUpdated.entry.title, 'Updated Title')
  assert.equal(emptyUpdated.entry.body, 'Updated Body')
})

