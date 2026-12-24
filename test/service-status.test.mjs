import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const MINUTE = 60_000
const NOW = Date.UTC(2026, 11, 20, 12)
const ago = (minutes) => new Date(NOW - minutes * MINUTE).toISOString()

/** A page that names its open incidents in the summary. */
const page = ({ indicator = 'none', components = [], incidents = [], planned = [] } = {}) => ({
  page: { name: 'A service' },
  status: { indicator, description: '' },
  components: [{ id: 'one', name: 'API', status: 'operational', group: false }, ...components],
  incidents,
  scheduled_maintenances: planned,
})
/** One that leaves them out. */
const bare = (given) => {
  const { incidents: _incidents, scheduled_maintenances: _planned, ...rest } = page(given)
  return rest
}
const incident = (more = {}) => ({
  id: 'i1',
  name: 'Elevated errors',
  status: 'investigating',
  impact: 'major',
  created_at: ago(30),
  started_at: ago(30),
  incident_updates: [
    { status: 'investigating', body: 'We are looking into it.', created_at: ago(30) },
    { status: 'identified', body: 'Found: <b>a full disk</b>.<br />A fix is on its way.', created_at: ago(10) },
  ],
  ...more,
})

/** Every page is fine but those in `pages`, by host; an Error there is a page that cannot be reached. */
function status(pages = {}, options = {}) {
  const asked = []
  const plugin = load('service-status', {
    now: NOW,
    fetch: ({ url }) => {
      const { host, pathname } = new URL(url)
      asked.push(`${host}${pathname}`)
      const answer = pages[host]
      if (answer instanceof Error) throw answer
      if (pathname.endsWith('/incidents.json')) return { status: 200, body: { incidents: pages[`${host}/incidents`] ?? [] } }
      return { status: 200, body: answer ?? page() }
    },
    ...options,
  })
  const wake = () => plugin.emit('background.wake', { name: 'default', due: 0, missed: 0 })
  const view = (name = 'status', params = {}, locale = 'en') => plugin.hook('view.data', { view: name, params, locale })
  /** Reads a view until everything asked for it has answered. */
  const settled = async (...of) => {
    await view(...of)
    for (let turn = 0; turn < 50; turn += 1) await new Promise(setImmediate)
    return (await view(...of)).blocks
  }
  return { plugin, asked, pages, wake, view, settled }
}
const rowsOf = (blocks) => Object.fromEntries(blocks.find(({ id }) => id === 'services').rows.map((row) => [row.id, row]))
const textOf = (blocks) => JSON.stringify(blocks)

test('shows every service at once and fills in what the pages say', async () => {
  const { view, settled, asked } = status({
    'status.claude.com': page({ indicator: 'major', incidents: [incident()], components: [{ id: 'two', name: 'Console', status: 'partial_outage' }] }),
    'status.sentry.io': new Error('No route'),
  })
  const first = rowsOf((await view()).blocks)
  assert.equal(Object.keys(first).length, 18)
  assert.equal(first.claude.end, 'Checking…')
  const blocks = await settled()
  const rows = rowsOf(blocks)
  assert.deepEqual([rows.claude.group, rows.claude.subtitle, rows.claude.badges[0].text], ['following', 'Elevated errors', 'Serious problem'])
  assert.deepEqual([rows.github.group, rows.github.end], ['following', 'Working'])
  assert.deepEqual([rows.npm.group, rows.npm.end, rows.sentry.end], ['dev', 'Working', 'Could not be read'])
  const [notice] = blocks
  assert.equal(notice.title, 'Claude: Elevated errors')
  assert.match(notice.text, /Cause found\nFound: a full disk\. A fix is on its way\.$/)

  // Reading the view again asks nothing: that would go on for ever.
  const count = asked.length
  await settled()
  assert.equal(asked.length, count)
})

test('reads the incidents apart where the summary leaves them out', async () => {
  const { settled, asked } = status({
    'status.openai.com': bare(),
    'www.dockerstatus.com': bare({ indicator: 'critical', components: [{ id: 'hub', name: 'Hub', status: 'major_outage' }] }),
    'www.dockerstatus.com/incidents': [
      incident({ id: 'old', name: 'An old one', status: 'resolved', resolved_at: ago(5) }),
      incident({ id: 'new', name: 'Pulls fail', started_at: undefined }),
      incident({ id: 'work', name: 'Planned work', impact: 'maintenance', status: 'scheduled' }),
    ],
  })
  const rows = rowsOf(await settled())
  assert.deepEqual([rows.docker.subtitle, rows.docker.badges[0].text], ['Pulls fail', 'Outage'])
  assert.ok(!asked.includes('status.openai.com/api/v2/incidents.json'))
})

