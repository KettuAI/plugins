import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

// The page loads this file as it is, so its functions are taken from it in the same way.
const source = readFileSync(new URL('../toolbox/sh.kettu/ui/main.js', import.meta.url), 'utf8')
const { TOOLS, compare, defaults, detect, hexOf, toolOf } = new Function(`${source}\nreturn { TOOLS, compare, defaults, detect, hexOf, toolOf }`)()

const NOW = Date.UTC(2026, 11, 24, 8)
const env = { say: (en) => en, now: NOW, random: (count) => [...randomBytes(count)] }
const run = (id, values = {}) => toolOf(id).run({ ...defaults(toolOf(id)), ...values }, env)
const text = (id, values) => run(id, values).filter(({ kind }) => kind === 'text').map(({ value }) => value)
const rows = (id, values) => Object.fromEntries(run(id, values).flatMap((section) => section.rows ?? []).map(({ label, value }) => [label, value]))

test('every tool works on its own example, in both languages', () => {
  for (const { id, sample, title } of TOOLS) {
    assert.ok(title.en && title.zh, id)
    for (const say of [(en) => en, (_en, zh) => zh]) assert.ok(toolOf(id).run({ ...defaults(toolOf(id)), ...sample }, { ...env, say }).length > 0, id)
  }
})

test('the hashes are those of the real ones, around the ends of their blocks too', () => {
  for (const size of [0, 1, 55, 56, 63, 64, 111, 112, 127, 128, 1000]) {
    const input = randomBytes(size).toString('base64').slice(0, size)
    const key = randomBytes(size).toString('hex')
    const [plain, keyed] = [rows('hash', { text: input }), rows('hash', { text: input, key: key || 'k' })]
    for (const name of ['MD5', 'SHA-1', 'SHA-256', 'SHA-512']) {
      const id = name.replace('-', '').toLowerCase()
      assert.equal(plain[name], createHash(id).update(input).digest('hex'), `${name} of ${size}`)
      assert.equal(keyed[`HMAC-${name}`], createHmac(id, key || 'k').update(input).digest('hex'), `HMAC-${name} of ${size}`)
    }
  }
  assert.equal(rows('hash', { text: '你好 😀', as: 'base64' })['SHA-256'], createHash('sha256').update('你好 😀').digest('base64'))
})

test('JSON keeps its numbers, and says where it is broken', () => {
  assert.deepEqual(text('json', { text: '{"b":1.50,"a":[12345678901234567890,{}]}', sort: '1', to: 'line' }), ['{"a":[12345678901234567890,{}],"b":1.50}'])
  const [note, { value }] = run('json', { text: "{ // why\n a: 'it\\'s', \"b\": [True, None,], }", to: 'line' })
  assert.deepEqual([note.kind, value], ['note', '{"a":"it\'s","b":[true,null]}'])
  assert.throws(() => run('json', { text: '{\n  "a": 1\n  "b": 2\n}' }), /^Error: Line 3, column 3: a comma or } is missing\n {2}"b": 2\n {2}\^$/)
  for (const broken of ['{"a":1', '[1,,2]', '{"a"}', '[01]', '"a', '{"a":1} x', '', '[1 2]', '/* a']) assert.throws(() => run('json', { text: broken }), /Line \d+, column \d+/, broken)
  assert.throws(() => run('json', { text: '['.repeat(5000) }), /levels deep/)
  assert.deepEqual(text('json', { text: '{"a":1}\n{"a":2}\n', to: 'line' }), ['{"a":1}\n{"a":2}'])
  assert.deepEqual(text('json', { text: JSON.stringify('{"a":1}'), to: 'line' }), ['{"a":1}', '{"a":1}'])
})

