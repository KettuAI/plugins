import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const NOW = Date.UTC(2026, 11, 24, 12)
const day = (days) => new Date(NOW - days * 86_400_000).toISOString()

/** What the stand-in for OSV knows: by package and version, the ids; by id, the advisory. */
const HITS = { 'npm lodash 4.17.15': ['GHSA-aaaa', 'GHSA-bbbb'], 'npm qs 6.5.2': ['GHSA-cccc', 'CVE-LIKE-1'], 'npm evil 1.0.0': ['MAL-1'], 'PyPI jinja2 3.0.0': ['PYSEC-1', 'GHSA-dddd'], 'crates.io time 0.1.43': ['RUSTSEC-1'] }
const semver = (...events) => [{ type: 'SEMVER', events }]
const VULNS = {
  'GHSA-aaaa': { summary: 'Command injection', aliases: ['CVE-2021-1'], database_specific: { severity: 'HIGH' }, affected: [{ package: { ecosystem: 'npm', name: 'lodash' }, ranges: semver({ introduced: '0' }, { fixed: '4.17.21' }) }] },
  'GHSA-bbbb': { summary: 'Slow *pattern* (ReDoS) [x](y)', aliases: ['CVE-2020-2'], database_specific: { severity: 'MODERATE' }, affected: [{ package: { ecosystem: 'npm', name: 'lodash' }, ranges: semver({ introduced: '4.0.0' }, { fixed: '4.17.9' }, { introduced: '4.17.10' }, { fixed: '4.17.23' }, { introduced: '5.0.0' }, { fixed: '5.1.0' }) }] },
  'GHSA-cccc': { summary: 'Prototype pollution', severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H' }], aliases: ['CVE-2022-3'], affected: [{ package: { ecosystem: 'npm', name: 'qs' }, ranges: semver({ introduced: '0' }) }] },
  'CVE-LIKE-1': { summary: 'The same', aliases: ['CVE-2022-3'], affected: [{ package: { ecosystem: 'npm', name: 'qs' }, ranges: semver({ introduced: '0' }, { fixed: '6.5.3' }) }] },
  'MAL-1': { summary: 'Malicious code in evil (npm)', affected: [{ package: { ecosystem: 'npm', name: 'evil' }, versions: ['1.0.0'] }] },
  'PYSEC-1': { details: 'Escapes the sandbox.', aliases: ['CVE-2024-4', 'GHSA-dddd'], affected: [{ package: { ecosystem: 'PyPI', name: 'jinja2' }, ranges: [{ type: 'GIT', events: [{ introduced: '0' }, { fixed: 'abc' }] }, { type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '3.1.3' }] }] }] },
  'GHSA-dddd': { summary: 'Sandbox escape', aliases: ['CVE-2024-4'], database_specific: { severity: 'CRITICAL' }, affected: [{ package: { ecosystem: 'PyPI', name: 'Jinja2' }, ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '3.1.3' }] }] }] },
  'RUSTSEC-1': { summary: 'No longer maintained', affected: [{ package: { ecosystem: 'crates.io', name: 'time' }, database_specific: { informational: 'unmaintained' } }] },
}
/** What the stand-in for deps.dev knows: the versions of a package with their days, the latest last. */
const PACKAGES = { 'npm/lodash': { '1.0.0': 5000, '4.17.15': 2700, '4.17.23': 400, '5.0.0-beta.1': 20 }, 'npm/evil': { '1.0.0': 4 }, 'npm/express': { '4.17.1': 2700, '4.21.0': 100, '5.1.0': 1 }, 'npm/qs': { '6.5.2': 3000, '6.13.0': 200 }, 'pypi/jinja2': { '3.0.0': 2000, '3.1.6': 300 }, 'npm/@acme/ui': { '1.0.0': 1 } }

