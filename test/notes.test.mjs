import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'
import { markdown, tick } from '../notes/sh.kettu/ui/markdown.js'

const project = (key) => ({ projectKey: key, projectName: key.toUpperCase(), projectPath: `/code/${key}`, missing: false, pinned: false, archived: false, lastActivityAt: 0 })
const notes = (options = {}) =>
  load('notes', { workspace: { projects: [project('app'), project('web')] }, sessions: [{ id: 's1', projectKey: 'app', projectName: 'APP', title: 'Chat' }], ...options })
const HERE = { session: 's1' }
const say = async (plugin, message, frame = 'f1') => {
  const from = plugin.posted.length
  await plugin.emit('ui.message', { view: 'notes', frame, params: {}, locale: 'en', message })
  return plugin.posted.slice(from).filter((one) => one.frame === frame).map(({ message: answer }) => answer)
}
const add = async (plugin, text, place) => (await say(plugin, { type: 'add', key: 'k', text, project: place }))[0].id
const list = (plugin) => plugin.storage.get('notes')
const text = (plugin, id) => plugin.storage.get(`note:${id}`)

test('keeps a note with what its text says about it', async () => {
  const plugin = notes()
  const id = await add(plugin, '# Plan for **1.0**\n\nSee [the list](https://x.y).\n- [ ] one\n- [x] two\n```\n- [ ] no task\n```', 'app')
  const [note] = list(plugin)
  assert.deepEqual([note.title, note.excerpt, note.tasks, note.project, note.projectName], ['Plan for 1.0', 'See the list. · one · two · no task', [1, 2], 'app', 'APP'])
  assert.deepEqual(await say(plugin, { type: 'read', id }), [{ type: 'note', id, rev: 1, text: text(plugin, id) }])

  const again = notes({ storage: Object.fromEntries(plugin.storage) })
  assert.equal((await say(again, { type: 'open' }))[0].notes[0].title, 'Plan for 1.0')
})

test('never writes over a change the page has not seen', async () => {
  const plugin = notes()
  const id = await add(plugin, 'a')
  assert.deepEqual(await say(plugin, { type: 'save', id, text: 'b', rev: 1 }), [{ type: 'saved', id, rev: 2 }])
  assert.deepEqual(await say(plugin, { type: 'save', id, text: 'late', rev: 1 }, 'f2'), [{ type: 'changed', id, rev: 2, text: 'b' }])
  assert.equal(text(plugin, id), 'b')
  // Two at once: one after another, and the second is told.
  const both = await Promise.all([say(plugin, { type: 'save', id, text: 'c', rev: 2 }, 'f1'), say(plugin, { type: 'save', id, text: 'd', rev: 2 }, 'f2')])
  assert.deepEqual([both[0][0].type, both[1].at(-1).type, text(plugin, id)], ['saved', 'changed', 'c'])
})

test('brings a deleted note back', async () => {
  const plugin = notes()
  const id = await add(plugin, 'Keep me', 'web')
  await say(plugin, { type: 'set', id, pinned: true })
  assert.deepEqual(await say(plugin, { type: 'remove', id }), [{ type: 'removed', id, title: 'Keep me' }])
  assert.deepEqual([list(plugin), text(plugin, id)], [[], undefined])
  await say(plugin, { type: 'restore', id })
  assert.deepEqual([list(plugin)[0].pinned, list(plugin)[0].project, text(plugin, id)], [true, 'web', 'Keep me'])
  assert.equal((await say(plugin, { type: 'read', id: 'none' }))[0].gone, true)
})

test('refuses what is too much, and unknown projects', async () => {
  const plugin = notes()
  assert.match((await say(plugin, { type: 'add', key: 'k', text: 'x'.repeat(100_001) }))[0].text, /100,000 characters/)
  await add(plugin, 'x', 'elsewhere')
  assert.equal(list(plugin)[0].project, null)
})

