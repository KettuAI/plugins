import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const drawing = (...elements) => JSON.stringify({ type: 'excalidraw', version: 2, elements, appState: {}, files: {} })
const box = (id) => ({ id, type: 'rectangle', x: 0, y: 0 })
const PATH = 'docs/flow.excalidraw'
const context = { project: { projectKey: 'app', projectName: 'App' } }
const place = { project: 'app', path: PATH }
const PART = 262_144
const params = place

function open(text, more = {}) {
  const plugin = load('excalidraw', { files: { projects: { app: { [PATH]: text } } } })
  const say = async (message, frame = 'one') => {
    const before = plugin.posted.length
    await plugin.emit('ui.message', { view: 'editor', frame, params, locale: 'en', message, context, ...more })
    return plugin.posted.slice(before)
  }
  let id = 0
  const send = async (type, content, rest = {}, frame = 'one') => {
    id += 1
    const parts = Math.max(1, Math.ceil(content.length / PART))
    let last = []
    for (let part = 0; part < parts; part += 1) last = await say({ type, id, part, parts, text: content.slice(part * PART, (part + 1) * PART), ...rest }, frame)
    return last.map(({ message, frame: to }) => ({ to, ...message, id: message.id === id ? 'this' : message.id }))
  }
  return { plugin, say, send }
}
const joined = (posted) => posted.map(({ message }) => message.text).join('')

test('reads a drawing and saves what was drawn', async () => {
  const { plugin, say, send } = open(drawing(box('a')))
  const got = await say({ type: 'open' })
  assert.equal(joined(got), drawing(box('a')))
  assert.equal(got[0].message.readOnly, false)
  for (const next of [drawing(box('a'), box('b')), drawing()]) {
    assert.deepEqual(await send('save', next, { force: false }), [{ to: 'one', type: 'saved', id: 'this' }])
    assert.equal(plugin.files.text(place), next)
  }
})

test('never writes over what somebody else wrote, unless told to', async () => {
  const { plugin, say, send } = open(drawing(box('a')))
  await say({ type: 'open' })
  const theirs = drawing(box('theirs'))
  const before = plugin.posted.length
  await plugin.files.change(place, theirs)
  assert.deepEqual(plugin.posted.slice(before), [{ frame: 'one', message: { type: 'changed', id: null } }], 'the page hears of it')
  assert.deepEqual(await send('save', drawing(box('mine')), { force: false }), [{ to: 'one', type: 'changed', id: 'this' }])
  assert.equal(plugin.files.text(place), theirs)
  assert.equal(joined(await say({ type: 'open' })), theirs)
  await plugin.files.change(place, drawing(box('again')))
  assert.equal((await send('save', drawing(box('mine')), { force: true }))[0].type, 'saved')
  assert.equal(plugin.files.text(place), drawing(box('mine')))
})

test('two pages with the same drawing hear of each other, and its own saving is no change', async () => {
  const { plugin, say, send } = open(drawing(box('a')))
  await say({ type: 'open' }, 'one')
  await say({ type: 'open' }, 'two')
  assert.deepEqual(await send('save', drawing(box('b')), {}, 'two'), [
    { to: 'two', type: 'saved', id: 'this' },
    { to: 'one', type: 'changed', id: null },
  ])
  await say({ type: 'open' }, 'one')
  const before = plugin.posted.length
  await plugin.advance(5000)
  assert.equal(plugin.posted.length, before)
})

test('a large drawing goes in parts, and is written beside the file before it takes its place', async () => {
  const large = (id) => drawing({ ...box(id), text: '画 "🎉" \n'.repeat(180_000) })
  const { plugin, say, send } = open(large('a'))
  const got = await say({ type: 'open' })
  assert.ok(got.length > 3)
  for (const { message } of got) assert.ok(Buffer.byteLength(JSON.stringify(message)) < 1024 * 1024)
  assert.deepEqual(got.map(({ message }) => message.last), got.map((_part, at) => at === got.length - 1))
  assert.equal(joined(got), large('a'))
  assert.equal((await send('save', large('b'), { force: false }))[0].type, 'saved')
  assert.equal(plugin.files.text(place), large('b'))
  await plugin.files.change(place, drawing())
  assert.equal((await send('save', large('c'), { force: false }))[0].type, 'changed')
  assert.equal(plugin.files.text(place), drawing())
  assert.equal(plugin.files.text({ project: 'app', path: `${PATH}.saving` }), null)
})

test('nothing that is not a drawing is ever saved', async () => {
  const { plugin, say, send } = open(drawing(box('a')))
  await say({ type: 'open' })
  for (const text of ['', '{"elements"', '{}']) assert.equal((await send('save', text, { force: true }))[0].type, 'problem')
  assert.equal(plugin.files.text(place), drawing(box('a')))
})