function answer({ method, url, body }) {
  const { host, pathname } = new URL(url)
  if (host === 'api.osv.dev') {
    if (method === 'POST') return { status: 200, body: { results: body.queries.map(({ package: { name, ecosystem }, version }) => ({ vulns: HITS[`${ecosystem} ${name} ${version}`]?.map((id) => ({ id, modified: '2026-01-01' })) })) } }
    const id = pathname.split('/').pop()
    return { status: 200, body: { id, ...VULNS[id] } }
  }
  const [, system, name, version] = /^\/v3\/systems\/([^/]+)\/packages\/([^/]+)(?:\/versions\/(.+))?$/.exec(pathname)
  const versions = PACKAGES[`${system}/${decodeURIComponent(name)}`]
  if (!versions) return { status: 404, body: 'package not found' }
  if (version) return { status: 200, body: { licenses: ['MIT'], links: [{ label: 'SOURCE_REPO', url: `git+https://github.com/x/${name}.git` }] } }
  const list = Object.entries(versions)
  return { status: 200, body: { versions: list.map(([number, days], at) => ({ versionKey: { version: number }, publishedAt: day(days), isDefault: at === list.length - 1, isDeprecated: number === '6.5.2' })) } }
}

/** A package-lock.json of express, with lodash in a version of one's own. */
const lockOf = (lodash, more = {}, asked = { express: '^4', lodash }) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { dependencies: asked }, 'node_modules/express': { version: '4.17.1', resolved: 'https://registry.npmjs.org/express/-/express-4.17.1.tgz', dependencies: { 'body-parser': '1' } },
      'node_modules/body-parser': { version: '1.19.0', dependencies: { qs: '6' } }, 'node_modules/body-parser/node_modules/qs': { version: '6.5.2' }, 'node_modules/qs': { version: '6.13.0' }, 'node_modules/lodash': { version: lodash }, ...more,
    },
  })
const status = (more = {}) => ({ branch: 'fix', commit: 'c2', folder: '', base: { name: 'main', ahead: 0, behind: 0 }, upstream: null, ...more })
const context = { session: { id: 's1' } }
const open = (files, options = {}) => load('dependency-check', { now: NOW, fetch: answer, sessions: [{ id: 's1', projectKey: 'app' }], files: { sessions: { s1: files } }, git: { 'git.status': () => null }, ...options })
const page = (plugin, view = 'dependencies', params = {}, locale = 'en') => plugin.hook('view.data', { view, params, locale, context })
const rows = ({ blocks }, id) => blocks.find((block) => block.id === id)?.rows.map((row) => [row.title, row.subtitle, ...(row.badges ?? []).map((badge) => badge.text)])
const report = (plugin) => plugin.exports.check_dependencies({}, { session: 's1' })

test('lists what is vulnerable, the version that has no flaw, and what needs it', async () => {
  const plugin = await open({ 'package-lock.json': lockOf('4.17.15'), 'test/fixtures/package-lock.json': lockOf('4.0.0'), 'package.json': '{}' })
  const view = await page(plugin)
  assert.deepEqual(rows(view, 'bad'), [
    ['lodash 4.17.15', 'Fixed in 4.17.23\nCommand injection, and 1 more', 'High'],
    // Two databases have the same flaw; one of them knows the fix, the other how bad it is.
    ['qs 6.5.2', 'Fixed in 6.5.3 · through express › body-parser\nPrototype pollution', 'High'],
  ])
  assert.deepEqual(view.blocks[0].items.map((item) => [item.value, item.note]), [[5, '2 asked for'], [2, '2 serious']])
  // Nothing but names and versions went out, and only to the two services.
  assert.deepEqual([...new Set(plugin.requests.map((request) => new URL(request.url).host))], ['api.osv.dev'])
  // It is kept while the lock file stays the same.
  const before = plugin.requests.length
  await page(plugin)
  assert.equal(plugin.requests.length, before)
  const about = await page(plugin, 'package', { id: 'npm:lodash@4.17.15' }, 'zh-CN')
  assert.ok(about.blocks.some((block) => block.text?.includes('Slow \\*pattern\\* (ReDoS) &#91;x&#93;(y)') && block.text.includes('osv.dev/vulnerability/GHSA-bbbb')))
  assert.equal(about.blocks.find((block) => block.type === 'fields').items.find((item) => item.label === '最新').value, '4.17.23')
})

