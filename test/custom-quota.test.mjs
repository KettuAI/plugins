import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { loadPlugin } from '../test-support/harness.mjs'

function expectedIdentityHash(brand, email) {
  return createHash('sha256')
    .update(`kettu:quota-account:v1\0${brand}\0${email.trim().toLowerCase()}`, 'utf8')
    .digest('hex')
}

test('custom-quota resolves bare origin to /v1/kettu/quotas, hashes emails locally, and auto-links matching provider', async () => {
  const plugin = loadPlugin('custom-quota', {
    settings: {
      endpoint: 'http://127.0.0.1:8317',
      authMode: 'bearer',
      matchProvider: true,
      hashEmails: true,
    },
    secrets: { token: 'sk-read-only-secret' },
    providers: [
      {
        id: 'local-gw',
        name: 'Local Gateway',
        kind: 'local',
        presetId: null,
        isLocal: true,
        endpoints: { chat: 'http://127.0.0.1:8317/v1' },
        models: ['claude-sonnet-4-6'],
      },
    ],
    fetch: () => ({
      status: 200,
      body: {
        version: 1,
        nextRefreshSeconds: 90,
        cards: [
          {
            id: 'work-claude',
            title: 'Claude Max',
            brand: 'Anthropic',
            tier: 'Max',
            accountEmail: ' Alice@Example.COM ',
            observedAt: 1_770_000_000_000,
            limits: [{ window: 'five_hour', label: '5-hour', usedPercent: 42, resetsAt: null }],
            route: { active: true },
          },
          {
            id: 'shared-pool',
            title: 'Shared Pool',
            brand: 'OpenAI',
            pooled: { count: 4 },
            accountEmail: 'should-not-hash@example.com',
            observedAt: 1_770_000_000_000,
            limits: [{ window: 'five_hour', label: '5-hour', usedPercent: 20, resetsAt: null }],
          },
          {
            id: 'explicit-route',
            title: 'Other Gateway',
            brand: 'gemini',
            observedAt: 1_770_000_000_000,
            limits: [{ window: 'five_hour', label: '5-hour', usedPercent: 10, resetsAt: null }],
            route: { providerId: 'custom-other', active: false },
          },
        ],
      },
    }),
  })

  const res = await plugin.hook('quota.read', { reason: 'manual', force: true, now: 1_770_000_000_000 })
  assert.equal(plugin.requests.length, 1)
  assert.equal(plugin.requests[0].url, 'http://127.0.0.1:8317/v1/kettu/quotas')
  assert.equal(plugin.requests[0].method, 'GET')
  assert.equal(plugin.requests[0].headers.authorization, 'Bearer sk-read-only-secret')

  assert.equal(res.version, 1)
  assert.equal(res.nextRefreshSeconds, 90)
  assert.equal(res.cards.length, 3)

  const [work, pool, explicit] = res.cards
  // Single-account card hashed with canonical brand ("anthropic" -> "claude") and raw email stripped.
  assert.equal(work.accountIdentityHash, expectedIdentityHash('claude', 'alice@example.com'))
  assert.equal('accountEmail' in work, false)
  // Matched provider id inherited while preserving active flag.
  assert.deepEqual(work.route, { active: true, providerId: 'local-gw' })

  // Pooled card is never hashed as a single account, and still receives matched providerId.
  assert.equal(pool.accountIdentityHash, undefined)
  assert.deepEqual(pool.route, { providerId: 'local-gw' })

  // Explicit route.providerId is never overwritten.
  assert.deepEqual(explicit.route, { providerId: 'custom-other', active: false })

  assert.ok(plugin.statuses.at(-1)?.includes('3 quota cards'))
  assert.ok(plugin.statuses.at(-1)?.includes('Local Gateway'))
})

