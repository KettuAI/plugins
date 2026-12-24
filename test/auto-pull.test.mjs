import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const PROJECT = { projectKey: 'app', projectName: 'app', missing: false, pinned: false, archived: false, lastActivityAt: 0 }
const REPO = { id: 'r1', project: 'app', name: 'app' }
const status = (more = {}) => ({
  branch: 'main', commit: 'c', detached: false, folder: '', upstream: { name: 'origin/main', ahead: 0, behind: 0 },
  base: null, defaultBranch: 'main', operation: null, remote: null, push: null, fetchedAt: 0, ...more,
  changes: { files: 0, staged: 0, unstaged: 0, untracked: 0, conflicted: 0, insertions: 0, deletions: 0, ...more.changes },
})
const behind = (ahead, count) => ({ upstream: { name: 'origin/main', ahead, behind: count } })

/** The plugin with one chosen repository, which stands as `before` and, once fetched, as `after`. */
function pulling({ before = {}, after = {}, repos = [REPO], git = {}, ...options } = {}) {
  return load('auto-pull', {
    storage: { repos },
    workspace: { projects: [PROJECT] },
    git: {
      'git.status': () => status(before),
      'git.fetch': () => ({ status: status(after), log: '' }),
      'git.pull': () => ({ status: status(), log: '' }),
      ...git,
    },
    ...options,
  })
}
const wake = (plugin) => plugin.emit('background.wake', { name: 'default', due: 0, missed: 0 })
const state = (plugin, id = 'r1') => plugin.storage.get('last')[id]
const did = (plugin) => plugin.gitCalls.map(({ call }) => call)

test('pulls what is behind, and nothing that is up to date', async () => {
  const plugin = pulling({ after: behind(0, 3) })
  await wake(plugin)
  assert.deepEqual(did(plugin), ['git.status', 'git.fetch', 'git.pull'])
  assert.deepEqual([state(plugin).result, state(plugin).commits], ['pulled', 3])
  assert.equal(plugin.notices.length, 0)

  const current = pulling()
  await wake(current)
  assert.equal(state(current).result, 'current')
  assert.ok(!did(current).includes('git.pull'))
})

test('leaves alone whatever a fast-forward cannot do', async () => {
  const cases = [
    ['diverged', {}, behind(1, 2)],
    ['detached', { detached: true, branch: null }, {}],
    ['noUpstream', { upstream: null }, {}],
    ['operation', { operation: 'rebase' }, {}],
    ['conflicts', { changes: { files: 1, conflicted: 1 } }, {}],
  ]
  for (const [result, before, after] of cases) {
    const plugin = pulling({ before, after })
    await wake(plugin)
    assert.equal(state(plugin).result, result)
    assert.ok(!did(plugin).includes('git.pull'), result)
  }
})

test('pulls beside local changes, unless the user would rather not', async () => {
  const changed = { changes: { files: 2, unstaged: 2 }, ...behind(0, 1) }
  const plugin = pulling({ after: changed })
  await wake(plugin)
  assert.equal(state(plugin).result, 'pulled')
  plugin.setSetting('dirty', false)
  await wake(plugin)
  assert.equal(state(plugin).result, 'changes')
  assert.equal(did(plugin).filter((call) => call === 'git.pull').length, 1)

  const refused = pulling({
    after: changed,
    git: { 'git.pull': () => { throw new Error('Updating a1b2..c3d4\nerror: Your local changes would be overwritten by merge:\n  a.txt') } },
  })
  await wake(refused)
  assert.deepEqual([state(refused).result, state(refused).detail], ['failed', 'error: Your local changes would be overwritten by merge:'])
})

test('waits for a running session, but not when the user asks for this repository', async () => {
  const plugin = pulling({ after: behind(0, 1), sessions: [{ id: 's1', projectKey: 'app', state: 'running' }] })
  await wake(plugin)
  assert.equal(state(plugin).result, 'busy')
  assert.deepEqual(did(plugin), ['git.status'])
  const answer = await plugin.hook('view.action', { view: 'repos', params: {}, locale: 'en', action: 'pull', row: 'r1' })
  assert.deepEqual(answer, { notice: 'app: Pulled 1 commit' })
})

test('goes on with the others when one repository fails', async () => {
  const plugin = pulling({
    repos: [REPO, { id: 'r2', project: 'app', name: 'app/api', in: 'api' }],
    settings: { notify: true },
    git: {
      'git.fetch': (options) => {
        if (!options.in) throw new Error('Could not resolve host')
        return { status: status(behind(0, 2)), log: '' }
      },
    },
  })
  await wake(plugin)
  assert.deepEqual([state(plugin).result, state(plugin, 'r2').result], ['failed', 'pulled'])
  assert.deepEqual([plugin.notices[0].title, plugin.notices[0].body], ['app/api has new commits', 'app/api: Pulled 2 commits'])
})

test('finds the repositories of a project and keeps those the user picks', async () => {
  const plugin = pulling({
    repos: [],
    files: { projects: { app: { 'api/a.txt': '', 'web/b.txt': '', 'docs/c.txt': '', '.cache/d': '', 'readme.md': '' } } },
    git: {
      'git.status': ({ in: folder }) =>
        folder === undefined ? null : status({ folder: folder === 'docs' ? 'docs' : '' }),
    },
  })
  const first = await plugin.hook('view.data', { view: 'repos', params: {}, locale: 'en' })
  assert.equal(first.blocks.find((block) => block.type === 'form').fields[0].value, 'app')
  const { blocks } = await plugin.hook('view.data', { view: 'repos', params: { project: 'app' }, locale: 'en' })
  const [field] = blocks.find((block) => block.type === 'form').fields
  assert.deepEqual([field.options.map(({ value }) => value), field.value], [['api', 'web'], []])

  await plugin.hook('view.action', { view: 'repos', params: { project: 'app' }, locale: 'en', action: 'save', values: { repos: ['web'] } })
  assert.deepEqual(plugin.storage.get('repos').map(({ name, in: folder }) => [name, folder]), [['app/web', 'web']])
  await plugin.advance(10)
  const shown = await plugin.hook('view.data', { view: 'repos', params: {}, locale: 'en' })
  assert.equal(shown.blocks[0].rows[0].cells.state.value, 'Up to date')

  const item = await plugin.hook('slot.item', { slot: 'board.status', id: 'board', locale: 'en', session: { id: 's', projectKey: 'app' } })
  assert.deepEqual([item[0].text, item[0].value], ['app/web', 'Up to date'])
  await plugin.hook('view.action', { view: 'repos', params: {}, locale: 'en', action: 'stop', row: plugin.storage.get('repos')[0].id })
  assert.deepEqual([plugin.storage.get('repos'), plugin.storage.get('last')], [[], {}])
})

test('follows the interval in the settings', async () => {
  const plugin = pulling()
  plugin.setSetting('minutes', 3)
  await plugin.emit('settings.changed', { key: 'minutes', secret: false, value: 3 })
  await plugin.advance(3 * 60_000)
  assert.equal(state(plugin).result, 'current')
})
