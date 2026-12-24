import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'
import { compare, matches, parse, pathOf, position, pretty, rows, tables, within } from '../json-log-viewer/sh.kettu/ui/json.js'
import { LEVELS, fieldsOf, headOf, matching, readLog, timeOf } from '../json-log-viewer/sh.kettu/ui/log.js'
import { searchFor, split } from '../json-log-viewer/sh.kettu/ui/search.js'

const all = (tree) => new Uint8Array(tree.size).fill(1)
/** The rows of a tree as `path=value`. */
function shown(tree, open = all(tree), marks = null) {
  const { size, nodes } = rows(tree, open, marks)
  return Array.from({ length: size }, (_row, index) => `${pathOf(tree.steps(nodes[index]))}${tree.holds(nodes[index]) ? '' : `=${tree.value(nodes[index])}`}`)
}

test('reads JSON as it is written: long numbers, keys that are there twice, escapes and JSON5', () => {
  const tree = parse('{"id": 9007199254740993, "a": 1, "a": 2, "say": "\\u4f60\\n\\"x\\"", "list": [{"full name": 1.50}]}')
  assert.deepEqual(shown(tree), ['$.id=9007199254740993', '$.a=1', '$.a=2', '$.say=你\n"x"', '$.list', '$.list[0]', '$.list[0]["full name"]=1.50'])
  assert.equal(tree.mistake, null)
  assert.deepEqual(shown(parse("{// note\n a: 'it\\'s', /* b */ b: [.5, 0x1F, -Infinity,],}")), ["$.a=it's", '$.b', '$.b[0]=.5', '$.b[1]=0x1F', '$.b[2]=-Infinity'])
  const written = JSON.stringify({ a: [1, [], {}, { b: null }], c: 'é"' }, null, 2)
  assert.deepEqual(pretty(parse(written), 0), { text: written, whole: true })
})

test('shows what comes before a mistake, and where it is', () => {
  const cases = [
    ['{"a": 1 "b": 2}', 'comma', 1, 9, ['$.a=1']],
    ['{"a": [1, 2', 'end', 1, 12, ['$.a', '$.a[0]=1', '$.a[1]=2']],
    ['{\n  "a": 1,\n  "b": oops\n}', 'value', 3, 8, ['$.a=1']],
    ['{"a": "no end\n, "b": 1}', 'string', 1, 7, []],
    ['{"a" 1}', 'colon', 1, 6, []],
    ['{"a": 1} trailing', 'after', 1, 10, ['$.a=1']],
  ]
  for (const [text, what, line, column, left] of cases) {
    const tree = parse(text)
    assert.equal(tree.mistake?.what, what, text)
    assert.deepEqual(position(text, tree.mistake.at), { line, column }, text)
    assert.deepEqual(shown(tree), left, text)
  }
})

test('reads one value on each line, and several in a row, and keeps a bad line from the others', () => {
  const lines = parse('{"a":1}\r\n\nnot json\n{"b":\n"c"\n', true)
  assert.deepEqual(shown(lines), ['$[0]', '$[0].a=1', '$[1]=not json', '$[2]={"b":', '$[3]=c'])
  assert.equal(lines.broken, 2)
  assert.deepEqual(shown(parse('{"a": 1}\n{\n "a": 2}')), ['$[0]', '$[0].a=1', '$[1]', '$[1].a=2'])
})

test('takes deep and large JSON, and what only looks like it, in a moment', () => {
  const deep = parse('['.repeat(200_000))
  assert.equal(deep.size, 200_000)
  assert.equal(deep.mistake.what, 'end')
  const started = performance.now()
  for (const text of ["'".repeat(1), '"a\n', "'a\n", '/*\n', '{"a":"\\\n']) parse(text.repeat(100_000), true)
  assert.ok(performance.now() - started < 5000)
})

test('leaves what matches and what leads there', () => {
  const tree = parse('{"users":[{"name":"Ada","age":3},{"name":"Lin","age":4}],"total":2}')
  const search = searchFor('LIN', 'phrase')
  const marks = new Uint8Array(tree.size)
  for (let node = 1; node < tree.size; node += 1) {
    if (!matches(tree, node, search.test)) continue
    marks[node] |= 2
    for (let at = tree.parent[node]; at >= 0; at = tree.parent[at]) marks[at] |= 1
  }
  assert.deepEqual(shown(tree, new Uint8Array(tree.size), marks), ['$.users', '$.users[1]', '$.users[1].name=Lin'])
  assert.deepEqual(tables(tree).map((node) => pathOf(tree.steps(node))), ['$.users'])
  assert.equal(tree.find(['users', 1, 'name']), tree.child(tree.find(['users', 1]), 'name'))
  assert.equal(tree.find(['users', 7]), -1)
})

