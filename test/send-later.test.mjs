import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
// A Thursday, at 16:00 on this computer.
const NOW = new Date(2026, 11, 24, 16).getTime()
const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()

const shop = { id: 's1', title: 'Fix the cart', agent: 'claude-code', state: 'ready', projectKey: 'shop' }
const later = (options = {}) => {
  const sessions = options.sessions ?? [{ ...shop }]
  const sessionsSend = ({ id }) => {
    const session = sessions.find((one) => one.id === id)
    if (!session) throw new Error(`No session ${id}`)
    session.state = 'running'
    return { id, delivered: 'sent' }
  }
  return load('send-later', { now: NOW, sessionsSend, ...options, sessions })
}
/** Ends the turn of a session, as Kettu tells it. */
const ends = (plugin, session, change = {}) => {
  Object.assign(session, { state: 'ready', lastTurn: { outcome: 'end_turn', endedAt: NOW } }, change)
  return plugin.emit('session.turnEnded', { session: { ...session }, outcome: session.lastTurn.outcome, durationMs: 1 })
}
const context = { session: shop }
const waiting = (plugin) => plugin.storage.get('messages') ?? []
const sent = (plugin) => plugin.sessionActions.filter(({ call }) => call === 'sessions.send').map(({ options }) => [options.id, options.text])
const add = (plugin, values) => plugin.hook('view.action', { view: 'later', action: 'add', params: {}, values: { text: 'Go on', when: 'h1', own: '', ...values }, context, locale: 'en' })

test('reads a time as people write it', async () => {
  const cases = [
    ['90 min', NOW + 90 * MINUTE], ['in 2h', NOW + 2 * HOUR], ['1h 30m', NOW + 90 * MINUTE], ['1 小时 30 分钟后', NOW + 90 * MINUTE], ['2个小时后', NOW + 2 * HOUR],
    ['18:30', at(24, 18, 30)], ['9:00', at(25, 9)], ['9am', at(25, 9)], ['6:15 pm', at(24, 18, 15)], ['１８：３０', at(24, 18, 30)],
    ['tomorrow 9:00', at(25, 9)], ['tomorrow at 9am', at(25, 9)], ['tomorrow', at(25, 9)], ['tonight 8:00', at(24, 20)], ['tonight', at(24, 20)],
    ['明天 9 点', at(25, 9)], ['明早8点半', at(25, 8, 30)], ['今晚 8 点', at(24, 20)], ['后天下午3点', at(26, 15)], ['晚上 8:30', at(24, 20, 30)], ['明晚', at(25, 20)],
    ['fri 14:00', at(25, 14)], ['next monday 9:00', at(28, 9)], ['周一上午 10 点', at(28, 10)], ['thu 9:00', at(31, 9)], ['周四', at(31, 9)],
    ['noon', at(25, 12)], ['晚上 12 点', at(25, 0)], ['半小时后', NOW + 30 * MINUTE], ['half an hour', NOW + 30 * MINUTE], ['in an hour', NOW + HOUR], ['两小时后', NOW + 2 * HOUR], ['晚上十点二十分', at(24, 22, 20)], ['下周三 9:00', at(30, 9)], ['周日', at(27, 9)], ['周二十点', at(29, 10)],
    ['9am tomorrow', at(25, 9)], ['18:00 on monday', at(28, 18)], ['Dec 28 9:00', at(28, 9)], ['28 December, 2026 9:30', at(28, 9, 30)], ['march 3rd', new Date(2027, 2, 3, 9).getTime()],
    ['2026-12-28 9:00', at(28, 9)], ['2026-12-28', at(28, 9)], ['12-28 18:00', at(28, 18)], ['12月28日 晚上 7 点', at(28, 19)], ['2026年12月28日9点', at(28, 9)], ['12月28号', at(28, 9)], ['1/5 10:00', new Date(2027, 0, 5, 10).getTime()], ['2026-12-28t07:05', at(28, 7, 5)],
  ]
  const plugin = later()
  for (const [own, expected] of cases) {
    const { error } = await add(plugin, { own })
    const [message] = waiting(plugin)
    assert.equal(error, undefined, own)
    assert.equal(new Date(message.when.at).toString(), new Date(expected).toString(), own)
    await plugin.hook('view.action', { view: 'later', action: 'remove', row: message.id, params: {}, context, locale: 'en' })
  }
  for (const own of ['soon', '25:00', '9:75', '13pm', '2026-02-31 9:00', '5', 'tomorrow 9:00 or so', '-5 min', '24:30', 'monkey', 'mon 5', 'decaf 9:00']) assert.match((await add(plugin, { own })).error, /no time it can read/, own)
  assert.match((await add(plugin, { own: 'today 9:00' })).error, /has passed/)
  assert.match((await add(plugin, { own: '2026-12-01' })).error, /has passed/)
  assert.match((await add(plugin, { own: '400 days' })).error, /a year/)
  assert.deepEqual(waiting(plugin), [])
})