test('JSON as YAML, TypeScript and CSV', () => {
  const input = '{"users":[{"id":1,"name":"on","tags":[]},{"id":2,"name":null,"more":{"a b":"x: 1"}}]}'
  assert.deepEqual(text('json', { text: input, to: 'yaml' }), ['users:\n  - id: 1\n    name: "on"\n    tags: []\n  - id: 2\n    name: null\n    more:\n      a b: "x: 1"'])
  assert.deepEqual(text('json', { text: input, to: 'ts' }), ['interface Root {\n  users: User[]\n}\n\ninterface User {\n  id: number\n  name: string | null\n  tags?: unknown[]\n  more?: More\n}\n\ninterface More {\n  "a b": string\n}'])
  assert.deepEqual(text('json', { text: '[{"a":"x,\\"y\\"","b":null},{"c":[1]}]', to: 'csv' }), ['a,b,c\n"x,""y""",,\n,,[1]'])
  assert.throws(() => run('json', { text: '[1]', to: 'csv' }), /list of objects/)
})

test('encodings go there and back', () => {
  const input = 'Ü & <b>"x"</b> 😀 +'
  const encoded = Object.fromEntries(run('encode', { text: input, way: 'encode' }).map(({ label, value }) => [label, value]))
  assert.equal(encoded.Base64, Buffer.from(input).toString('base64'))
  assert.equal(encoded['Base64 for addresses'], Buffer.from(input).toString('base64url'))
  for (const [label, value] of Object.entries(encoded)) {
    if (label !== 'JSON text') assert.ok(text('encode', { text: value }).includes(input), label)
  }
  assert.match(run('encode', { text: Buffer.alloc(33, 0xfb).toString('base64') })[0].text, /33 B of data/)
  assert.equal(run('encode', { text: 'plain' })[0].kind, 'note')
})

test('times are read as seconds, milliseconds, microseconds, nanoseconds and dates', () => {
  const at = Date.UTC(2026, 0, 1, 0, 0, 0)
  for (const written of ['1767225600', '1767225600000', '1767225600000000', '1767225600000000000', '2026-01-01T00:00:00Z', '2026-01-01 05:30:00+05:30', 'Thu, 01 Jan 2026 00:00:00 GMT']) assert.equal(rows('time', { text: written })['Unix milliseconds'], String(at), written)
  assert.equal(rows('time', { text: '1767225600', zone: 'America/New_York' })['America/New York'], '2025-12-31 19:00:00')
  assert.equal(rows('time', { text: '2026-01-01 08:30' })['Unix milliseconds'], String(new Date(2026, 0, 1, 8, 30).getTime()))
  for (const wrong of ['2026-02-30', '2026-13-01', 'version 1.2.3', 'soon']) assert.throws(() => run('time', { text: wrong }), /no timestamp/, wrong)
  assert.equal(rows('time', { text: '1767225600\n1767229200' })['From the first to the last'], '1 hour')
})

test('cron finds the next times', () => {
  const next = (schedule) => run('cron', { text: schedule })[0].rows?.map(({ value }) => value) ?? []
  assert.ok(next('30 9 * * mon-fri').every((value) => /09:30:00$/.test(value) && ![0, 6].includes(new Date(value.replace(' ', 'T')).getDay())))
  assert.ok(next('0 0 29 2 *')[0].startsWith('2028-02-29'))
  assert.deepEqual(next('0 0 30 2 *'), [])
  // A day of the month and a weekday: either is enough. Sunday is 0 and 7.
  assert.ok(next('0 12 1 * 7').every((value) => value.slice(8, 10) === '01' || new Date(value.replace(' ', 'T')).getDay() === 0))
  for (const wrong of ['* * * *', '60 * * * *', '* * * foo *', '5-1 * * * *', '*/0 * * * *']) assert.throws(() => run('cron', { text: wrong }), Error, wrong)
})