test('custom-quota preserves explicit custom path, supports x-api-key auth, and respects opt-out toggles', async () => {
  const plugin = loadPlugin('custom-quota', {
    settings: {
      endpoint: 'https://quota.example.internal/api/v2/quotas?team=core',
      authMode: 'x-api-key',
      matchProvider: false,
      hashEmails: false,
    },
    secrets: { token: 'key-xyz-999' },
    providers: [
      {
        id: 'corp-gw',
        name: 'Corp Gateway',
        kind: 'custom',
        presetId: null,
        isLocal: false,
        endpoints: { chat: 'https://quota.example.internal/v1' },
        models: ['gpt-5'],
      },
    ],
    fetch: () => ({
      status: 200,
      body: {
        version: 1,
        cards: [
          {
            id: 'c1',
            title: 'Team Account',
            brand: 'codex',
            accountEmail: 'team@example.com',
            observedAt: 1_770_000_000_000,
            limits: [{ window: 'five_hour', label: '5-hour', usedPercent: 15, resetsAt: null }],
          },
        ],
      },
    }),
  })

  const res = await plugin.hook('quota.read', { reason: 'open', force: false, now: 1_770_000_000_000 })
  assert.equal(plugin.requests[0].url, 'https://quota.example.internal/api/v2/quotas?team=core')
  assert.equal(plugin.requests[0].headers['x-api-key'], 'key-xyz-999')
  assert.equal(plugin.requests[0].headers.authorization, undefined)
  assert.equal(res.cards[0].route, undefined)
  assert.equal(res.cards[0].accountIdentityHash, undefined)
  assert.equal(res.cards[0].accountEmail, 'team@example.com')
})

test('custom-quota rejects embedded credentials, invalid payloads, and redacts token on HTTP errors', async () => {
  const withCreds = loadPlugin('custom-quota', {
    settings: { endpoint: 'http://user:pass@127.0.0.1:8317/v1/kettu/quotas' },
  })
  await assert.rejects(() => withCreds.hook('quota.read', { reason: 'manual', force: true, now: 1 }), /valid http\(s\)/i)

  const badVersion = loadPlugin('custom-quota', {
    settings: { endpoint: 'http://127.0.0.1:8317/v1' },
    fetch: () => ({ status: 200, body: { version: 2, cards: [] } }),
  })
  await assert.rejects(() => badVersion.hook('quota.read', { reason: 'manual', force: true, now: 1 }), /Kettu v1/)

  const secretError = loadPlugin('custom-quota', {
    settings: { endpoint: 'http://127.0.0.1:8317', authMode: 'bearer' },
    secrets: { token: 'sk-super-secret-value' },
    fetch: () => ({ status: 401, body: 'rejected token sk-super-secret-value' }),
  })
  await assert.rejects(
    () => secretError.hook('quota.read', { reason: 'manual', force: true, now: 1 }),
    (err) => {
      assert.equal(typeof err?.message, 'string')
      assert.ok(!err.message.includes('sk-super-secret-value'))
      assert.ok(err.message.includes('[redacted]'))
      return true
    },
  )
})

test('custom-quota renders status view and handles test and throttled refresh actions', async () => {
  const plugin = loadPlugin('custom-quota', {
    locale: 'zh-CN',
    settings: { endpoint: 'http://127.0.0.1:8317/v1', authMode: 'none' },
    fetch: () => ({
      status: 200,
      body: {
        version: 1,
        cards: [
          {
            id: 'c1',
            title: 'Card 1',
            observedAt: 1_770_000_000_000,
            limits: [{ window: 'five_hour', label: '5-hour', usedPercent: 50, resetsAt: null }],
          },
        ],
      },
    }),
  })

  const initialView = await plugin.hook('view.data', { view: 'status' })
  assert.equal(initialView.title, '自定义额度源')
  assert.equal(initialView.fields[0].value, 'http://127.0.0.1:8317/v1/kettu/quotas')

  const testResult = await plugin.hook('action.run', { action: 'test' })
  assert.ok(testResult.notice.includes('1 张'))
  assert.equal(plugin.quotaInvalidations.length, 1)

  // Immediate refresh within 5s is throttled by host.
  const throttled = await plugin.hook('action.run', { action: 'refresh' })
  assert.ok(throttled.error.includes('5 秒'))
  assert.equal(plugin.quotaInvalidations.length, 1)

  // Advancing 5s allows the next refresh.
  await plugin.advance(5000)
  const accepted = await plugin.hook('action.run', { action: 'refresh' })
  assert.ok(accepted.notice.includes('刷新'))
  assert.equal(plugin.quotaInvalidations.length, 2)
})
