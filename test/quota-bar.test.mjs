import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 10, 4)
const limit = (window, label, used, more = {}) => ({
  window, label, usedPercent: used, remainingPercent: used === null ? null : 100 - used,
  resetsAt: NOW + 2 * HOUR + 14 * 60_000, updatedAt: NOW, state: 'ok', extraUsage: false, models: null, ...more,
})
const account = (agentId, windows, more = {}) => ({
  accountKey: `acct_${agentId}`, hostId: 'h', agentId, harnessId: agentId, agentName: agentId, planLabel: 'Pro',
  planTier: null, accountKind: 'account', status: 'ok', windows, updatedAt: NOW, ...more,
})
const TWO = account('codex', [limit('seven_day', 'Weekly', 16, { resetsAt: NOW + 76 * HOUR }), limit('five_hour', '5-hour', 38)])

const bar = (options = {}) =>
  load('quota-bar', { now: NOW, usageLimits: [TWO], sessions: [{ id: 's1', agent: 'codex' }], ...options })
const session = (plugin, more = {}, locale = 'en') =>
  plugin.hook('slot.item', { slot: 'statusbar.item', id: 'session', locale, session: { id: 's1', agent: 'codex', model: null, ...more } })

test('shows both limits of the session’s agent, the short one first', async () => {
  const plugin = bar()
  const item = await session(plugin)
  assert.deepEqual([item.text, item.value], ['Limits used', '5h 38% · 7d 16%'])
  assert.equal(item.detail, 'codex: 5h resets in 2h 14m · 7d resets in 3d 4h')
  assert.equal(item.tone, undefined)
  const chinese = await session(plugin, {}, 'zh-CN')
  assert.deepEqual([chinese.text, chinese.value], ['额度已用', '5h 38% · 7d 16%'])
  assert.equal((await session(plugin, { agent: 'other' })) ?? null, null)
})

test('keeps to the limit the user chose, even when the other is tighter', async () => {
  const plugin = bar({ settings: { windows: 'long' } })
  assert.equal((await session(plugin)).value, '7d 16%')
  plugin.setSetting('windows', 'tightest')
  plugin.setSetting('show', 'left')
  plugin.setSetting('reset', true)
  const item = await session(plugin)
  assert.deepEqual([item.text, item.value], ['↻ 2h14m', '5h 62%'])
  plugin.setSetting('windows', 'both')
  assert.equal((await session(plugin)).text, '↻ 2h14m / 3d4h')
  plugin.setSetting('reset', false)
  assert.equal((await session(plugin)).text, 'Limits left')
})

test('says that a limit has reset instead of showing an old figure', async () => {
  const plugin = bar({
    usageLimits: [account('codex', [limit('five_hour', '5-hour', 100, { resetsAt: NOW - HOUR }), limit('seven_day', 'Weekly', 99.6)])],
  })
  const item = await session(plugin)
  assert.equal(item.value, '5h reset · 7d 99%')
  assert.equal(item.tone, 'warning')
})

test('takes the limits of the models the session uses', async () => {
  const gemini = { models: ['Gemini 4 Neon', 'Gemini 4 Carbon'] }
  const claude = { models: ['Claude Opus 5'] }
  const plugin = bar({
    usageLimits: [
      account('antigravity', [
        limit('five_hour_gemini', '5-hour · Gemini', 10, gemini),
        limit('seven_day_gemini', 'Weekly · Gemini', 20, gemini),
        limit('seven_day_claude', 'Weekly · Claude', 100, claude),
      ]),
    ],
  })
  assert.equal((await session(plugin, { agent: 'antigravity', model: 'gemini-4-neon' })).value, '5h 10% · 7d 20%')
  const other = await session(plugin, { agent: 'antigravity', model: 'claude-sonnet-5' })
  assert.deepEqual([other.value, other.tone], ['7d 100%', 'danger'])
  const { blocks } = await plugin.hook('view.data', { view: 'limits', params: {}, locale: 'en' })
  assert.deepEqual(blocks[1].rows.map((row) => row.title), ['5h · Gemini', '7d · Gemini', '7d · Claude'])
})

test('shows the tightest account in the menu bar', async () => {
  const plugin = bar({ usageLimits: [TWO, account('claude-code', [limit('five_hour', '5-hour', 91)]), account('own', [])] })
  const item = await plugin.hook('slot.item', { slot: 'tray.widget', id: 'tray', locale: 'en' })
  assert.deepEqual([item.text, item.value], ['claude-code', '5h 91% used'])
  assert.equal(item.tone, 'warning')
})

test('explains an empty page', async () => {
  const { blocks } = await bar({ usageLimits: [] }).hook('view.data', { view: 'limits', params: {}, locale: 'zh-CN' })
  assert.equal(blocks[0].title, '没有可显示的额度')
})