test('sends each message once, when it is due', async () => {
  const session = { ...shop }
  const plugin = later({ sessions: [session] })
  assert.match((await add(plugin, {})).notice, /^Goes out: Today 17:00$/)
  await add(plugin, { text: 'First', when: 'm30' })
  assert.deepEqual([plugin.items.get('next/s1').text, plugin.items.get('next/s1').value], ['Today 16:30', '2'])
  await plugin.advance(29 * MINUTE)
  assert.deepEqual(sent(plugin), [])
  await plugin.advance(2 * MINUTE)
  assert.deepEqual(sent(plugin), [['s1', 'First']])
  await ends(plugin, session)
  await plugin.advance(HOUR)
  assert.deepEqual(sent(plugin), [['s1', 'First'], ['s1', 'Go on']])
  await plugin.advance(48 * HOUR)
  assert.equal(sent(plugin).length, 2)
  assert.deepEqual([waiting(plugin), plugin.items.get('next/s1')], [[], undefined])
})

test('leaves a running turn alone and goes on after it', async () => {
  const session = { ...shop, state: 'awaiting_permission' }
  const plugin = later({ sessions: [session] })
  await add(plugin, { text: 'Due', when: 'm30' })
  await add(plugin, { text: 'By hand', when: 'none' })
  const { notice } = await plugin.hook('view.action', { view: 'later', action: 'now', row: waiting(plugin)[1].id, params: {}, context, locale: 'en' })
  assert.match(notice, /right after this turn/)
  await plugin.advance(40 * MINUTE)
  assert.deepEqual([sent(plugin), waiting(plugin).map(({ held }) => held), plugin.items.get('next/s1').text], [[], [true, true], 'After this turn'])
  await ends(plugin, session, { lastTurn: { outcome: 'cancelled', endedAt: NOW } })
  assert.deepEqual(sent(plugin), [['s1', 'Due']])
  await ends(plugin, session)
  assert.deepEqual(sent(plugin), [['s1', 'Due'], ['s1', 'By hand']])
  assert.deepEqual(waiting(plugin), [])
})

test('takes the draft along and never loses it', async () => {
  const plugin = later()
  const click = (more) => plugin.hook('slot.run', { slot: 'composer.action', id: 'later', locale: 'en', session: shop, ...more })
  const { replace, open } = await click({ text: 'Run the tests\nagain' })
  assert.equal(replace, '')
  assert.deepEqual(waiting(plugin).map(({ text, when }) => [text, when]), [['Run the tests\nagain', null]])
  const page = await plugin.hook('view.data', { view: open.view, params: open.params, context, locale: 'en' })
  assert.equal(page.blocks.find(({ type }) => type === 'form').fields[0].value, 'Run the tests\nagain')
  await plugin.hook('view.action', { view: 'message', action: 'save', params: open.params, values: { text: 'Run the tests again', when: 'evening', own: '' }, context, locale: 'en' })
  assert.deepEqual(waiting(plugin).map(({ text, when }) => [text, when.at]), [['Run the tests again', at(24, 20)]])
  // One too long for a field of a form goes along whole.
  const long = 'x'.repeat(3000)
  const second = await click({ text: long })
  await plugin.hook('view.action', { view: 'message', action: 'save', params: second.open.params, values: { when: 'h1', own: '' }, context, locale: 'en' })
  assert.equal(waiting(plugin)[1].text, long)
  assert.equal((await click({ text: 'x', session: undefined })).replace, undefined)
  assert.equal((await click({ text: 'x'.repeat(60_000) })).replace, undefined)
})

