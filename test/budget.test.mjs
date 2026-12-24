import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const HOUR = 3_600_000
const at = (month, day, hour = 12) => new Date(2026, month - 1, day, hour).getTime()
const used = (quarterMs, estUsd, more = {}) => ({
  quarterMs, estUsd, model: 'big-model', agentId: 'codex', inputTokens: 1000, outputTokens: 500, counted: true, ...more,
})

const budget = (options = {}) => load('budget', { now: at(12, 10, 18), ...options })

test('counts by the days of this computer, each request once', async () => {
  const plugin = budget({
    settings: { daily: 10, monthly: 100 },
    usageBuckets: [
      used(at(12, 10, 0), 2),
      used(at(12, 10, 17), 3),
      used(at(12, 10, 17), 3, { counted: false }),
      used(at(12, 9, 23), 40),
      used(at(11, 30, 23), 500),
    ],
  })
  const { blocks } = await plugin.hook('view.data', { view: 'budget', params: {}, locale: 'en' })
  const [today, month, forecast] = blocks.find((block) => block.type === 'stats').items
  assert.equal(today.value, '$5.00')
  assert.equal(today.note, 'of $10.00 · $5.00 left')
  assert.equal(month.value, '$45.00')
  assert.equal(forecast.value, '$143.08')
  assert.equal(forecast.change.text, '$43.08 over')
  const chart = blocks.find((block) => block.type === 'chart')
  assert.equal(chart.labels.length, 30)
  assert.deepEqual([chart.labels.at(-1), chart.series[0].values.at(-1), chart.series[0].values.at(-2)], ['12/10', 5, 40])
  assert.equal(chart.series[0].values[chart.labels.indexOf('11/30')], 500)
})

test('tells of each level once, and again the next day', async () => {
  const usageBuckets = [used(at(12, 10, 9), 7)]
  const plugin = budget({ settings: { daily: 10 }, usageBuckets })
  const wake = () => plugin.emit('background.wake', { name: 'default', due: 0, missed: 0 })
  await wake()
  assert.equal(plugin.notices.length, 0)
  const { text, value, detail } = plugin.items.get('status')
  assert.deepEqual([text, value], ['Today', '$7 / $10'])
  assert.match(detail, /^\$7\.00 of \$10\.00 today/)

  usageBuckets.push(used(at(12, 10, 10), 1.5))
  await wake()
  await wake()
  assert.deepEqual(plugin.notices.map(({ kind, title }) => [kind, title]), [['near', '85% of today’s budget is spent']])
  assert.equal(plugin.items.get('status').tone, 'warning')

  usageBuckets.push(used(at(12, 10, 11), 4))
  await wake()
  await wake()
  assert.deepEqual(plugin.notices.at(-1).title, 'Today’s budget is spent')
  assert.match(plugin.notices.at(-1).body, /\$12\.50 of \$10\.00/)
  const told = plugin.storage.get('told')

  await plugin.advance(24 * HOUR)
  assert.equal(plugin.items.get('status').value, '$0 / $10')
  assert.notDeepEqual(plugin.storage.get('told'), told)
})

test('leaves subscription accounts out when only paid use counts', async () => {
  const plugin = budget({
    settings: { monthly: 50, counts: 'metered' },
    usageLimits: [
      { agentId: 'claude-code', accountKind: 'account' },
      { agentId: 'codex', accountKind: 'api_key' },
    ],
    usageBuckets: [used(at(12, 3), 30, { agentId: 'claude-code' }), used(at(12, 3), 4)],
  })
  const { blocks } = await plugin.hook('view.data', { view: 'card', params: {}, locale: 'en' })
  assert.equal(blocks[0].items[1].value, '$4.00')
})

test('says when use has no price, and shows nothing in the bar without a budget', async () => {
  const plugin = budget({
    locale: 'zh-CN',
    usageBuckets: [used(at(12, 10, 9), null, { model: 'own-model', inputTokens: 2_000_000 })],
  })
  const { blocks } = await plugin.hook('view.data', { view: 'budget', params: {}, locale: 'zh-CN' })
  assert.equal(blocks[0].title, '还没有设置预算')
  assert.match(blocks.at(-1).text, /估算。本月有 200\.1 万个 Token 来自没有价格的模型/)
  assert.equal(blocks.find((block) => block.type === 'table').rows[0].cells.cost, '没有价格')
  assert.equal(await plugin.hook('slot.item', { slot: 'statusbar.item', id: 'status', locale: 'zh-CN' }) ?? null, null)
  await plugin.emit('background.wake', { name: 'default', due: 0, missed: 0 })
  assert.equal(plugin.notices.length, 0)
})

test('keeps finished days, and reads the last three again', async () => {
  const usageBuckets = [used(at(12, 2), 5), used(at(12, 9), 1)]
  const plugin = budget({ settings: { monthly: 100 }, usageBuckets })
  const month = async () =>
    (await plugin.hook('view.data', { view: 'card', params: {}, locale: 'en' })).blocks[0].items[1].value
  assert.equal(await month(), '$6.00')
  // What an agent's log adds late to yesterday counts; the day that was kept is not read again.
  usageBuckets.push(used(at(12, 9), 2), used(at(12, 2), 100))
  assert.equal(await month(), '$8.00')
  plugin.setSetting('counts', 'metered')
  assert.equal(await month(), '$108.00')
  // Kettu may still be reading old logs, so the days that were kept are read again after a while.
  usageBuckets.push(used(at(12, 3), 10))
  assert.equal(await month(), '$108.00')
  await plugin.advance(16 * 60_000)
  assert.equal(await month(), '$118.00')
})