test('a page whose script started anew asks before it saves over the file', async () => {
  const { plugin, send } = open(drawing(box('a')))
  assert.equal((await send('save', drawing(box('b')), { force: false }))[0].type, 'changed')
  assert.equal(plugin.files.text(place), drawing(box('a')))
  assert.equal((await send('save', drawing(box('b')), { force: true }))[0].type, 'saved')
  assert.equal(plugin.files.text(place), drawing(box('b')))
})

const subjectOf = (text, more = {}) => ({ slot: 'file.preview', id: 'drawing', file: { name: 'flow.excalidraw', path: PATH, size: text.length, text, ...more } })

test('the Files panel only shows a drawing, and opens the editor from a click', async () => {
  const text = drawing(box('a'))
  const { plugin, say, send } = open(text, { view: 'picture', params: {}, subject: subjectOf(text) })
  const [{ message }] = await say({ type: 'open' })
  assert.deepEqual([message.text, message.readOnly, message.edit, message.note], [text, true, true, null])
  await say({ type: 'edit' })
  assert.deepEqual(plugin.opened.at(-1), { kind: 'view', view: 'editor', params: place, clicked: true })
  assert.deepEqual(await send('save', drawing(), { force: true }), [])
  assert.equal(plugin.files.text(place), text)
})

test('a drawing too large to be handed over is read from the project', async () => {
  const text = drawing({ ...box('a'), text: 'x'.repeat(1_200_000) })
  const { say } = open(text, { view: 'picture', params: {}, subject: subjectOf(text, { text: undefined }) })
  assert.equal(joined(await say({ type: 'open' })), text)
})

test('a file no place is named for is shown, with the way to edit it', async () => {
  const text = drawing(box('a'))
  const { plugin, say } = open(text, { view: 'picture', params: {}, subject: subjectOf(text), context: undefined })
  const [{ message }] = await say({ type: 'open' })
  assert.deepEqual([message.text, message.edit], [text, false])
  assert.match(message.note, /side panel/)
  await say({ type: 'edit' })
  assert.deepEqual(plugin.opened, [])
})

test('lists the drawings beside a session and makes new ones, in its own folder', async () => {
  const files = { 'docs/flow.excalidraw': drawing(), 'notes.md': 'excalidraw', 'docs/flow.excalidraw.png': 'x' }
  const plugin = load('excalidraw', { files: { projects: { app: { 'main.excalidraw': drawing() } }, sessions: { s1: files } } })
  const beside = { ...context, session: { id: 's1' } }
  const list = async (at) => (await plugin.hook('view.data', { view: 'drawings', params: {}, locale: 'en', context: at })).blocks[0]
  assert.deepEqual((await list(beside)).rows.map(({ title, subtitle, actions }) => [title, subtitle, actions[0].open.params]), [['flow', 'docs', { session: 's1', path: PATH }]])
  assert.deepEqual((await list(context)).rows.map(({ title }) => title), ['main'])
  assert.equal((await list(undefined)).type, 'empty')
  const create = (name) => plugin.hook('view.action', { view: 'drawings', action: 'create', params: {}, values: { name }, context: beside, locale: 'en' })
  const made = { session: 's1', path: 'plans/new one.excalidraw' }
  assert.deepEqual(await create('plans/new one'), { open: { view: 'editor', params: made } })
  assert.deepEqual(JSON.parse(plugin.files.text(made)).elements, [])
  for (const name of ['', '../out', 'docs/flow.excalidraw']) assert.ok((await create(name)).error, name)
  assert.equal(plugin.files.text({ session: 's1', path: PATH }), drawing())
})

test('saves pictures beside the drawing', async () => {
  const { plugin, say, send } = open(drawing(box('a')))
  await say({ type: 'open' })
  const png = Buffer.alloc(1_200_000, 'png!')
  assert.match((await send('export', png.toString('base64'), { kind: 'png' }))[0].text, /flow\.excalidraw\.png/)
  assert.ok(plugin.files.bytes({ project: 'app', path: `${PATH}.png` }).equals(png))
  await send('export', '<svg/>', { kind: 'svg' })
  assert.equal(plugin.files.text({ project: 'app', path: `${PATH}.svg` }), '<svg/>')
  assert.deepEqual(await send('export', 'x', { kind: '../../x' }), [])
})

test('says what a drawing holds where no page can be drawn', async () => {
  const text = drawing(box('a'), { type: 'text', text: 'second', x: 0, y: 100 }, { type: 'text', text: 'first\nline', x: 0, y: 0 }, { type: 'image', isDeleted: true })
  const { plugin } = open(text)
  const ask = (more) => plugin.hook('view.data', { view: 'words', params: {}, locale: 'en', subject: subjectOf(text, more), context })
  const page = await ask({})
  assert.deepEqual(await plugin.hook('view.data', { view: 'words', params, locale: 'en', context }), page)
  assert.deepEqual(page.blocks[0].items.map(({ value }) => value), [3, 0])
  assert.deepEqual(page.blocks[1].rows.map(({ title }) => title), ['first line', 'second'])
  assert.equal((await ask({ text: '' })).blocks[0].type, 'empty')
  await assert.rejects(ask({ text: 'x' }), /not a drawing/)
})