test('gives agents the notes of their project, and what they replace can come back', async () => {
  const plugin = notes()
  const own = await add(plugin, 'Own\n- [ ] do it', 'app')
  await add(plugin, 'For all')
  const other = await add(plugin, 'Other secret', 'web')
  const listed = await plugin.tool('list_notes', {}, HERE)
  assert.match(listed, new RegExp(`${own}: Own; project APP; 1 of 1 tasks open`))
  assert.ok(listed.includes('For all') && !listed.includes('Other'))
  assert.match(await plugin.tool('list_notes', { all_projects: true, query: 'SECRET other' }, HERE), new RegExp(`^${other}: Other secret; project WEB`))
  assert.equal(await plugin.tool('read_note', { id: own }, HERE), 'Own\n- [ ] do it')

  await plugin.tool('write_note', { id: own, text: '- [ ] and this' }, HERE)
  assert.equal(text(plugin, own), 'Own\n- [ ] do it\n- [ ] and this')
  await plugin.tool('write_note', { id: own, text: 'All new', replace: true }, HERE)
  const note = () => list(plugin).find(({ id }) => id === own)
  assert.deepEqual([text(plugin, own), note().earlier, note().byAgent], ['All new', true, true])
  await say(plugin, { type: 'settle', id: own, back: true })
  assert.deepEqual([text(plugin, own), note().earlier, note().byAgent], ['Own\n- [ ] do it\n- [ ] and this', false, false])

  const [, id] = /note (\w+)/.exec(await plugin.tool('write_note', { text: 'From an agent' }, HERE))
  assert.equal(list(plugin).find((one) => one.id === id).project, 'app')
  await assert.rejects(plugin.tool('write_note', { id: 'none', text: 'x' }, HERE), /no longer there/)
})

test('saves from a conversation, and finds it again', async () => {
  const plugin = notes()
  const run = async (more) => (await plugin.emit('slot.run', { slot: 'message.action', id: 'clip', locale: 'en', ...more }))[0]
  assert.deepEqual(await run({ text: '  Use the cache\n\nIt is faster.  ', session: { projectKey: 'app', projectName: 'APP' } }), { notice: 'Saved to your notes' })
  assert.ok((await run({ text: ' ' })).error)
  const [{ id }] = list(plugin)
  assert.equal(text(plugin, id), 'Use the cache\n\nIt is faster.')
  const [rows] = await plugin.emit('slot.search', { id: 'search', query: 'FASTER cache', locale: 'en' })
  assert.deepEqual(rows.map(({ title, open }) => [title, open.params.note]), [['Use the cache', id]])

  await run({ text: 'Use the cache!' })
  const [{ items }] = await plugin.emit('mention.search', { source: 'notes', query: '', locale: 'en' })
  assert.deepEqual(items.map(({ word }) => /^Use-the-cache-\w{4}$/.test(word)), [true, true])
  const [content] = await plugin.emit('mention.content', { source: 'notes', item: id, locale: 'en' })
  assert.match(content.text, /Use the cache\n\nIt is faster\.$/)
})

test('makes nothing of a note that could run or lead astray', () => {
  const html = markdown('<img src=x onerror=alert(1)>\n\n[a](javascript:alert(1)) [b](https://x.y/"onclick="z) ![c](https://x.y/p.png)\n\n```\n</code><script>\n```\n\n| <b> |\n|---|\n| <i> |')
  assert.deepEqual([...html.matchAll(/<(\w+)([^>]*)>/g)].map(([, tag, rest]) => tag + rest), ['p', 'p', 'a href="https://x.y/&quot;onclick=&quot;z"', 'a href="https://x.y/p.png"', 'pre', 'code', 'div class="table"', 'table', 'thead', 'tr', 'th', 'tbody', 'tr', 'td'])
})

test('ticks the task that was clicked', () => {
  const note = 'T\n```\n- [ ] code\n```\n1. [ ] one\n   - [x] two\n> - [ ] three'
  const lines = [...markdown(note).matchAll(/data-line="(\d+)"/g)].map(([, line]) => Number(line))
  assert.deepEqual(lines, [4, 5, 6])
  assert.equal(tick(tick(tick(note, 4, true), 5, false), 6, true), 'T\n```\n- [ ] code\n```\n1. [x] one\n   - [ ] two\n> - [x] three')
  assert.ok(!/[\uE000\uE001]/.test(markdown(note)))
})
