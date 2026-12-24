import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const PROJECT = { projectKey: 'app', projectName: 'App', projectPath: '/code/app', missing: false, pinned: false, archived: false, lastActivityAt: 0 }
const AGENT = { id: 'codex', name: 'Codex', harness: 'codex', state: 'ready', version: '1', default: true }

const board = (options = {}) =>
  load('todo-board', { workspace: { projects: [PROJECT], agents: [AGENT] }, sessions: [{ id: 's1', projectKey: 'app', projectName: 'App', title: 'Chat' }], ...options })
const say = (plugin, message) => plugin.emit('ui.message', { view: 'board', frame: 'f1', params: {}, locale: 'en', message })
const cards = (plugin) => plugin.storage.get('order').map((id) => plugin.storage.get(`card:${id}`))
const titles = (plugin, column) => cards(plugin).filter((card) => card.column === column).map(({ title }) => title)
const add = (plugin, title, column = 'todo', more = {}) => say(plugin, { type: 'add', fields: { title, column, ...more } })

test('keeps cards in the order the user drags them to', async () => {
  const plugin = board()
  for (const title of ['a', 'b', 'c']) await add(plugin, title)
  const [a, b, c] = cards(plugin)
  await say(plugin, { type: 'move', id: c.id, column: 'todo', before: a.id })
  assert.deepEqual(titles(plugin, 'todo'), ['c', 'a', 'b'])
  await say(plugin, { type: 'move', id: a.id, column: 'doing', before: null })
  await say(plugin, { type: 'move', id: b.id, column: 'doing', before: a.id })
  assert.deepEqual([titles(plugin, 'todo'), titles(plugin, 'doing')], [['c'], ['b', 'a']])
  const shown = plugin.posted.at(-1).message
  assert.deepEqual(shown.cards.map(({ title }) => title), ['c', 'b', 'a'])

  const again = board({ storage: Object.fromEntries(plugin.storage) })
  await say(again, { type: 'open' })
  assert.deepEqual(again.posted.at(-1).message.cards.map(({ title }) => title), ['c', 'b', 'a'])
})

test('shows an excerpt, and the whole text when a card is opened', async () => {
  const plugin = board()
  await add(plugin, 'Long', 'todo', { body: 'x'.repeat(5000), project: 'app', labels: 'ui, ui，bug' })
  const [shown] = plugin.posted.at(-1).message.cards
  assert.deepEqual([shown.excerpt.length, shown.body, shown.projectName, shown.labels], [160, undefined, 'App', ['ui', 'bug']])
  await say(plugin, { type: 'read', id: shown.id })
  assert.equal(plugin.posted.at(-1).message.card.body.length, 5000)
  assert.equal(plugin.posted.at(-1).frame, 'f1')
})

test('takes nothing from the page that is not a card’s', async () => {
  const plugin = board()
  await add(plugin, 'a', 'nowhere', { priority: 'huge', project: 'elsewhere', session: 's1' })
  const [card] = cards(plugin)
  assert.deepEqual([card.column, card.priority, card.project, card.session], ['todo', 'none', null, null])
  await add(plugin, '   ')
  assert.deepEqual(plugin.posted.at(-2).message, { type: 'error', text: 'A card needs a title' })
  await say(plugin, { type: 'move', id: card.id, column: 'nowhere' })
  await say(plugin, 'text')
  assert.deepEqual(titles(plugin, 'todo'), ['a'])
})

test('hands a card to an agent and follows its session', async () => {
  const plugin = board({
    sessionsStart: ({ agent, title }) => ({ id: 's9', agent: agent ?? 'codex', title, projectKey: 'app', projectName: 'App', state: 'running' }),
  })
  await say(plugin, { type: 'add', start: true, fields: { title: 'Fix it', body: 'See the log', column: 'todo', project: 'app', agent: 'codex' } })
  const [started] = plugin.sessionActions
  assert.deepEqual(started.options, { prompt: 'Fix it\n\nSee the log', title: 'Fix it', project: '/code/app', agent: 'codex' })
  assert.deepEqual(titles(plugin, 'doing'), ['Fix it'])

  const session = { id: 's9', title: 'Fix it', projectKey: 'app', agent: 'codex' }
  await plugin.emit('session.turnEnded', { session, outcome: 'cancelled', durationMs: 1 })
  assert.deepEqual(titles(plugin, 'doing'), ['Fix it'])
  await plugin.emit('session.turnEnded', { session, outcome: 'end_turn', durationMs: 1 })
  assert.deepEqual(titles(plugin, 'review'), ['Fix it'])
  assert.equal(plugin.badges.get('board'), 1)
})

