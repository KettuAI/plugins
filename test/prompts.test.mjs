import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const project = (key) => ({ projectKey: key, projectName: key.toUpperCase(), projectPath: `/code/${key}`, missing: false, pinned: false, archived: false, lastActivityAt: 0 })
const SESSION = { id: 's1', projectKey: 'app', projectName: 'APP', title: 'Chat' }
const prompts = (options = {}) => load('prompts', { workspace: { projects: [project('app'), project('web')] }, sessions: [SESSION], ...options })
const say = async (plugin, message, frame = 'f1') => {
  const from = plugin.posted.length
  await plugin.emit('ui.message', { view: 'prompts', frame, params: {}, locale: 'en', message })
  return plugin.posted.slice(from).filter((one) => one.frame === frame).map(({ message: answer }) => answer)
}
const add = async (plugin, fields) => (await say(plugin, { type: 'add', key: 'k', fields }))[0]
const save = async (plugin, id, fields) => (await say(plugin, { type: 'save', id, key: id, fields }))[0]
const list = (plugin) => plugin.storage.get('prompts') ?? []
const kept = (plugin, id) => list(plugin).find((one) => one.id === id)
const commands = (plugin) => plugin.extensions.map(({ name, description }) => [name, description]).sort()
const click = (plugin, id, text) => plugin.hook('slot.run', { slot: id === 'insert' ? 'composer.action' : 'menu.item', id, text, session: SESSION, locale: 'en' })

test('a prompt with a command is offered as a slash command, and follows its prompt', async () => {
  const plugin = prompts()
  const { id, command } = await add(plugin, { title: 'Review a file', command: ' /Review_File ', project: 'app', text: 'Focus on {{focus?}}.\n\nReview {{file}}, then {{ file }} again.' })
  assert.equal(command, 'review-file')
  assert.deepEqual(commands(plugin), [['review-file', 'APP · Review a file']])
  const [state] = await say(plugin, { type: 'open' })
  // What is needed comes first, since what is typed is filled in in this order.
  assert.deepEqual(state.prompts[0].holes, [{ name: 'file', required: true }, { name: 'focus', required: false }])

  await save(plugin, id, { command: 'look', project: '' })
  assert.deepEqual(commands(plugin), [['look', 'Review a file']])
  await save(plugin, id, { command: '' })
  assert.deepEqual(commands(plugin), [])
  await save(plugin, id, { command: 'look' })
  assert.deepEqual(await say(plugin, { type: 'remove', id }), [{ type: 'removed', id, title: 'Review a file' }])
  assert.deepEqual([list(plugin), commands(plugin)], [[], []])
  await say(plugin, { type: 'restore', id })
  assert.deepEqual([kept(plugin, id).command, commands(plugin)], ['look', [['look', 'Review a file']]])
})

test('refuses a command that is taken or is none, and keeps the prompt as it was', async () => {
  const plugin = prompts()
  await add(plugin, { title: 'One', command: 'one', text: '1' })
  const { id } = await add(plugin, { title: 'Two', command: 'two', text: '2' })
  const taken = await save(plugin, id, { command: 'ONE' })
  assert.deepEqual([taken.type, taken.about, taken.text], ['error', 'command', '“One” already has this command.'])
  assert.equal((await save(plugin, id, { command: '审查' })).about, 'command')
  assert.equal(kept(plugin, id).command, 'two')
  assert.equal((await add(plugin, { text: ' \n ' })).type, 'error')
  assert.match((await add(plugin, { text: 'x'.repeat(20_001) })).text, /20,000 characters/)
  assert.deepEqual([list(plugin).length, commands(plugin).length], [2, 2])
})

test('after a start Kettu offers what is kept, no more and no less', async () => {
  const before = prompts()
  await add(before, { title: 'One', command: 'one', text: '1' })
  await add(before, { title: 'Two', text: '2' })
  const plugin = prompts({ storage: Object.fromEntries(before.storage) })
  plugin.extensions.push({ kind: 'command', name: 'left-over', description: '' })
  await plugin.advance(1)
  await say(plugin, { type: 'open' })
  assert.deepEqual(commands(plugin), [['one', 'One']])
})