test('shows the packages a branch brought first, and what speaks against them', async () => {
  const added = { 'node_modules/evil': { version: '1.0.0' }, 'node_modules/made-up': { version: '2.0.0' }, 'node_modules/@acme/ui': { version: '1.0.0' }, 'node_modules/ours': { version: '1.0.0', resolved: 'https://npm.acme.dev/ours.tgz' } }
  const asked = { express: '^4', lodash: '4', evil: '1', 'made-up': '2', '@acme/ui': '1', ours: '1' }
  const git = {
    'git.status': () => status({ base: { name: 'main', ahead: 2, behind: 0 } }),
    'git.log': () => ({ commits: [{ commit: 'c2', parents: ['c1'] }, { commit: 'c1', parents: ['c0'] }, { commit: 'c0', parents: [] }], nextCursor: null }),
    'git.changes': ({ commit }) => ({ files: commit === 'c1' ? [{ path: 'package-lock.json', oldPath: null, status: 'modified' }] : [], nextCursor: null }),
    'git.diff': ({ commit }) => ({ before: commit === 'c1' ? lockOf('4.0.0') : null, after: null, tooLarge: false, binary: false, patch: null }),
  }
  const plugin = await open({ 'package-lock.json': lockOf('4.17.15', added, asked) }, { git, settings: { private: '@acme/*' } })
  await plugin.emit('session.turnEnded', { session: { id: 's1' }, status: 'end_turn' })
  assert.deepEqual([plugin.items.get('new-packages/s1').text, plugin.items.get('new-packages/s1').tone], ['3 new to check', 'danger'])
  assert.deepEqual(rows(await page(plugin), 'fresh'), [
    ['evil 1.0.0', 'MIT · First published Dec 2026', 'Known malware', 'New package'],
    ['lodash 4.17.15', 'Before 4.0.0 · MIT · First published Apr 2013', '2 vulnerabilities'],
    ['made-up 2.0.0', '', 'Not found'],
    ['@acme/ui 1.0.0', '', 'Not looked up'],
    ['ours 1.0.0', '', 'Not looked up'],
  ])
  assert.ok(!plugin.requests.some((request) => /acme|ours/.test(`${request.url} ${JSON.stringify(request.body)}`)))
  assert.match(await report(plugin), /lodash 4\.17\.15 instead of 4\.0\.0: 2 vulnerabilities/)
  // What it found goes into the message, for an agent to fix.
  const { insert } = await plugin.hook('slot.run', { slot: 'menu.item', id: 'fix', in: 'composer', locale: 'en', session: { id: 's1' } })
  assert.match(insert, /- evil 1\.0\.0 \(npm\): Known malware/)
  assert.match(insert, /- lodash 4\.17\.15 \(npm\): High, CVE-2021-1, CVE-2020-2; Fixed in 4\.17\.23/)
})

test('compares a lock file that is too large for Git to give', async () => {
  const change = (diff) => ({ 'git.status': () => status(), 'git.changes': () => ({ files: [{ path: 'package-lock.json', oldPath: null }, { path: 'package.json', oldPath: null }], nextCursor: null }), 'git.diff': ({ path }) => (path === 'package.json' ? { before: '{"dependencies":{"lodash":"4"}}', after: '' } : { before: null, after: null, binary: false, tooLarge: true, ...diff }) })
  const text = JSON.stringify(JSON.parse(lockOf('4.17.15')), null, 1)
  const at = text.split('\n').findIndex((line) => line.includes('"version": "4.17.15"'))
  const patch = `--- a\n+++ b\n@@ -${at + 1},1 +${at + 1},1 @@\n-   "version": "4.0.0"\n+   "version": "4.17.15"\n`
  const files = { 'package-lock.json': text, 'package.json': '{"dependencies":{"lodash":"4","express":"^4"}}' }
  assert.match(await report(await open(files, { git: change({ patch }) })), /change \(1\):\n- lodash 4\.17\.15 instead of 4\.0\.0/)
  assert.match(await report(await open(files, { git: change({ patch: null }) })), /change \(1\):\n- express 4\.17\.1$/m)
})

test('looks for newer versions of what the project asks for', async () => {
  const plugin = await open({ 'package-lock.json': lockOf('4.17.15') })
  await page(plugin)
  await plugin.hook('view.action', { view: 'dependencies', action: 'newer', params: {}, locale: 'en', context })
  const table = (await page(plugin)).blocks.find((block) => block.id === 'newer')
  // A beta is not the latest version, whatever the registry says.
  assert.deepEqual(table.rows.map(({ cells }) => [cells.name.value, cells.used, cells.latest, cells.step.value]), [['express', '4.17.1', '5.1.0', 'Major'], ['lodash', '4.17.15', '4.17.23', 'Patch']])
})

