import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-viewer-'))
process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true }))
let made = 0
/** Makes a database, and gives it and its files as they are on disk before it is closed. */
function database(work) {
  const file = path.join(folder, `${(made += 1)}.db`)
  const db = new DatabaseSync(file)
  work(db)
  const read = (name) => (fs.existsSync(name) ? fs.readFileSync(name) : null)
  const files = { main: read(file), wal: read(`${file}-wal`) }
  return { db, files }
}
const context = { project: { projectKey: 'app', projectName: 'App' } }
function open({ main, wal }) {
  const plugin = load('sqlite-viewer', { files: { projects: { app: { 'data/a.db': main, ...(wal ? { 'data/a.db-wal': wal } : {}) } } } })
  const subject = { slot: 'file.preview', id: 'sqlite', file: { name: 'a.db', path: 'data/a.db', size: main.length } }
  return async (message, more = {}) => {
    await plugin.emit('ui.message', { view: 'database', frame: 'f', params: {}, locale: 'en', message, subject, context, ...more })
    return plugin.posted.at(-1).message
  }
}
/** Every row of a table, page by page, as SQLite writes its values. */
async function rowsOf(ask, table) {
  const all = []
  for (let offset = 0; offset !== null; ) {
    const page = await ask({ type: 'rows', table, offset })
    assert.equal(page.type, 'rows', page.text)
    all.push(...page.rows.map(({ cells }) => cells.map(({ k, t }) => (k === 'null' ? null : t))))
    offset = page.next
  }
  return all
}
const same = (rows) =>
  rows.map((row) => Object.values(row).map((value) => (value === null ? null : value instanceof Uint8Array ? [...value].map((byte) => byte.toString(16).padStart(2, '0')).join(' ') : String(value))))

test('reads the same rows as SQLite, of every kind and size', async () => {
  const { db, files } = database((made_) => {
    made_.exec(`PRAGMA page_size = 1024;
      CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, "order" INT, note, data BLOB);
      CREATE INDEX by_name ON items (name);
      CREATE TABLE pairs (b TEXT, a INTEGER, c, PRIMARY KEY (a, b)) WITHOUT ROWID;
      CREATE VIEW named AS SELECT name FROM items;`)
    const insert = made_.prepare('INSERT INTO items VALUES (?, ?, ?, ?, ?)')
    const pair = made_.prepare('INSERT INTO pairs VALUES (?, ?, ?)')
    const sizes = [0, 1, 200, 980, 1000, 1100, 5000]
    made_.exec('BEGIN')
    for (let at = 0; at < 1500; at += 1) {
      const text = `第 ${at} 行 🎉 `.repeat(1 + (at % 3)) + 'x'.repeat(at % 97 === 0 ? sizes[at % 7] : 3)
      const number = [0, 1, -1, 127, -129, 70_000, -9_000_000, 2 ** 40, 2n ** 62n, -(2n ** 63n)][at % 10]
      insert.run(at * 3 - 600, text, number, at % 4 ? at / 7 : null, new Uint8Array(sizes[at % 7]).fill(at))
      pair.run(`k${at}`, at % 13, at % 50 === 0 ? 'y'.repeat(3000) : at)
    }
    made_.exec('COMMIT')
  })
  const ask = open(files)
  const shown = await ask({ type: 'open' })
  assert.deepEqual(shown.tables.map(({ name, kind }) => `${name} ${kind}`), ['items table', 'pairs table', 'named view'])
  const cut = (rows) => rows.map((row) => row.map((value) => value?.slice(0, 200) ?? null))
  for (const [table, order] of [['items', 'id'], ['pairs', 'a, b']]) {
    const select = db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`)
    select.setReadBigInts(true)
    const [got, wanted] = [cut(await rowsOf(ask, table)), cut(same(select.all()))]
    assert.equal(got.length, 1500)
    assert.deepEqual(got, wanted)
  }
  assert.deepEqual((await ask({ type: 'count', table: 'items' })).count, { rows: 1500, end: true })
  const long = await ask({ type: 'cell', table: 'pairs', offset: 0, column: 2 })
  assert.deepEqual([long.value.t.length, long.value.k], [3000, 'text'])
})

test('shows what is still in the write-ahead log, and only whole changes', async () => {
  const { files } = database((db) => {
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;
      CREATE TABLE t (a); INSERT INTO t VALUES ('one'); PRAGMA wal_checkpoint(TRUNCATE);
      INSERT INTO t VALUES ('two'); UPDATE t SET a = 'first' WHERE a = 'one';`)
  })
  assert.deepEqual(await rowsOf(open(files), 't'), [['first'], ['two']])
  assert.deepEqual(await rowsOf(open({ main: files.main, wal: null }), 't'), [['one']])
  const torn = files.wal.subarray(0, files.wal.length - 100)
  assert.deepEqual(await rowsOf(open({ main: files.main, wal: torn }), 't'), [['one'], ['two']])

  const fresh = database((db) => db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (a); INSERT INTO t VALUES ('x')")).files
  assert.deepEqual(await rowsOf(open(fresh), 't'), [['x']])
})