test('does not start a second agent on a card, nor move cards when the user would rather not', async () => {
  const sessions = [{ id: 's9', agent: 'codex', state: 'running', projectKey: 'app' }]
  const plugin = board({ settings: { follow: false }, sessions, sessionsStart: () => sessions[0] })
  await add(plugin, 'a')
  const [{ id }] = cards(plugin)
  await say(plugin, { type: 'change', id, fields: {}, start: true })
  assert.deepEqual(titles(plugin, 'todo'), ['a'])
  await say(plugin, { type: 'change', id, fields: {}, start: true })
  assert.equal(plugin.sessionActions.length, 1)
  assert.match(plugin.posted.at(-2).message.text, /works on this card already/)
})

test('makes cards from a selection and from a session', async () => {
  const plugin = board()
  const session = { id: 's1', title: 'Chat', agent: 'codex', projectKey: 'app', projectName: 'App', state: 'ready', attention: 'none', pullRequests: [] }
  const run = (more) => plugin.hook('slot.run', { slot: 'message.action', id: 'clip', locale: 'zh-CN', session, ...more })
  assert.deepEqual(await run({ text: '## 修复登录\n先看日志' }), { notice: '已加入待办看板' })
  assert.deepEqual([cards(plugin)[0].title, cards(plugin)[0].body, cards(plugin)[0].project], ['修复登录', '## 修复登录\n先看日志', 'app'])
  assert.deepEqual(await run({ id: 'menu', in: 'session' }), { notice: '会话已加入待办看板' })
  assert.deepEqual([cards(plugin)[1].title, cards(plugin)[1].column, cards(plugin)[1].session], ['Chat', 'review', 's1'])
  assert.deepEqual(await run({ id: 'menu', in: 'session' }), { notice: '这个会话已经在看板上了' })
  assert.match((await run({ text: '  ' })).error, /需要一个标题/)
  await run({ text: '```js\n- See `total` in [orders.js](api/orders.js) **now**\n```' })
  assert.equal(cards(plugin).at(-1).title, 'See total in orders.js now')
})

test('gives agents the cards of their project', async () => {
  const plugin = board()
  const here = { session: 's1' }
  const added = await plugin.tool('add_card', { title: 'Later', body: 'Why', labels: 'debt', priority: 'low' }, here)
  const id = /card (\w+)/.exec(added)[1]
  await add(plugin, 'Other')
  assert.equal(await plugin.tool('list_cards', {}, here), `${id} [todo] Later; priority low; labels debt; project App\n  Why`)
  assert.equal((await plugin.tool('list_cards', { all_projects: true }, here)).split('\n').length, 3)
  assert.match(await plugin.tool('update_card', { id, column: 'review', priority: 'none' }, here), /\[review\] Later; labels debt/)
  assert.equal(await plugin.tool('list_cards', { column: 'done' }, here), 'There are no such cards on the board.')
  await assert.rejects(plugin.tool('update_card', { id: 'none' }, here), /no such card/)
})

test('works as a list where the page cannot be shown', async () => {
  const plugin = board()
  const act = (action, more) => plugin.hook('view.action', { view: 'cards', params: {}, locale: 'en', action, ...more })
  await act('add', { values: { title: 'a', column: 'backlog' } })
  const { blocks } = await plugin.hook('view.data', { view: 'cards', params: {}, locale: 'en' })
  const [row] = blocks[1].rows
  assert.deepEqual([row.group, row.actions.map(({ id }) => id)], ['backlog', ['to-todo', 'start', 'remove']])
  await act('to-todo', { row: row.id })
  assert.deepEqual(titles(plugin, 'todo'), ['a'])
  await act('remove', { row: row.id })
  assert.deepEqual([cards(plugin), plugin.storage.has(`card:${row.id}`)], [[], false])
})

test('starts nothing for a card whose project is gone', async () => {
  const plugin = board()
  await add(plugin, 'Fix it', 'todo', { project: 'app' })
  const again = board({ storage: Object.fromEntries(plugin.storage), workspace: { projects: [], agents: [AGENT] } })
  const [{ id }] = cards(plugin)
  const run = (locale) => again.hook('view.action', { view: 'cards', params: {}, action: 'start', row: id, locale })
  assert.match((await run('en')).error, /no longer in Kettu/)
  assert.match((await run('zh-CN')).error, /已不在 Kettu 里/)
  assert.deepEqual([again.sessionActions.length, cards(again)[0].column], [0, 'todo'])
})

test('shows on a card that its session failed', async () => {
  const lastTurn = { outcome: 'failed', endedAt: 1, durationMs: 1, changedFiles: 0 }
  const sessions = [{ id: 's9', agent: 'codex', state: 'ready', projectKey: 'app', lastTurn }]
  const plugin = board({ sessions, sessionsStart: () => sessions[0] })
  await add(plugin, 'a')
  const [{ id }] = cards(plugin)
  await say(plugin, { type: 'change', id, fields: {}, start: true })
  assert.equal(plugin.posted.at(-1).message.sessions.s9.state, 'failed')
})