test('a comparison leads from one text to the other', () => {
  for (let i = 0; i < 200; i++) {
    const [one, two] = [0, 1].map(() => Array.from(randomBytes(i % 23), (byte) => 'abcd'[byte % 4]))
    const changes = compare(one, two, (line) => line)
    assert.deepEqual(changes.filter(({ type }) => type !== 'add').map(({ text }) => text), one)
    assert.deepEqual(changes.filter(({ type }) => type !== 'remove').map(({ text }) => text), two)
  }
  assert.equal(run('diff', { text: '{"a":1,"b":2}', other: '{ "b": 2, "a": 1 }', json: '1' })[0].text, 'Both are the same.')
  assert.equal(run('diff', { text: 'a  b\n', other: ' a b', blanks: '1' })[0].text, 'Both are the same.')
  const [{ label, parts }] = run('diff', toolOf('diff').sample)
  assert.equal(label, '1 line removed, 2 added')
  assert.deepEqual(parts.filter(({ mark }) => mark).map(({ text }) => text), ['- ', '3000', '+ ', '8080', '+ ', 'retries: 3'])
  // Two long texts with nothing in common take no longer than any others.
  assert.match(run('diff', { text: 'x\n'.repeat(150_000), other: 'y\n'.repeat(150_000) })[0].label, /^150000 lines removed/)
})

test('an expression shows its matches, also empty ones', () => {
  const [{ parts }, replaced, matches] = run('regex', toolOf('regex').sample)
  assert.deepEqual(parts.filter(({ mark }) => mark).map(({ text }) => text), ['ann@example.com', 'bob.lee@example.org'])
  assert.equal(replaced.value, 'Ask ann at example.com or bob.lee at example.org.')
  assert.equal(matches.rows[0].note, 'at 4 · user = ann · host = example.com')
  assert.equal(run('regex', { pattern: 'x*', text: 'axxb' })[0].label, '4 matches')
  assert.throws(() => run('regex', { pattern: '(', text: 'x' }), /Unterminated group/)
})

test('identifiers are of their kind and hold their time', () => {
  const made = (kind, more) => text('id', { kind, count: '20', ...more })[0].split('\n')
  assert.ok(made('v4').every((id) => /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(id)))
  assert.equal(new Set(made('nano')).size, 20)
  for (const kind of ['v7', 'ulid']) {
    const { note, value } = run('id', { one: made(kind)[0] })[0].rows[1]
    assert.deepEqual([note, new Date(value.replace(' ', 'T')).getTime()], ['now', NOW], kind)
  }
  assert.ok(made('password', { length: '8' }).every((word) => word.length === 8 && /[a-z]/.test(word) && /[A-Z]/.test(word) && /\d/.test(word) && /[^\w]|_/.test(word)))
})

test('colors, numbers, addresses and names', () => {
  for (const written of ['#f97316', 'rgb(249, 115, 22)', 'rgb(249 115 22 / 100%)']) assert.equal(rows('color', { text: written }).HSL, 'hsl(25 95% 53%)', written)
  for (let i = 0; i < 100; i++) {
    const color = `#${hexOf([...randomBytes(3)])}`
    const back = rows('color', { text: rows('color', { text: color }).RGB }).HEX
    assert.equal(back, color)
  }
  assert.equal(rows('color', { text: '#ffffff' })['On black'], '21.00 : 1')
  assert.deepEqual([rows('number', { text: '0xffffffffffffffff' }).Decimal, rows('number', { text: '0xffffffffffffffff' })['Signed, 64 bits'], rows('number', { text: '-1,234' }).Hexadecimal], ['18446744073709551615', '-1', '-0x4d2'])
  assert.throws(() => run('number', { text: '1.5' }), /no whole number/)
  const parts = rows('url', { text: 'https://ann@[::1]:8443/caf%C3%A9+x?q=red+shoes&broken=%E0%A4%A#top' })
  assert.deepEqual([parts.Host, parts.Port, parts.Path, parts.q, parts.broken, parts.Fragment], ['[::1]', '8443', '/café+x', 'red shoes', '%E0%A4%A', 'top'])
  assert.deepEqual(Object.values(rows('text', { text: 'parseHTTPResponse v2' })).slice(0, 5), ['parseHttpResponseV2', 'ParseHttpResponseV2', 'parse_http_response_v2', 'parse-http-response-v2', 'PARSE_HTTP_RESPONSE_V2'])
})