test('knows columns by their statement, those added later and computed ones too', async () => {
  const { db, files } = database((made_) => {
    made_.exec(`CREATE TABLE "odd name" ([a b] TEXT NOT NULL DEFAULT 'it''s, (ok)', "c""d" DECIMAL(10, 2) -- why, not
        CHECK ("c""d" > 0), v AS (length([a b])) VIRTUAL, s TEXT GENERATED ALWAYS AS (upper([a b])) STORED, r REAL, UNIQUE ([a b], r));
      INSERT INTO "odd name" ([a b], "c""d", r) VALUES ('x', 1.5, 2);
      ALTER TABLE "odd name" ADD COLUMN late INTEGER NOT NULL DEFAULT -7;
      ALTER TABLE "odd name" ADD COLUMN later TEXT DEFAULT 'none';`)
  })
  const ask = open(files)
  const [row] = await rowsOf(ask, 'odd name')
  const { a, ...real } = Object.fromEntries(Object.entries(db.prepare('SELECT * FROM "odd name"').get()))
  assert.deepEqual(row, ['x', '1.5', null, 'X', '2.0', '-7', 'none'])
  assert.deepEqual(Object.keys(real), (await ask({ type: 'rows', table: 'odd name' })).columns.map(({ name }) => name))
  const { columns, statements } = await ask({ type: 'structure', table: 'odd name' })
  assert.deepEqual(columns.map(({ type }) => type), ['TEXT', 'DECIMAL (10, 2)', '', 'TEXT', 'REAL', 'INTEGER', 'TEXT'])
  assert.deepEqual([columns[0].notNull, columns[0].fallback, columns[2].computed], [true, "'it''s, (ok)'", true])
  assert.equal(statements.length, 1)
})

test('reads UTF-16, and rows whose id is no column', async () => {
  for (const encoding of ['UTF-16le', 'UTF-16be']) {
    const { files } = database((db) => db.exec(`PRAGMA encoding = '${encoding}'; CREATE TABLE t (id INTEGER PRIMARY KEY DESC, a); INSERT INTO t VALUES (NULL, '你好 🎉')`))
    assert.deepEqual(await rowsOf(open(files), 't'), [[null, '你好 🎉']])
  }
})

test('finds rows by their text', async () => {
  const { files } = database((db) => {
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, a)')
    const insert = db.prepare('INSERT INTO t (a) VALUES (?)')
    for (let at = 1; at <= 5000; at += 1) insert.run(at % 1000 === 0 ? `Needle ${at}` : `hay ${at}`)
  })
  const found = await open(files)({ type: 'rows', table: 't', filter: ' needle ' })
  assert.deepEqual(found.rows.map(({ row, cells }) => [row, cells[1].t]), [1000, 2000, 3000, 4000, 5000].map((at) => [at - 1, `Needle ${at}`]))
  assert.equal(found.next, null)
})

test('says what is wrong with a file', async () => {
  assert.match((await open({ main: Buffer.from('x'.repeat(5000)) })({ type: 'open' })).text, /not a SQLite database/)
  assert.deepEqual((await open({ main: Buffer.alloc(0) })({ type: 'open' })).tables, [])
  const { files } = database((db) => {
    db.exec('PRAGMA page_size = 512; CREATE TABLE t (a)')
    for (let at = 0; at < 200; at += 1) db.prepare('INSERT INTO t VALUES (?)').run('x'.repeat(100))
  })
  // The root of `t` leads to itself.
  const looped = Buffer.from(files.main)
  looped.writeUInt32BE(2, 512 + 8)
  const broken = open({ main: looped })
  let last = await broken({ type: 'rows', table: 't' })
  while (last.type === 'rows' && last.next !== null) last = await broken({ type: 'rows', table: 't', offset: last.next })
  assert.match(last.text, /damaged/)

  const ask = open(files)
  assert.match((await ask({ type: 'open' }, { context: {} })).text, /only from the project’s own folder/)
  const small = { slot: 'file.preview', id: 'sqlite', file: { name: 'a.db', path: 'a.db', size: files.main.length, base64: files.main.toString('base64') } }
  assert.deepEqual((await ask({ type: 'open' }, { context: {}, subject: small })).tables.map(({ name }) => name), ['t'])
})

test('shows the tables in blocks too, where there is no page of its own', async () => {
  const { files } = database((db) => db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, a); INSERT INTO t (a) VALUES ('x'), (NULL)"))
  const plugin = load('sqlite-viewer', { files: { projects: { app: { 'a.db': files.main } } } })
  const view = async (params, more) => (await plugin.emit('view.data', { view: 'tables', params, locale: 'en', ...more }))[0]
  const subject = { slot: 'file.preview', id: 'sqlite', file: { name: 'a.db', path: 'a.db', size: files.main.length } }
  const [list] = (await view({}, { subject, context })).blocks
  const { params } = list.rows[0].actions[0].open
  const table = (await view(params)).blocks[1]
  assert.deepEqual(table.rows.map(({ cells }) => cells), [{ c0: '1', c1: 'x' }, { c0: '2', c1: 'NULL' }])
  assert.deepEqual(table.paging, { page: 1, more: false, total: 2, pages: 1 })
})