test('puts the cells of a table in order: numbers by size, what is missing last', () => {
  const tree = parse('[10, 9, "b", "a", null, -1]')
  const cells = [1, 2, 3, 4, 5, 6].sort((one, other) => compare(tree, one, other)).map((node) => tree.value(node))
  assert.deepEqual(cells, ['-1', '9', '10', 'a', 'b', 'null'])
})

test('finds the JSON a text holds', () => {
  assert.equal(within('{"a":{"b":1}}'), '{"a":{"b":1}}')
  assert.equal(within('2026-12-24 INFO [main] [17] answer: {"ok":true} in 3 ms'), '{"ok":true}')
  assert.equal(within('INFO [main] [17] nothing {here}'), null)
})

test('tells how serious a line is, in the ways programs write it', () => {
  const cases = {
    error: [
      '2026-12-24 10:00:01,123 ERROR [main] failed', '[2026-12-24T10:00:01Z] error: no', 'E1224 10:11:12.123456    1 server.go:12] boom', 'npm ERR! code 1', 'npm error code 1',
      '{"level":50,"time":1766570400123,"msg":"failed"}', '10.0.0.1 - - [24/Dec/2026:13:55:36 +0800] "GET /api HTTP/1.1" 502 1', "src/a.ts(3,5): error TS2322: Type 'x'", 'Traceback (most recent call last):', 'TypeError: x is not a function',
    ],
    warn: ['time="2026-12-24T10:00:00Z" level=warning msg="disk almost full"', '12-24 10:11:12.123  1234  5678 W ActivityManager: Slow', 'warning: unused variable'],
    info: ['INFO:root:hello', '[10:00:00] [Server thread/INFO]: Done', '10.0.0.1 - - [24/Dec/2026:13:55:36 +0800] "GET /?q=ERROR HTTP/1.1" 200 1'],
    debug: ['2026-12-24 10:00:00.000 [exec-1] DEBUG c.a.Service - x'],
    other: ['Dec 24 10:00:01 host sshd[1]: Accepted publickey'],
  }
  for (const [level, lines] of Object.entries(cases)) for (const line of lines) assert.equal(headOf(line)?.level, level, line)
  for (const line of ['no errors were found', 'The error handler was called', '    at com.acme.Main(Main.java:1)']) assert.equal(headOf(line), null, line)
})

test('keeps what belongs to an entry with it, and filters by whole entries', () => {
  const log = readLog(['10:00:01 INFO start', '10:00:02 ERROR no \x1b[31mconnection\x1b[0m', 'java.io.IOException: reset', '    at a.B(C.java:1)', '', '10:00:03 INFO ERROR page shown', ''].join('\r\n'))
  assert.deepEqual([log.entries, log.size, log.counts], [3, 6, [1, 0, 2, 0, 0]])
  const only = (levels, query, how = 'words') => {
    const { lines, size, entries } = matching(log, LEVELS.map((level) => levels.includes(level)), searchFor(query, how), query === '')
    return [entries, lines ? [...lines.subarray(0, size)] : null]
  }
  assert.deepEqual(only([], ''), [3, null])
  assert.deepEqual(only(['error'], ''), [1, [1, 2, 3, 4]])
  assert.deepEqual(only([], 'connection reset'), [1, [1, 2, 3, 4]])
  assert.deepEqual(only([], '"connection reset"'), [0, []])
  assert.deepEqual(only([], 'error -page'), [1, [1, 2, 3, 4]])
  assert.deepEqual(only(['info'], '^10.*page', 'pattern'), [1, [5]])
  const python = readLog('start\nTraceback (most recent call last):\n  File "a.py", line 1\nValueError: bad\ndone\n')
  assert.deepEqual([python.entries, python.whole(1)], [3, 'Traceback (most recent call last):\n  File "a.py", line 1\nValueError: bad'])
})

test('reads a log that is written as JSON', () => {
  const fields = fieldsOf('{"severity":"WARN","ts":"soon","message":"slow","ms":12,"req":{"id":1}}')
  assert.deepEqual(fields, { time: 'soon', level: 'warn', says: 'slow', rest: [['ms', '12'], ['req', '{"id":1}']] })
  assert.equal(fieldsOf('[1]'), null)
  const time = Date.UTC(2026, 11, 24)
  for (const value of [time / 1000, time, time * 1000, '2026-12-24T00:00:00Z', String(time)]) assert.equal(timeOf(value)?.getTime(), time, String(value))
  for (const value of [12, 404, '12', 'soon', 2 ** 53]) assert.equal(timeOf(value), null, String(value))
})