test('of the page of Python only the package index counts', async () => {
  const component = (name, state) => ({ id: name, name, status: state, group: false })
  const pages = {
    'status.python.org': page({
      indicator: 'critical',
      components: [component('wiki.python.org', 'major_outage'), component('pypi.org - Backends', 'operational')],
      incidents: [incident({ name: 'The wiki is down', components: [component('wiki.python.org', 'major_outage')] })],
    }),
  }
  assert.equal(rowsOf(await status(pages).settled()).pypi.end, 'Working')
  pages['status.python.org'] = page({
    components: [component('pypi.org - Backends', 'degraded_performance')],
    incidents: [incident({ impact: 'minor', components: [component('pypi.org - Backends', 'degraded_performance')] })],
  })
  assert.deepEqual(rowsOf(await status(pages).settled()).pypi.badges[0], { text: 'Minor problem', tone: 'warning' })
})

test('tells once when trouble begins, gets worse and ends', async () => {
  const { plugin, pages, wake } = status()
  const titles = () => plugin.notices.map(({ kind, title }) => [kind, title])
  await wake()
  assert.deepEqual([titles(), plugin.items.has('trouble')], [[], false])

  pages['status.claude.com'] = page({ indicator: 'minor', incidents: [incident({ impact: 'minor' })] })
  for (let turn = 0; turn < 3; turn += 1) {
    await plugin.advance(5 * MINUTE)
    await wake()
  }
  assert.deepEqual(titles(), [['trouble-begins', 'Claude: Elevated errors']])
  const item = plugin.items.get('trouble')
  assert.deepEqual([item.text, item.tone, item.open], ['Claude: Minor problem', 'warning', { view: 'service', params: { id: 'claude' } }])

  pages['status.claude.com'] = page({ indicator: 'critical', incidents: [incident({ impact: 'critical' })] })
  await plugin.advance(5 * MINUTE)
  await wake()
  assert.deepEqual(titles().at(-1), ['trouble-begins', 'Claude, now worse: Elevated errors'])

  delete pages['status.claude.com']
  await plugin.advance(5 * MINUTE)
  await wake()
  assert.deepEqual(titles().at(-1), ['trouble-ends', 'Claude works again'])
  assert.match(plugin.notices.at(-1).body, /lasted 55 min/)
  assert.ok(!plugin.items.has('trouble'))

  // A page that takes the end back is not news, unless it goes on.
  pages['status.claude.com'] = page({ indicator: 'minor', incidents: [incident({ impact: 'minor' })] })
  await plugin.advance(5 * MINUTE)
  await wake()
  assert.equal(titles().at(-1)[1], 'Claude works again')
  for (let turn = 0; turn < 3; turn += 1) {
    await plugin.advance(5 * MINUTE)
    await wake()
  }
  assert.equal(titles().at(-1)[1], 'Claude: Elevated errors')
})

test('is silent about services that are not followed, small problems when asked to, and pages that do not answer', async () => {
  const { plugin, pages, wake } = status({ 'www.vercel-status.com': page({ indicator: 'critical' }) }, { settings: { notify: 'major' } })
  await wake()
  pages['status.claude.com'] = page({ indicator: 'minor' })
  pages['www.githubstatus.com'] = page({ indicator: 'maintenance' })
  await plugin.advance(5 * MINUTE)
  await wake()
  assert.equal(plugin.notices.length, 0)
  assert.equal(plugin.items.get('trouble').text, 'Claude: Minor problem')

  // Without an answer the trouble of before is neither over nor shown for ever.
  pages['status.claude.com'] = new Error('No route')
  await plugin.advance(10 * MINUTE)
  await wake()
  assert.ok(plugin.items.get('trouble'))
  await plugin.advance(30 * MINUTE)
  await wake()
  assert.ok(!plugin.items.has('trouble'))
  assert.equal(plugin.notices.length, 0)
})