test('waits for a limit to reset, and on when another one is reached', async () => {
  const limit = (window, resetsAt, state) => ({ window, label: window, usedPercent: 100, remainingPercent: 0, resetsAt, updatedAt: NOW, state, extraUsage: false, models: null })
  let windows = [limit('five_hour', NOW + HOUR, 'reached'), limit('seven_day', NOW + 50 * HOUR, 'ok')]
  const session = { ...shop }
  const plugin = later({ sessions: [session], usageLimitsList: () => ({ hostId: 'h', accounts: [{ agentId: 'claude-code', windows }] }) })
  const page = await plugin.hook('view.data', { view: 'later', params: {}, context, locale: 'en' })
  const when = page.blocks.find(({ type }) => type === 'form').fields.find(({ key }) => key === 'when')
  assert.equal(when.value, 'limit:five_hour')
  assert.equal(when.options.find(({ value }) => value === when.value).label, 'When the 5-hour limit resets (Today 17:01)')
  await add(plugin, { when: when.value })
  windows = [limit('seven_day', NOW + 50 * HOUR, 'reached')]
  await plugin.advance(2 * HOUR)
  assert.deepEqual(sent(plugin), [])
  windows = []
  await plugin.advance(49 * HOUR)
  assert.deepEqual(sent(plugin), [['s1', 'Go on']])
})

test('waits for another session to finish, not only to stop', async () => {
  const build = { id: 's2', title: 'Build', agent: 'codex', state: 'running', projectKey: 'shop' }
  const sessions = [{ ...shop }, build]
  const plugin = later({ sessions })
  await add(plugin, { when: 'after:s2' })
  await ends(plugin, build, { lastTurn: { outcome: 'cancelled', endedAt: NOW + 1 } })
  await ends(plugin, build, { background: { reportsBack: true } })
  assert.deepEqual(sent(plugin), [])
  await ends(plugin, build, { background: null })
  assert.deepEqual(sent(plugin), [['s1', 'Go on']])
  assert.match((await add(plugin, { when: 'after:s2' })).error, /just finished/)
})

test('says what did not go out, and does not try twice', async () => {
  const message = (id, more) => ({ id, session: 's1', title: 'Fix the cart', text: id, when: { at: NOW + HOUR }, made: NOW - HOUR, ...more })
  const plugin = later({ storage: { messages: [message('cut', { sending: true }), message('lost', { session: 'gone', when: { at: NOW - HOUR } })] } })
  await plugin.advance(3 * HOUR)
  assert.deepEqual(waiting(plugin).map(({ id, sending, failed }) => [id, sending, failed === 'unsure' || /No session/.test(failed)]), [['cut', undefined, true], ['lost', undefined, true]])
  assert.equal(plugin.items.get('next/s1').tone, 'danger')
  const { blocks } = await plugin.hook('view.data', { view: 'later', params: {}, context, locale: 'en' })
  const [here, others] = blocks.filter(({ type }) => type === 'list')
  assert.match(here.rows[0].subtitle, /^Kettu closed while/)
  assert.match(others.rows[0].subtitle, /^The session is gone/)
  assert.equal(sent(plugin).filter(([, text]) => text === 'cut').length, 0)
  await plugin.hook('view.action', { view: 'later', action: 'now', row: 'cut', params: {}, context, locale: 'en' })
  assert.deepEqual(sent(plugin).at(-1), ['s1', 'cut'])
})

test('lets an agent write to its own session, a few times', async () => {
  const plugin = later()
  assert.match(await plugin.tool('send_later', { message: 'Look at the build', at: '20 min' }, { session: 's1' }), /Today 16:20/)
  await plugin.advance(21 * MINUTE)
  assert.match(sent(plugin)[0][1], /^\(You set this message for yourself at 16:00\.\)\n\nLook at the build$/)
  for (const n of [1, 2, 3]) await plugin.tool('send_later', { message: `${n}`, at: '1 h' }, { session: 's1' })
  await assert.rejects(plugin.tool('send_later', { message: '4', at: '1 h' }, { session: 's1' }), /wait in this session already/)
})
