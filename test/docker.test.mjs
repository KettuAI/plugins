import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const id = (letter) => letter.repeat(64)
const container = (over) => ({
  id: id('a'), name: '/shop-web-1', image: 'node:22', imageId: `sha256:${id('1')}`, status: 'running', exit: 0, oom: false,
  started: '2026-12-24T04:00:00.123456789Z', finished: '0001-01-01T00:00:00Z', health: null, project: 'shop', service: 'web', folder: '/work/shop',
  ports: { '3000/tcp': [{ HostIp: '0.0.0.0', HostPort: '8080' }, { HostIp: '::', HostPort: '8080' }] }, mounts: [], restarts: 0, ...over,
})
const SHOP = [
  container({}),
  container({ id: id('b'), name: '/shop-db-1', service: 'db', image: 'postgres:17', ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '5432' }] }, mounts: [{ Type: 'volume', Name: 'shop_data', Source: '/var', Destination: '/data' }] }),
  container({ id: id('c'), name: '/shop-migrate-1', service: 'migrate', status: 'exited', exit: 3, ports: {} }),
  container({ id: id('d'), name: '/alone', project: '', service: '', folder: '', status: 'exited', exit: 137, ports: null }),
]
/** A docker that knows these containers and answers the other commands by how their line starts. */
function docker(all = SHOP, answers = {}, options = {}) {
  const ran = []
  const plugin = load('docker', {
    processRun: ({ command, args = [] }) => {
      if (options.at && command !== options.at) throw new Error(`${command}: not found`)
      const line = args.join(' ')
      ran.push(line)
      const key = Object.keys(answers).find((start) => line.startsWith(start))
      if (key !== undefined) return typeof answers[key] === 'string' ? { stdout: answers[key] } : answers[key]
      if (line.startsWith('ps ')) return { stdout: all.map((one) => `${one.id}\n`).join('') }
      if (line.startsWith('container inspect')) {
        const asked = args.slice(4)
        const found = all.filter((one) => asked.includes(one.id))
        return { stdout: found.map((one) => `${JSON.stringify(one)}\n`).join(''), stderr: found.length < asked.length ? 'Error: No such container: x' : '', exitCode: found.length < asked.length ? 1 : 0 }
      }
      return { stdout: '' }
    },
    ...options,
  })
  return { plugin, ran }
}
const page = async (plugin, view, params = {}, locale = 'en') => (await plugin.emit('view.data', { view, params, locale }))[0]
const act = async (plugin, view, action, more = {}) => (await plugin.emit('view.action', { view, action, params: {}, locale: 'en', ...more }))[0]
const block = ({ blocks }, type, wanted) => blocks.find((one) => one.type === type && (!wanted || one.id === wanted))

test('lists the containers by project, with what each is doing', async () => {
  const { plugin, ran } = docker()
  const shown = block(await page(plugin, 'containers'), 'list')
  assert.deepEqual(shown.groups.map(({ title, end }) => [title, end]), [['shop', '2 / 3'], ['Without a project', '0 / 1']])
  assert.deepEqual(shown.rows.map(({ title, badges, subtitle }) => [title, badges[0].text, badges[0].tone, subtitle.split('\n')[1]]), [
    ['db', 'Running', 'success', ':5432'],
    ['web', 'Running', 'success', ':8080'],
    ['migrate', 'Exit code 3', 'danger', undefined],
    ['alone', 'Stopped', 'neutral', undefined],
  ])
  // A database is no page to open.
  assert.deepEqual(shown.rows.map(({ actions }) => actions.some(({ id: action }) => action.startsWith('open-'))), [false, true, false, false])
  // What a container was started with may hold secrets.
  assert.ok(ran.every((line) => !/\bEnv\b|\.Config}}|\.Args|\.Cmd/.test(line)))
})