test('the composer puts in the prompt a draft names, with what it gives', async () => {
  const plugin = prompts()
  await add(plugin, { title: 'Compare', command: 'compare', text: 'Compare {{left}} with {{right}}{{note?}}.' })
  await add(plugin, { title: 'House rules', command: 'rules', text: 'Keep it short.' })
  await add(plugin, { title: 'Why', command: 'why', text: 'Why: {{arguments}}' })
  const insert = async (text) => (await click(plugin, 'insert', text)).replace
  assert.equal(await insert('/compare "a b.ts" c.ts , slowly'), 'Compare a b.ts with c.ts, slowly.')
  assert.equal(await insert('/prompts:compare a.ts'), 'Compare a.ts with {{right}}.')
  assert.equal(await insert('house rules'), 'Keep it short.')
  assert.equal(await insert('/rules and be kind'), 'Keep it short.\n\nand be kind')
  assert.equal(await insert('/why does  it\nfail'), 'Why: does  it\nfail')
  // A draft that names none stays as it is, and the list opens.
  assert.deepEqual(await click(plugin, 'insert', 'Fix the compare page'), { open: { view: 'prompts' } })
  assert.deepEqual(await click(plugin, 'insert', 'comp'), { open: { view: 'prompts', params: { query: 'comp' } } })
  assert.deepEqual(await click(plugin, 'insert', ''), { open: { view: 'prompts' } })
})

test('of two prompts with one name, the one of the project at hand is put in', async () => {
  const plugin = prompts()
  await add(plugin, { title: 'Deploy', project: 'web', text: 'web way' })
  await add(plugin, { title: 'Deploy', project: 'app', text: 'app way' })
  assert.equal((await click(plugin, 'insert', 'deploy')).replace, 'app way')
})

test('a message is saved as a prompt of its project, and opens', async () => {
  const plugin = prompts()
  const answer = await click(plugin, 'save', '\n## Check the release\n\nAll of it. ')
  const [prompt] = list(plugin)
  assert.deepEqual(answer, { open: { view: 'prompts', params: { prompt: prompt.id } } })
  assert.deepEqual([prompt.text, prompt.project, prompt.projectName, prompt.command], ['## Check the release\n\nAll of it.', 'app', 'APP', ''])
  const [found] = await plugin.hook('slot.search', { id: 'search', query: 'release', locale: 'en' })
  assert.equal(found.title, 'Check the release')
  assert.match((await click(plugin, 'save', '  ')).error, /no text/)
})

test('a mentioned prompt says what it is, and that open parts are for the agent', async () => {
  const plugin = prompts()
  await add(plugin, { title: '代码审查', text: '审查 {{file}}' })
  await add(plugin, { title: 'Other', command: 'other', text: 'x' })
  const { items } = await plugin.hook('mention.search', { source: 'prompts', query: '审查', locale: 'zh-CN' })
  assert.deepEqual(items.map(({ word, title, end }) => [word, title, end]), [['代码审查', '代码审查', '所有项目']])
  const { text } = await plugin.hook('mention.content', { source: 'prompts', item: items[0].id, locale: 'zh-CN' })
  assert.match(text, /^A prompt the user keeps .*\{\{ \}\}.*\n\n审查 \{\{file\}\}$/s)
})

test('takes prompts of another computer, without what is there already', async () => {
  const plugin = prompts()
  await add(plugin, { title: 'One', command: 'one', text: 'first' })
  const given = [{ title: 'One', command: 'one', text: 'first' }, { title: 'Two', command: 'one', text: 'second', project: 'WEB' }, { text: 'third', command: 'no good!', project: 'elsewhere' }, { title: 'none' }, null]
  assert.deepEqual((await say(plugin, { type: 'bring', prompts: given }))[0], { type: 'brought', added: 2, same: 1 })
  assert.deepEqual(list(plugin).map(({ text, command, project: at }) => [text, command, at]), [['first', 'one', null], ['second', '', 'web'], ['third', '', null]])
  assert.equal((await say(plugin, { type: 'bring', prompts: 'x' }))[0].about, 'nothing')
})

test('every example can be added in both languages', async () => {
  const code = readFileSync(new URL('../prompts/sh.kettu/ui/examples.js', import.meta.url), 'utf8')
  const { examples } = await import(`data:text/javascript,${encodeURIComponent(code)}`)
  for (const locale of ['en', 'zh-CN']) {
    const plugin = prompts()
    for (const example of examples(locale)) assert.equal((await add(plugin, example)).type, 'added')
    assert.equal(commands(plugin).length, 7)
  }
})

test('adds slash commands to Kettu and nothing else', () => {
  const code = readFileSync(new URL('../prompts/sh.kettu/main.js', import.meta.url), 'utf8')
  assert.deepEqual([...new Set([...code.matchAll(/extensions\.\w+/g)].map(([call]) => call))].sort(), ['extensions.addCommand', 'extensions.list', 'extensions.remove'])
})