test('following and no longer following a service', async () => {
  const { plugin, settled, wake } = status({ 'status.npmjs.org': page({ indicator: 'major', incidents: [incident()] }) })
  await settled()
  const { notice } = await plugin.hook('view.action', { view: 'service', params: { id: 'npm' }, locale: 'en', action: 'follow' })
  assert.match(notice, /npm/)
  assert.match(plugin.items.get('trouble').detail, /^Elevated errors · Found/)
  await plugin.hook('view.action', { view: 'status', params: {}, locale: 'en', action: 'unfollow', row: 'openai' })
  assert.deepEqual(plugin.storage.get('followed'), ['claude', 'github', 'npm'])
  await plugin.advance(5 * MINUTE)
  await wake()
  // The user just saw it there.
  assert.equal(plugin.notices.length, 0)
  const rows = rowsOf(await settled())
  assert.deepEqual([rows.npm.group, rows.openai.group], ['following', 'ai'])
})

test('the page of a service has its incidents, parts, plans and history', async () => {
  const planned = (more) => ({ id: 'p', name: 'Database work', status: 'scheduled', impact: 'maintenance', incident_updates: [], ...more })
  const { settled } = status({
    'www.githubstatus.com': page({
      indicator: 'major',
      components: [{ id: 'g', name: 'Runners', status: 'operational', group: true }, { id: 'h', name: 'Large', status: 'partial_outage', group_id: 'g' }],
      incidents: [incident()],
      planned: [
        planned({ id: 'soon', scheduled_for: ago(-600), scheduled_until: ago(-660) }),
        planned({ id: 'forgotten', name: 'Forgotten work', scheduled_for: ago(60 * 24 * 90), scheduled_until: ago(60 * 24 * 90 - 60) }),
        planned({ id: 'undated', name: 'Forgotten too', updated_at: ago(60 * 24 * 90) }),
      ],
    }),
    'www.githubstatus.com/incidents': [incident(), incident({ id: 'i0', name: 'Slow pushes', status: 'resolved', started_at: ago(300), resolved_at: ago(210) })],
  })
  const blocks = await settled('service', { id: 'github' })
  assert.deepEqual(blocks.find(({ title }) => title === 'Affected').items, [{ label: 'Runners · Large', value: 'Partly down', tone: 'danger' }])
  assert.deepEqual(blocks.find(({ id }) => id === 'planned').rows.map(({ id }) => id), ['soon'])
  const [past] = blocks.find(({ id }) => id === 'recent').rows
  assert.deepEqual([past.id, past.title], ['i0', 'Slow pushes'])
  assert.match(past.subtitle, /1 h 30 min$/)
  const one = textOf(await settled('incident', { service: 'github', id: 'i0' }, 'zh-CN'))
  assert.match(one, /已解决/)
  assert.match(one, /We are looking into it/)
  assert.match(textOf(await settled('incident', { service: 'github', id: 'nothing' })), /no longer on the status page/)
})

test('an agent gets the state of one or of all', async () => {
  const { plugin } = status({
    'status.npmjs.org': page({ indicator: 'major', incidents: [incident()] }),
    'www.githubstatus.com/incidents': [
      incident({ id: 'x', name: 'Yesterday', status: 'resolved', started_at: ago(1500), resolved_at: ago(1440) }),
      incident({ id: 'y', name: 'Long ago', status: 'resolved', started_at: ago(15000), resolved_at: ago(14400) }),
    ],
    'status.sentry.io': new Error('No route'),
  })
  const ask = async (input) => JSON.parse(JSON.stringify(await plugin.exports.service_status(input, {})))
  const all = await ask({})
  assert.deepEqual(all.problems.map(({ service, state }) => [service, state]), [['npm', 'serious problem']])
  assert.deepEqual([all.not_read, all.operational.length], [['Sentry'], 16])
  const github = await ask({ service: 'GitHub Actions' })
  assert.deepEqual([github.service, github.state], ['GitHub', 'operational'])
  assert.deepEqual(github.ended_in_the_last_3_days.map(({ title }) => title), ['Yesterday'])
  for (const [asked, name] of [['anthropic', 'Claude'], ['registry.npmjs.org', 'npm'], ['Docker Hub', 'Docker']]) assert.equal((await ask({ service: asked })).service, name)
  await assert.rejects(ask({ service: 'Example' }), /not known here.*Claude/)
  await assert.rejects(ask({ service: 'sentry' }), /could not be read/)
})

test('an answer that is no status page counts as none', async () => {
  const { settled } = status({ 'www.githubstatus.com': { hello: 'world' }, 'status.claude.com': [1], 'status.openai.com': page({ indicator: 'surprise', components: [null, { name: 7 }, { name: 'Odd', status: 'purple' }] }) })
  const rows = rowsOf(await settled())
  assert.deepEqual([rows.github.end, rows.claude.end], ['Could not be read', 'Could not be read'])
  assert.equal(rows.openai.badges[0].text, 'Minor problem')
})