test('answers an agent that asks before it installs', async () => {
  const plugin = await open({}, { settings: { private: '@acme/*' } })
  const answer = await plugin.exports.check_packages({ registry: 'npm', packages: 'lodash@4.17.15 made-up, evil @acme/secret express@9.9.9,express@latest' })
  assert.match(answer, /^lodash 4\.17\.15: .*licence MIT, latest 4\.17\.23\n {2}- high vulnerability CVE-2021-1: Command injection \(fixed in 4\.17\.21\)/)
  assert.match(answer, /^made-up: NOT FOUND on npm/m)
  assert.match(answer, /^evil 1\.0\.0: .*\n {2}- The package is less than a month old.*\n {2}- KNOWN MALWARE MAL-1/m)
  assert.match(answer, /^@acme\/secret: not looked up/m)
  assert.match(answer, /^express 9\.9\.9: this version is not known/m)
  assert.match(answer, /^express 5\.1\.0: .*\n {2}- This version is less than three days old/m)
  assert.ok(!plugin.requests.some((request) => /acme/.test(request.url)))
  assert.match(await plugin.exports.check_packages({ registry: 'pypi', packages: 'Jinja2 == 3.0.0' }), /critical vulnerability CVE-2024-4: Sandbox escape \(fixed in 3\.1\.3\)/)
  await assert.rejects(plugin.exports.check_packages({ registry: 'toString', packages: 'x' }), /registries/)
})

test('says when a service cannot be reached and keeps what it has', async () => {
  const plugin = await open({ 'package-lock.json': lockOf('4.17.15') }, { fetch: () => ({ status: 503, body: 'busy' }) })
  const { blocks } = await page(plugin)
  assert.match(blocks[0].text, /api\.osv\.dev answered 503/)
  assert.ok(!blocks.some((block) => block.tone === 'success'))
  // A view asks again after each check, which must not begin the next one, until a while has passed.
  const before = plugin.requests.length
  await page(plugin)
  assert.equal(plugin.requests.length, before)
  await plugin.advance(61_000)
  // What is known shows at once, and the new check runs behind it.
  assert.equal((await page(plugin)).blocks[0].type, 'progress')
  await new Promise((done) => setTimeout(done, 20))
  assert.ok(plugin.requests.length > before)
  const none = await open({ 'readme.md': '' })
  for (let times = 0; times < 2; times++) assert.deepEqual((await page(none)).blocks.map((block) => block.title), ['No lock file in this project'])
})