test('marks what was found and says when a pattern is none', () => {
  assert.deepEqual(split('a.b A.B', searchFor('a.b', 'phrase').marks), [['a.b', true], [' ', false], ['A.B', true]])
  assert.deepEqual(split('aaa', searchFor('x*', 'pattern').marks), [['aaa', false]])
  assert.equal(searchFor('((', 'pattern').wrong, true)
})

// ---- The script

const MB = 1024 * 1024
function open(name, file, files = {}) {
  const plugin = load('json-log-viewer', { files: { projects: { app: files } } })
  const subject = { slot: 'file.preview', id: 'json', file: { name, path: name, size: 1, ...file } }
  const ask = async (message, locale = 'en') => {
    const before = plugin.posted.length
    let done = false
    const said = plugin.emit('ui.message', { view: 'file', frame: 'f', params: {}, locale, message, subject }).finally(() => (done = true))
    // A large file goes over as fast as Kettu takes it, by the clock.
    while (!done) await plugin.advance(500)
    await said
    return plugin.posted.slice(before).map((said) => said.message)
  }
  return { ask, view: (locale = 'en') => plugin.hook('view.data', { view: 'text', params: {}, locale, subject }) }
}
const at = (path) => ({ at: { project: 'app', path } })

test('hands the page the whole of a file, and remembers what was looked at', async () => {
  const text = JSON.stringify({ say: '\x1b é'.repeat(300_000) })
  const { ask } = open('a.json', { text })
  const said = await ask({ type: 'open' })
  assert.equal(said.map((part) => part.text).join(''), text)
  assert.deepEqual([said[0].first, said[0].kind, said[0].place, said.at(-1).last], [true, 'json', null, true])
  for (const part of said) assert.ok(JSON.stringify(part).length < MB)
  await ask({ type: 'place', place: { tab: 'table' } })
  assert.deepEqual((await ask({ type: 'open' }))[0].place, { tab: 'table' })
})

test('reads the end of a long log first, and what is before it when asked', async () => {
  const line = `${'x'.repeat(98)}é`
  const whole = `${line}\n`.repeat(100_000)
  const size = Buffer.byteLength(whole)
  const { ask } = open('a.log', { size, ...at('a.log') }, { 'a.log': whole })
  const bytes = (parts) => Buffer.concat(parts.map((part) => (part.base64 === undefined ? Buffer.from(part.text) : Buffer.from(part.base64, 'base64'))))
  const last = await ask({ type: 'open' })
  const { start, more } = last.findLast((part) => part.first)
  assert.deepEqual([start, more], [size - 8 * MB, true])
  assert.ok(bytes(last.slice(last.findLastIndex((part) => part.first))).equals(Buffer.from(whole).subarray(start)))
  const from = Buffer.from(whole).indexOf('\n', start) + 1
  const before = await ask({ type: 'earlier', start: from })
  assert.deepEqual([before[0].start, before[0].earlier, before[0].more], [0, true, false])
  assert.ok(bytes(before).equals(Buffer.from(whole).subarray(0, from)))
})

test('hands over the bytes of a file that is not UTF-8', async () => {
  const gbk = Buffer.from([0xc1, 0xac, 0xbd, 0xd3, 0x0a])
  const [part] = await open('a.log', { text: gbk.toString('utf8'), size: 5, ...at('a.log') }, { 'a.log': gbk }).ask({ type: 'open' })
  assert.equal(part.base64, gbk.toString('base64'))
})

test('says why a file cannot be shown, and shows its text where there is no page', async () => {
  assert.match((await open('a.json', { size: 65 * MB, ...at('a.json') }).ask({ type: 'open' }))[0].text, /larger than 64 MB/)
  assert.match((await open('a.json', { size: 2 * MB }).ask({ type: 'open' }, 'zh-CN'))[0].text, /0\.1\.103/)
  const code = (answer) => answer.blocks.filter((block) => block.type === 'code').map((block) => block.code)
  assert.deepEqual(code(await open('a.json', { text: '{"a":1}' }).view()), ['{\n  "a": 1\n}'])
  assert.deepEqual(code(await open('a.json', { text: '{"a":12345678901234567890}' }).view()), ['{"a":12345678901234567890}'])
  assert.deepEqual(code(await open('a.log', { text: 'one\n\x1b[31mERROR two\x1b[0m\n' }).view()), ['ERROR two', 'one\nERROR two'])
  assert.equal((await open('a.json', { text: '' }).view('zh-CN')).blocks[0].text, '这个文件是空的')
})