test('a token is read, and never called valid', () => {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const token = (body) => `Bearer ${part({ alg: 'HS256' })}.${part(body)}.c2ln`
  assert.match(run('jwt', { text: token({ exp: NOW / 1000 - 60 }) })[0].text, /^It expired 1 minute ago\. The signature is not checked/)
  assert.match(run('jwt', { text: token({ nbf: NOW / 1000 + 60 }) })[0].text, /^It is valid in 1 minute/)
  assert.deepEqual(text('jwt', { text: token({ sub: '你' }) }), ['{\n  "sub": "你"\n}', '{\n  "alg": "HS256"\n}'])
  assert.throws(() => run('jwt', { text: 'a.b.c' }), /three parts/)
})

test('what is pasted is recognized', () => {
  const first = (value) => detect(value)[0]?.tool
  const cases = { '1767225600': 'time', '2026-01-01': 'time', '123456': 'number', '0xff': 'number', '#ff8800': 'color', '{"a":1}': 'json', '[1,': 'json', 'https://a.b/c?d=%20': 'url', '*/5 * * * *': 'cron', 'S2V0dHUg4pyo': 'encode', 'a%20b': 'encode', '0190163d-8694-739b-aea5-966c26f8ad91': 'id', [toolOf('jwt').sample.text]: 'jwt', 'hello world': 'text', password: 'text', GitHub: 'text', '你好': 'text' }
  for (const [value, tool] of Object.entries(cases)) assert.equal(first(value), tool, value)
  assert.deepEqual(detect('  '), [])
})

test('Search and selected text open the page with it, and nothing typed is stored', async () => {
  const plugin = load('toolbox')
  const found = await plugin.hook('slot.search', { id: 'find', query: '0x1F600', locale: 'en' })
  assert.deepEqual([found.length, found[0].title], [1, '128512'])
  assert.deepEqual((await plugin.hook('slot.search', { id: 'find', query: '1234', locale: 'en' })), [], 'a plain number is no reason to answer')
  assert.equal((await plugin.hook('slot.search', { id: 'find', query: '正则', locale: 'zh-CN' }))[0].title, '正则表达式')
  const [time] = await plugin.hook('slot.search', { id: 'find', query: '1767225600', locale: 'en' })
  assert.deepEqual(await plugin.hook('slot.run', { slot: 'search.source', id: 'find', item: time.id, locale: 'en' }), { open: { view: 'toolbox' } })
  assert.equal(plugin.posted.at(-1).message.values.time.text, '1767225600')

  await plugin.hook('slot.run', { slot: 'message.action', id: 'selection', text: 'typed-secret', locale: 'en' })
  assert.deepEqual([plugin.posted.at(-1).message.tool, plugin.posted.at(-1).message.values.auto.text], ['auto', 'typed-secret'])
  await plugin.emit('ui.message', { view: 'toolbox', frame: 'f1', message: { type: 'keep', tool: 'json', values: { json: { text: '"typed-secret"', to: 'line' } } } })
  await plugin.emit('ui.message', { view: 'toolbox', frame: 'f1', message: { type: 'open' } })
  assert.deepEqual(plugin.posted.at(-1).message.values.json, { to: 'line', sort: '', text: '"typed-secret"' })
  const stored = JSON.stringify([...plugin.storage.entries()])
  assert.ok(stored.includes('"line"') && !stored.includes('typed-secret'))
})

test('has the same tools where the page cannot be shown', async () => {
  const plugin = load('toolbox')
  const view = () => plugin.hook('view.data', { view: 'simple', params: {}, locale: 'en' })
  const act = (action, values) => plugin.hook('view.action', { view: 'simple', action, params: {}, values, locale: 'en' })
  const names = (await view()).blocks.filter(({ type }) => type === 'buttons').flatMap(({ actions }) => actions.map(({ id }) => id))
  assert.deepEqual(names, ['auto', ...TOOLS.map(({ id }) => id).filter((id) => id !== 'regex')].map((id) => `tool-${id}`))
  for (const { id, sample, options } of TOOLS.filter(({ id }) => id !== 'regex')) {
    await act(`tool-${id}`)
    await act('run', { ...Object.fromEntries(options.map(({ key, value, choices, number }) => [key, choices ? value || 'none' : number ? Number(value) : value === '1'])), ...sample })
    assert.ok((await view()).blocks.some(({ type }) => type === 'code' || type === 'fields'), id)
  }
})
