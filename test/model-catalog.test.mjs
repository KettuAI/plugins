import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 20, 12)

const model = (name, more = {}) => ({
  name,
  description: `${name} for tests`,
  modalities: { input: ['text'], output: ['text'] },
  limit: { context: 200_000, output: 64_000 },
  release_date: '2026-10-01',
  tool_call: true,
  ...more,
})
const MODELS = {
  'acme/bolt-2': model('Bolt 2', {
    reasoning: true,
    modalities: { input: ['text', 'image'], output: ['text'] },
    limit: { context: 1_048_576, output: 128_000 },
    release_date: '2026-12-01',
    benchmarks: [{ name: 'Some Bench', score: 61.5, metric: 'pass@1' }, { name: 'No score' }],
  }),
  'acme/bolt-1': model('Bolt 1', { release_date: '2025-12-01' }),
  'other/pebble': model('Pebble', { open_weights: true, release_date: '2026-11-01' }),
  'other/paint': model('Paint', { type: 'image' }),
}
const provider = (id, name, models) => ({ id, env: ['KEY'], npm: '', name, models })
const PROVIDERS = {
  router: provider('router', 'Router', {
    // Says itself which model it is, under an ID of its own.
    'acme/bolt-2.0': { ...model('Bolt 2'), canonical_model_id: 'acme/bolt-2', cost: { input: 1, output: 4 } },
    'other/pebble': { ...model('Pebble'), cost: { input: 0, output: 0 } },
  }),
  acme: provider('acme', 'Acme "Labs", Inc', {
    'bolt-2': { ...model('Bolt 2'), cost: { input: 2, output: 8, cache_read: 0.2, tiers: [{ tier: { type: 'context', size: 200_000 }, input: 4, output: 12 }] } },
    'bolt-1': { ...model('Bolt 1'), status: 'deprecated', cost: { input: 1, output: 3 } },
    // Not on the list of models, but its maker has it.
    'bolt-3': { ...model('Bolt 3', { release_date: '2026-12-19' }), canonical_model_id: 'acme/bolt-3' },
  }),
  shop: provider('shop', 'Shop', {
    'pebble-x': { ...model('Pebble'), canonical_model_id: 'other/pebble', cost: { input: 0.5, output: 1 } },
    unknown: { ...model('Unknown'), cost: { input: 1, output: 1 } },
  }),
}
/** Cuts a text into small pieces, so that everything is cut somewhere. */
const pieces = (value, size) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return Array.from({ length: Math.ceil(text.length / size) }, (_none, at) => text.slice(at * size, (at + 1) * size))
}

function catalog({ models = MODELS, providers = PROVIDERS, size = 37, ...options } = {}) {
  const asked = []
  const site = { status: 200, tag: '"one"', models, providers }
  const plugin = load('model-catalog', {
    now: NOW,
    fetch: ({ url, headers }) => {
      asked.push([url, headers?.['if-none-match'] ?? ''])
      if (site.status !== 200) return { status: site.status, body: '' }
      if (url.endsWith('/models.json')) return { status: 200, parts: pieces(site.models, 500) }
      if (headers?.['if-none-match'] === site.tag) return { status: 304, body: '' }
      return { status: 200, headers: { etag: site.tag }, parts: pieces(site.providers, size) }
    },
    ...options,
  })
  const call = async (tool, args = {}) => JSON.parse(JSON.stringify(await plugin.exports[tool](args, {})))
  return { plugin, asked, site, call }
}
const settle = async () => {
  for (let turn = 0; turn < 200; turn += 1) await new Promise(setImmediate)
}

test('takes the providers apart wherever the file is cut', async () => {
  for (const size of [1, 7, 37, 100_000]) {
    const { call } = catalog({ size })
    const { found, models } = await call('find_models')
    assert.equal(found, 4, `in pieces of ${size}`)
    assert.deepEqual(models.map(({ name }) => name), ['Bolt 3', 'Bolt 2', 'Pebble', 'Bolt 1'])
  }
})

test("shows the maker's price, and of others what is paid for before what is free", async () => {
  const { call } = catalog()
  const bolt = (await call('find_models', { query: 'bolt 2' })).models[0]
  assert.deepEqual(bolt.price, { input: 2, output: 8, cache_read: 0.2, above_tokens: 200_000, input_above: 4, output_above: 12 })
  assert.equal(bolt.price_at, 'acme')
  const pebble = (await call('find_models', { query: 'pebble' })).models[0]
  assert.deepEqual([pebble.price, pebble.price_at], [{ input: 0.5, output: 1 }, 'shop'])
  const old = (await call('find_models', { query: 'Bolt 1' })).models[0]
  assert.equal(old.deprecated, true)
})

