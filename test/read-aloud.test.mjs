import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const VOICES = `Albert              en_US    # Hello! My name is Albert.
Eddy (中文（中国大陆）)     zh_CN    # 你好！我叫Eddy。
Kyoko               ja_JP    # こんにちは! 私の名前はKyokoです。
Meijia              zh_TW    # 你好，我叫美佳。
Tingting (中文（中国大陆）) zh_CN    # 你好！我叫婷婷。
Yuna                ko_KR    # 안녕하세요. 제 이름은 유나입니다.
`
const mac = (options = {}) =>
  load('read-aloud', {
    processRun: ({ command }) => ({ stdout: command === 'uname' ? 'Darwin\n' : VOICES }),
    ...options,
  })
const press = (plugin, text) => plugin.emit('slot.run', { slot: 'message.action', id: 'read', locale: 'en', text })
const running = (plugin) => plugin.programs.filter((program) => program.running)

test('reads the words of a reply and leaves out code, tables and addresses', async () => {
  const plugin = mac()
  await press(
    plugin,
    [
      '## Done',
      'I changed **two** files, see [the docs](https://example.com/a_(b)) or https://example.com/x?y=1.',
      '- [x] `main.js` in /Users/me/project/src/main.js:12 🎉',
      '- run `npm run build -- --watch` again',
      '```js',
      'const secret = 1',
      '```',
      '| a | b |',
      '| - | - |',
      '---',
      '> Snake_case_names stay, 3 * 4 * 5 too',
    ].join('\n'),
  )
  assert.equal(
    plugin.programs[0].input,
    ['Done.', 'I changed two files, see the docs or', 'main.js in main.js.', 'run again.', 'Snake_case_names stay, 3 * 4 * 5 too.'].join('\n').replace('or\n', 'or.\n'),
  )
  assert.equal(plugin.programs[0].inputEnded, true)
})

test('picks a voice that speaks the language of the text', async () => {
  const plugin = mac()
  const spoken = async (text) => {
    await press(plugin, text)
    return plugin.programs.at(-1).options.args
  }
  assert.deepEqual(await spoken('我改了 main.js 里的 handleRequest，测试都通过了'), ['-v', 'Tingting (中文（中国大陆）)', '-f', '-'])
  assert.deepEqual(await spoken('こんにちは、終わりました'), ['-v', 'Kyoko', '-f', '-'])
  assert.deepEqual(await spoken('테스트가 모두 통과했습니다'), ['-v', 'Yuna', '-f', '-'])
  assert.deepEqual(await spoken('All tests pass'), ['-f', '-'])
  await plugin.setSetting('speed', '1.5')
  assert.deepEqual(await spoken('All tests pass now'), ['-r', '270', '-f', '-'])
  assert.equal(running(plugin).length, 1)
})

test('stops on a second press, from the status bar and from Search', async () => {
  const plugin = mac()
  await press(plugin, 'One')
  assert.equal(plugin.items.get('speaking').text, 'Reading aloud')
  await press(plugin, 'One')
  assert.deepEqual([running(plugin).length, plugin.items.get('speaking') ?? null], [0, null])
  await press(plugin, 'Two')
  await plugin.emit('slot.run', { slot: 'statusbar.item', id: 'speaking', locale: 'en' })
  assert.equal(running(plugin).length, 0)
  await press(plugin, 'Three')
  await plugin.emit('action.run', { action: 'stop', locale: 'en' })
  assert.equal(running(plugin).length, 0)
  assert.equal(plugin.toasts.length, 0)
})

test('says so when a reply is only code', async () => {
  const plugin = mac()
  assert.deepEqual(await press(plugin, '```sh\nls\n```'), [{ notice: 'This reply is code, so there is nothing to read aloud.' }])
  assert.equal(plugin.programs.length, 0)
})

test('reads new replies one after the other, and only when asked to', async () => {
  const sessions = ['a', 'b', 'c'].map((id) => ({
    id,
    title: `Chat ${id}`,
    parentId: id === 'c' ? 'a' : null,
  }))
  const turns = Object.fromEntries(sessions.map(({ id }) => [id, [{ number: 1, agent: 'codex', user: 'Hi', assistant: `Reply ${id}` }]]))
  const plugin = mac({ sessions, turns })
  const ended = async (id, outcome = 'end_turn') =>
    plugin.emit('session.turnEnded', { session: await plugin.call('sessions.get', id), outcome, durationMs: 1 })
  await ended('a')
  assert.equal(plugin.programs.length, 0)
  await plugin.setSetting('auto', true)
  await ended('a')
  await ended('b')
  await ended('c')
  await ended('b', 'cancelled')
  assert.deepEqual(plugin.programs.map(({ input }) => input), ['Reply a.'])
  assert.match(plugin.items.get('speaking').detail, /^1 more/)
  await plugin.programs[0].exit(0)
  assert.deepEqual(plugin.programs.map(({ input }) => input), ['Reply a.', 'Chat b.\nReply b.'])
  await plugin.programs[1].exit(0)
  assert.equal(plugin.items.get('speaking') ?? null, null)
})

test('lets the user choose a voice for each language', async () => {
  const plugin = mac()
  const list = async () => (await plugin.emit('view.data', { view: 'voices', params: {}, locale: 'en' }))[0]
  const shown = await list()
  assert.deepEqual(shown.groups.map(({ id }) => id), ['zh', 'ja', 'ko', 'other'])
  assert.equal(shown.rows.find(({ badges }) => badges.length > 0).title, 'Tingting (中文（中国大陆）)')
  await plugin.emit('view.action', { view: 'voices', params: {}, action: 'use', row: 'Meijia', locale: 'en' })
  assert.equal((await list()).rows[0].title, 'Meijia')
  await press(plugin, '测试都通过了')
  assert.equal(plugin.programs.at(-1).options.args[1], 'Meijia')
  await plugin.emit('view.action', { view: 'voices', params: {}, action: 'try', row: 'Kyoko', locale: 'en' })
  assert.equal(plugin.programs.at(-1).options.args[1], 'Kyoko')
})

test('uses what Windows and Linux have', async () => {
  const windows = load('read-aloud', {
    settings: { speed: '2' },
    processRun: ({ command }) => {
      if (command === 'uname') throw new Error('not found')
      return { stdout: 'Microsoft Huihui Desktop|zh-CN\r\nMicrosoft David Desktop|en-US\r\n' }
    },
  })
  await press(windows, '你好"; calc')
  const { command, args, env } = windows.programs[0].options
  assert.deepEqual([command, env], ['powershell.exe', { READ_ALOUD_VOICE: 'Microsoft Huihui Desktop', READ_ALOUD_RATE: '7' }])
  assert.ok(!args.join(' ').includes('calc'))

  const linux = load('read-aloud', {
    processRun: () => ({ stdout: 'Linux\n' }),
    processStart: ({ options }) => {
      if (options.command === 'espeak-ng') throw new Error('ENOENT')
    },
  })
  await press(linux, '你好')
  assert.equal(linux.programs.at(-1).options.command, 'spd-say')
  await press(linux, '你好')
  assert.deepEqual(linux.commands.at(-1), { command: 'spd-say', args: ['--cancel'] })
})