/** For each kind of lock file: the file, what is beside it, and what is read as `name version`, with * for what the project asks for and > for what it needs. */
const LOCKS = {
  'pnpm-lock.yaml': [`lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      '@babel/core':
        specifier: ^7
        version: 7.24.0(supports-color@8.1.1)
      own:
        specifier: workspace:*
        version: link:../own
  packages/a:
    devDependencies:
      wide:
        specifier: npm:string-width@^4
        version: string-width@4.2.3

packages:

  '@babel/core@7.24.0':
    resolution: {integrity: sha512-x}
    peerDependencies:
      supports-color: '*'

  string-width@4.2.3:
    resolution: {integrity: sha512-x}

  supports-color@8.1.1:
    resolution: {tarball: https://npm.acme.dev/x.tgz}

  is-odd@https://codeload.github.com/x/y/tar.gz/abc:
    resolution: {tarball: https://codeload.github.com/x/y/tar.gz/abc}
    version: 1.0.0

snapshots:

  '@babel/core@7.24.0(supports-color@8.1.1)':
    dependencies:
      supports-color: 8.1.1
    transitivePeerDependencies:
      - x

  string-width@4.2.3: {}

  supports-color@8.1.1: {}
`, {}, ['*@babel/core 7.24.0 > supports-color', '*string-width 4.2.3', 'supports-color 8.1.1 (npm.acme.dev)']],
  'old/pnpm-lock.yaml': [`lockfileVersion: 5.4
specifiers:
  foo: ^1
dependencies:
  foo: 1.0.0_bar@2.0.0
packages:
  /@s/bar/2.0.0:
    resolution: {integrity: x}
    dev: false
  /foo/1.0.0_bar@2.0.0:
    resolution: {integrity: x}
    dependencies:
      '@s/bar': 2.0.0
`, {}, ['*foo 1.0.0 > @s/bar', '@s/bar 2.0.0']],
  'yarn.lock': [`# yarn lockfile v1


"@s/a@^1.0.0", "@s/a@^1.2.0":
  version "1.2.3"
  resolved "https://registry.yarnpkg.com/@s/a/-/a-1.2.3.tgz#x"
  dependencies:
    b "^2.0.0"

b@^2.0.0:
  version "2.0.1"
  resolved "https://registry.npmmirror.com/b/-/b-2.0.1.tgz#x"

"evil@link:./scripts/evil":
  version "1.0.0"
`, { 'package.json': '{"dependencies":{"@s/a":"^1.2.0","evil":"link:./scripts/evil"}}' }, ['*@s/a 1.2.3 > b', 'b 2.0.1']],
  'berry/yarn.lock': [`__metadata:
  version: 8

"a@npm:^1.0.0":
  version: 1.0.1
  resolution: "a@npm:1.0.1"
  dependencies:
    b: "npm:^2.0.0"
  languageName: node

"b@npm:^2.0.0":
  version: 2.0.0
  resolution: "b@npm:2.0.0"

"root@workspace:.":
  version: 0.0.0-use.local
  resolution: "root@workspace:."
  dependencies:
    a: "npm:^1.0.0"
`, {}, ['*a 1.0.1 > b', 'b 2.0.0']],
  'bun.lock': ['{"lockfileVersion":1,"workspaces":{"":{"dependencies":{"a":"1",},},},"packages":{"a":["a@1.0.0","",{"dependencies":{"@s/b":"1",}},"sha512-x"],"@s/b":["@s/b@2.0.0","",{},"x"],"a/@s/b":["@s/b@1.0.0","",{},"x"],}}', {}, ['*a 1.0.0 > @s/b', '@s/b 2.0.0', '@s/b 1.0.0']],
  'uv.lock': [`version = 1

[[package]]
name = "app"
version = "0.1.0"
source = { virtual = "." }
dependencies = [
    { name = "flask", extra = ["async"] },
]

[package.dev-dependencies]
dev = [
    { name = "ruff" },
]

[[package]]
name = "flask"
version = "3.0.0"
source = { registry = "https://pypi.tuna.tsinghua.edu.cn/simple" }
dependencies = [
    { name = "jinja2", marker = "x == 'y'" },
]

[[package]]
name = "jinja2"
version = "3.0.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "ruff"
version = "0.6.0"
source = { registry = "https://pypi.acme.dev/simple" }
`, {}, ['*flask 3.0.0 > jinja2', 'jinja2 3.0.0', '*ruff 0.6.0 (pypi.acme.dev)']],
  'poetry.lock': [`[[package]]
name = "Flask"
version = "3.0.0"
[package.dependencies]
Jinja2 = ">=3"

[[package]]
name = "jinja2"
version = "3.0.0"

[metadata]
lock-version = "2.0"
`, { 'pyproject.toml': '[tool.poetry.dependencies]\npython = "^3.11"\nflask = "^3"\n' }, ['*flask 3.0.0 > jinja2', 'jinja2 3.0.0']],
  'requirements.txt': ['flask==3.0.0 \\\n    --hash=sha256:x\n    # via -r requirements.in\njinja2==3.0.0 ; python_version > "3"\n    # via flask\nloose>=1\n', {}, ['*flask 3.0.0 > jinja2', 'jinja2 3.0.0']],
  'Cargo.lock': [`[[package]]
name = "app"
version = "0.1.0"
dependencies = [
 "time 0.1.43",
]

[[package]]
name = "libc"
version = "0.2.1"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "time"
version = "0.1.43"
source = "registry+https://github.com/rust-lang/crates.io-index"
dependencies = [
 "libc",
]

[[package]]
name = "time"
version = "0.3.0"
source = "git+https://github.com/x/time#abc"
`, {}, ['*time 0.1.43 > libc', 'libc 0.2.1']],
  'go.mod': ['module x\n\ngo 1.22\n\nrequire github.com/a/b v1.2.3\n\nrequire (\n\tgolang.org/x/net v0.1.0 // indirect\n\tgithub.com/old/c v1.0.0\n\tgithub.com/local/d v1.0.0\n)\n\nreplace (\n\tgithub.com/old/c => github.com/new/c v2.0.0\n\tgithub.com/local/d => ../d\n)\n', {}, ['*github.com/a/b 1.2.3', '*github.com/new/c 2.0.0', 'golang.org/x/net 0.1.0']],
  'Gemfile.lock': ['PATH\n  remote: .\n  specs:\n    own (1.0)\n      rack (>= 2)\n\nGEM\n  remote: https://rubygems.org/\n  specs:\n    nokogiri (1.16.0-x86_64-linux)\n      racc (~> 1.4)\n    racc (1.8.0)\n    rack (3.0.0)\n\nPLATFORMS\n  ruby\n\nDEPENDENCIES\n  nokogiri (~> 1)\n  own!\n', {}, ['*nokogiri 1.16.0 > racc', '*rack 3.0.0', 'racc 1.8.0']],
  'composer.lock': ['{"packages":[{"name":"Laravel/framework","version":"v8.0.0","require":{"php":"^8","monolog/monolog":"^2"},"notification-url":"https://packagist.org/downloads/"},{"name":"monolog/monolog","version":"2.0.0"}],"packages-dev":[]}', { 'composer.json': '{"require":{"laravel/framework":"^8"}}' }, ['*laravel/framework 8.0.0 > monolog/monolog', 'monolog/monolog 2.0.0']],
  'packages.lock.json': ['{"version":1,"dependencies":{"net8.0":{"A":{"type":"Direct","resolved":"1.0.0","dependencies":{"B":"1"}},"B":{"type":"Transitive","resolved":"1.1.0"},"mine":{"type":"Project"}}}}', {}, ['*A 1.0.0 > B', 'B 1.1.0']],
  'pubspec.lock': ['packages:\n  http:\n    dependency: "direct main"\n    description:\n      name: http\n      url: "https://pub.dev"\n    source: hosted\n    version: "0.12.0"\n  meta:\n    dependency: transitive\n    description:\n      url: "https://pub.dev"\n    source: hosted\n    version: "1.0.0"\n  flutter:\n    dependency: "direct main"\n    source: sdk\n    version: "0.0.0"\n', {}, ['*http 0.12.0', 'meta 1.0.0']],
  'gradle.lockfile': ['# comment\norg.x:core:2.14.0=compileClasspath,runtimeClasspath\nempty=annotationProcessor\n', {}, ['org.x:core 2.14.0']],
}
test('reads the lock files of every package manager', async () => {
  for (const [path, [text, beside, expected]] of Object.entries(LOCKS)) {
    // Everything is vulnerable here, so that the page names each package and the way to it.
    const all = ({ method, url, body }) => (new URL(url).host !== 'api.osv.dev' ? { status: 404, body: '' } : method === 'POST' ? { status: 200, body: { results: body.queries.map(() => ({ vulns: [{ id: 'X-1', modified: '1' }] })) } } : { status: 200, body: { id: 'X-1', summary: 'x' } })
    const plugin = await open({ [path]: text, ...beside }, { fetch: all, settings: { others: true } })
    const { blocks } = await page(plugin)
    const found = blocks.find((block) => block.id === 'bad')?.rows ?? []
    const way = Object.fromEntries(found.map((row) => [row.title, row.subtitle.split('\n')[0]]))
    const names = expected.map((line) => line.replace(/^\*| >.*| \(.*/g, ''))
    assert.deepEqual(Object.keys(way).sort(), [...names].sort(), path)
    assert.deepEqual([blocks[0].items[0].value, blocks[0].items[0].note], [expected.length, ...[expected.filter((line) => line.startsWith('*')).length].map((count) => (count ? `${count} asked for` : undefined))], path)
    for (const line of expected) {
      const [, name, need] = /^\*?(\S+ \S+)(?: > (\S+))?/.exec(line)
      if (need && need !== '@s/b') assert.ok(way[expected.find((one) => one.startsWith(`${need} `)).replace(/ \(.*/, '')].endsWith(`through ${name.split(' ')[0]}`), `${path}: ${need} through ${name}`)
    }
    // A registry that is not public is told apart, and left out without the user's word.
    const others = expected.filter((line) => line.includes('('))
    const careful = await open({ [path]: text, ...beside }, { fetch: all })
    assert.equal((await page(careful)).blocks.find((block) => block.id === 'bad')?.rows.length ?? 0, expected.length - others.length, path)
  }
})