test('finds by need, size, price, kind and provider', async () => {
  const { call } = catalog()
  const names = async (args) => (await call('find_models', args)).models.map(({ name }) => name)
  assert.deepEqual(await names({ needs: 'vision, thinking' }), ['Bolt 2'])
  assert.deepEqual(await names({ needs: 'open-weights' }), ['Pebble'])
  assert.deepEqual(await names({ min_context: 500_000 }), ['Bolt 2'])
  assert.deepEqual(await names({ max_input_price: 1 }), ['Pebble', 'Bolt 1'])
  assert.deepEqual(await names({ kind: 'image' }), ['Paint'])
  assert.deepEqual(await names({ sort: 'cheapest' }), ['Pebble', 'Bolt 2', 'Bolt 3', 'Bolt 1'])
  assert.deepEqual(await names({ query: 'nothing' }), [])
  const [there] = (await call('find_models', { provider: 'Router', query: 'bolt' })).models
  assert.deepEqual([there.model_id_there, there.price], ['acme/bolt-2.0', { input: 1, output: 4 }])
  await assert.rejects(call('find_models', { needs: 'telepathy' }), /"telepathy" is not known/)
  await assert.rejects(call('find_models', { provider: 'nobody' }), /no provider "nobody"/)
})

test('tells the ID of a model at each provider', async () => {
  const { call } = catalog()
  const bolt = await call('model_details', { model: 'Bolt 2' })
  assert.deepEqual(bolt.providers.map(({ provider: at, model_id: id }) => [at, id]), [['acme', 'bolt-2'], ['router', 'acme/bolt-2.0']])
  assert.deepEqual(bolt.benchmarks, [{ name: 'Some Bench', score: 61.5, metric: 'pass@1' }])
  // Also by the ID it has somewhere, and only for one provider.
  assert.equal((await call('model_details', { model: 'pebble-x' })).id, 'other/pebble')
  assert.deepEqual((await call('model_details', { model: 'acme/bolt-2', provider: 'shop' })).note, 'Shop does not have this model.')
  await assert.rejects(call('model_details', { model: 'bolt' }), /Several models match "bolt": acme\/bolt-3, acme\/bolt-2, acme\/bolt-1/)
  await assert.rejects(call('model_details', { model: 'gravel' }), /There is no model "gravel"/)
})

test('keeps the list for half a day, then asks whether it changed', async () => {
  const { plugin, asked, call } = catalog()
  await call('find_models')
  await call('find_models')
  assert.equal(asked.length, 2)
  await plugin.advance(13 * HOUR)
  await call('find_models')
  await settle()
  assert.deepEqual(asked.slice(2), [['https://models.dev/api.json', '"one"']])
  assert.equal(plugin.storage.get('state').at, NOW + 13 * HOUR)
  // What was kept is enough after a restart.
  const again = catalog({ storage: Object.fromEntries(plugin.storage), now: NOW + 14 * HOUR })
  assert.equal((await again.call('find_models', { query: 'bolt 2' })).models[0].price.input, 2)
  assert.equal(again.asked.length, 0)
})

test('keeps what it has when the list cannot be read, and says so when it has nothing', async () => {
  const { plugin, site, asked, call } = catalog()
  await call('find_models')
  await plugin.advance(13 * HOUR)
  site.providers = '{"something":"else"}'
  site.tag = '"two"'
  await call('find_models')
  await settle()
  assert.equal(asked.length, 4)
  assert.equal((await call('find_models')).found, 4)
  assert.equal(plugin.storage.get('state').at, NOW)
  const none = catalog()
  none.site.status = 503
  await assert.rejects(none.call('find_models'), /could not be read from models\.dev \(models\.dev answered 503/)
})

test('hands the page the list in parts, and what a provider asks when it is opened', async () => {
  const many = Object.fromEntries(Array.from({ length: 1200 }, (_none, at) => [`acme/m-${at}`, model(`M ${at}`)]))
  const { plugin, call } = catalog({ models: { ...MODELS, ...many }, size: 5000 })
  await call('find_models')
  await settle()
  plugin.posted.length = 0
  const say = (message) => plugin.emit('ui.message', { view: 'catalog', frame: 'f1', message })
  const posted = () => JSON.parse(JSON.stringify(plugin.posted)).map((one) => one.message ?? one)
  await say({ type: 'look', look: { sort: 'cheapest' } })
  await say({ type: 'open' })
  await settle()
  const [look, ...parts] = posted()
  assert.deepEqual(look, { type: 'look', look: { sort: 'cheapest' } })
  assert.deepEqual(parts.map(({ part, parts: all, models: some }) => [part, all, some.length]), [[0, 3, 500], [1, 3, 500], [2, 3, 205]])
  assert.equal(new Set(parts.map(({ round }) => round)).size, 1)
  assert.equal(parts[0].models[0].by, 'Acme "Labs", Inc')
  plugin.posted.length = 0
  await say({ type: 'offers', id: 'acme/bolt-2' })
  await settle()
  assert.deepEqual(posted()[0].offers.map(({ name, id }) => [name, id]), [['Router', 'acme/bolt-2.0'], ['Acme "Labs", Inc', 'bolt-2']])
})

test('has plain pages where its own is not shown', async () => {
  const { plugin, call } = catalog()
  await call('find_models')
  const view = async (name, params = {}, locale = 'en') => JSON.parse(JSON.stringify(await plugin.hook('view.data', { view: name, params, locale })))
  for (const locale of ['en', 'zh-CN']) {
    assert.match(JSON.stringify(await view('models', {}, locale)), /Bolt 2/)
    assert.match(JSON.stringify(await view('model', { id: 'acme/bolt-2' }, locale)), /acme\/bolt-2\.0/)
  }
  assert.match(JSON.stringify(await view('model', { id: 'gone/model' })), /no longer on the list/)
})