test('says why Docker cannot be asked', async () => {
  const shows = async (answer) => (await page(docker(SHOP, { 'ps ': answer }).plugin, 'containers')).blocks[0].title
  assert.equal(await shows({ exitCode: 1, stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?' }), 'Docker is not running')
  assert.equal(await shows({ exitCode: 1, stderr: 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock' }), 'You may not use Docker')
  assert.equal((await page(docker(SHOP, {}, { at: 'nowhere' }).plugin, 'containers')).blocks[0].title, 'Docker was not found')
})

test('uses the program from the settings', async () => {
  const { plugin } = docker(SHOP, {}, { at: '/opt/docker', settings: { program: ' /opt/docker ' } })
  assert.equal(block(await page(plugin, 'containers'), 'list').rows.length, 4)
})

test('acts only on a container that is there', async () => {
  const { plugin, ran } = docker()
  assert.equal((await act(plugin, 'containers', 'stop', { row: id('a') })).notice, 'web was stopped')
  assert.ok(ran.includes(`stop ${id('a')}`))
  ran.length = 0
  for (const row of [id('f'), '--help', 'web; rm -rf /', undefined]) assert.equal((await act(plugin, 'containers', 'stop', { row })).error, 'This container is no longer there')
  await act(plugin, 'containers', 'exec', { row: id('a') })
  assert.ok(ran.every((line) => line.startsWith('container inspect')))
})

test('starts and stops only the containers of the same project', async () => {
  const { plugin, ran } = docker()
  await act(plugin, 'container', 'all-stop', { params: { id: id('a') } })
  // One that has ended is left alone.
  assert.ok(ran.includes(`stop ${id('b')} ${id('a')}`))
  await act(plugin, 'container', 'all-start', { params: { id: id('a') } })
  assert.ok(ran.includes(`start ${id('b')} ${id('a')} ${id('c')}`))
  ran.length = 0
  await act(plugin, 'container', 'all-stop', { params: { id: id('d') } })
  assert.ok(!ran.some((line) => line.startsWith('stop')))
})

test('gives the words of Docker when it refuses', async () => {
  const { plugin } = docker(SHOP, { start: { exitCode: 1, stderr: 'Error response from daemon: port is already allocated\n' } })
  assert.equal((await act(plugin, 'containers', 'start', { row: id('c') })).error, 'Docker refused: port is already allocated')
})

const image = (letter, name, tag, size) => JSON.stringify({ ID: `sha256:${id(letter)}`, Repository: name, Tag: tag, Size: size, CreatedAt: '2026-12-01 10:00:00 +0800 CST' })
test('removes only images and volumes, and none that is in use', async () => {
  const { plugin, ran } = docker(SHOP, {
    // An older Docker lists the nameless ones among the others too.
    'image ls --no-trunc --format {{json .}} --filter dangling=true': `${image('3', '<none>', '<none>', '2GB')}\n`,
    'image ls': [image('1', 'node', '22', '300MB'), image('2', 'shop', 'old', '1.5GB'), image('3', '<none>', '<none>', '2GB')].join('\n'),
    'volume ls': '{"Name":"shop_data"}\n{"Name":"idle"}\n',
    'image prune': 'Deleted Images:\nTotal reclaimed space: 2.5GB\n',
    'builder prune': 'Total:\t0B\n',
  })
  const shown = await page(plugin, 'storage')
  const images = block(shown, 'table', 'images').rows
  assert.deepEqual(images.map(({ cells, actions }) => [cells.name.value, cells.size, actions[0].disabled]), [['Without a name', 2e9, false], ['shop:old', 1.5e9, false], ['node:22', 3e8, true]])
  assert.deepEqual(block(shown, 'table', 'volumes').rows.map(({ id: name, cells, actions }) => [name, cells.used, actions[0].disabled]), [['shop_data', 'shop-db-1', true], ['idle', '', false]])
  await act(plugin, 'storage', 'remove-image', { row: images[0].id })
  await act(plugin, 'storage', 'remove-image', { row: images[1].id })
  await act(plugin, 'storage', 'remove-volume', { row: 'idle' })
  assert.deepEqual(ran.filter((line) => / rm /.test(line)), [`image rm sha256:${id('3')}`, 'image rm shop:old', 'volume rm idle'])
  ran.length = 0
  for (const row of ['--force', 'shop:old', `sha256:${id('2')} --force`]) await act(plugin, 'storage', 'remove-image', { row })
  await act(plugin, 'storage', 'remove-volume', { row: '--force' })
  assert.deepEqual(ran, [])
  assert.equal((await act(plugin, 'storage', 'clean-images')).notice, 'Freed 2.5 GB')
  assert.equal((await act(plugin, 'storage', 'clean-cache')).notice, 'There was nothing to remove')
})

test('puts both outputs of a log in order, without its colours', async () => {
  const { plugin } = docker(SHOP, {
    logs: { stdout: '2026-12-24T04:00:01.000000000Z one\n2026-12-24T04:00:03.000000000Z \u001b[32mthree\u001b[0m\n', stderr: '2026-12-24T04:00:02.000000000Z two\n' },
  })
  assert.equal(block(await page(plugin, 'log', { id: id('a') }), 'code').code, 'one\ntwo\nthree')
  const [mention] = await plugin.emit('mention.content', { source: 'logs', item: id('a') })
  assert.match(mention.text, /shop-web-1 .*State: Running[^]*one\ntwo\nthree$/)
})

test('follows a log for the page that asked, and ends it with the page', async () => {
  const { plugin } = docker()
  const open = (/** @type {string} */ frame) => plugin.emit('ui.message', { view: 'logs', frame, message: { type: 'open' }, params: { id: id('a') }, locale: 'en' })
  const reader = () => plugin.programs.at(-1)
  await open('one')
  assert.deepEqual(reader().options.args, ['logs', '--timestamps', '--follow', '--tail', '1000', id('a')])
  await reader().output('first\nsec')
  await reader().output('bad\n', 'stderr')
  await reader().output('ond\n')
  assert.deepEqual(plugin.posted.slice(1).map(({ frame, message }) => [frame, message.text]), [['one', 'first'], ['one', 'bad'], ['one', 'second']])
  await reader().exit(0)
  const { message } = plugin.posted.at(-1)
  assert.deepEqual([message.type, message.state.text], ['end', 'Running'])
  // Opened again it is read by one program, not by two.
  await open('one')
  const before = reader()
  await open('one')
  assert.deepEqual([before.running, reader().running], [false, true])
})

test('workbench sends a live snapshot, streams logs, and stops the reader on unfollow', async () => {
  const { plugin, ran } = docker(SHOP, {
    'context show': 'orbstack\n',
    'version --format': '29.8.2\n',
  })
  await plugin.emit('ui.message', { view: 'containers', frame: 'wb', message: { type: 'init' }, params: {}, locale: 'zh-CN' })
  const snap = plugin.posted.find(({ frame, message }) => frame === 'wb' && message.type === 'snapshot')?.message
  assert.ok(snap)
  assert.equal(snap.engine.context, 'orbstack')
  assert.equal(snap.engine.version, '29.8.2')
  assert.equal(snap.containers.length, 4)
  assert.equal(snap.containers.find((c) => c.id === id('a')).ports[0].web, true)
  assert.equal(snap.containers.find((c) => c.id === id('b')).ports[0].web, false)

  await plugin.emit('ui.message', { view: 'containers', frame: 'wb', message: { type: 'follow', id: id('a') }, params: {}, locale: 'zh-CN' })
  const reader = plugin.programs.at(-1)
  await reader.output('2026-12-24T04:00:01.000000000Z hello\n')
  const lineMsg = plugin.posted.find(({ frame, message }) => frame === 'wb' && message.type === 'log-lines')?.message
  assert.equal(lineMsg.id, id('a'))
  assert.match(lineMsg.text, /hello/)

  await plugin.emit('ui.message', { view: 'containers', frame: 'wb', message: { type: 'unfollow' }, params: {}, locale: 'zh-CN' })
  assert.equal(reader.running, false)

  await plugin.emit('ui.message', { view: 'containers', frame: 'wb', message: { type: 'act', action: 'all-stop', project: 'shop' }, params: {}, locale: 'en' })
  assert.ok(ran.includes(`stop ${id('b')} ${id('a')}`))
})

test('workbench reports stopped engine with detected desktop app and only launches allowed apps', async () => {
  const launched = []
  const plugin = load('docker', {
    processRun: ({ command, args = [] }) => {
      if (command === '/usr/bin/open') {
        if (args[0] === '-Ra') return { exitCode: args[1] === 'OrbStack' ? 0 : 1, stdout: '', stderr: '' }
        launched.push(args.join(' '))
        return { exitCode: 0, stdout: '', stderr: '' }
      }
      if (args[0] === 'context') return { exitCode: 0, stdout: 'orbstack\n', stderr: '' }
      return { exitCode: 1, stdout: '', stderr: 'failed to connect to the docker API at unix:///Users/x/.orbstack/run/docker.sock' }
    },
  })
  await plugin.emit('ui.message', { view: 'containers', frame: 'wb', message: { type: 'init' }, params: {}, locale: 'zh-CN' })
  const status = plugin.posted.find(({ frame, message }) => frame === 'wb' && message.type === 'status')?.message
  assert.equal(status.kind, 'stopped')
  assert.equal(status.context, 'orbstack')
  assert.deepEqual(status.apps, ['OrbStack'])

  await plugin.emit('ui.message', { view: 'containers', frame: 'wb', message: { type: 'launch', app: 'Calculator' }, params: {}, locale: 'zh-CN' })
  assert.deepEqual(launched, [])
  await plugin.emit('ui.message', { view: 'containers', frame: 'wb', message: { type: 'launch', app: 'OrbStack' }, params: {}, locale: 'zh-CN' })
  assert.deepEqual(launched, ['-a OrbStack'])
})
