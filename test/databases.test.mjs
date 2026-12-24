import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const MARK = '\u2402kettu\u2402'
const plain = (value) => JSON.parse(JSON.stringify(value))
const PG = 'postgres:ann@localhost:5432/shop'
const MY = 'mysql:ann@127.0.0.1:3306/shop'
const ENV = 'DATABASE_URL="postgresql://ann:se%40cret@localhost:5432/shop?schema=public"\n# OLD_URL=postgres://a:b@c/d\n'
const LARAVEL = 'DB_CONNECTION=mysql\nDB_HOST=127.0.0.1\nDB_PORT=3306\nDB_DATABASE=shop\nDB_USERNAME=ann\nDB_PASSWORD=se@cret\n'

/** What psql writes for these statements: a mark after each, and one for the transaction that only reads. */
const csv = (parts, { reads = true } = {}) => [...(reads ? [''] : []), ...parts].map((part) => `${part}${MARK}\n`).join('')

/**
 * The plugin with stand-ins for psql, mysql and docker. `answer` gives what a program writes, by its statements.
 * @param {object} [options]
 */
function databases({ files = { '.env': ENV }, projects, programs = ['psql', 'mysql'], ps = '', answer = () => ({}), settings = {}, secrets = {}, sessions, storage } = {}) {
  const ran = []
  const plugin = load('databases', {
    settings, secrets, sessions, storage,
    workspace: { projects: projects ?? [{ projectKey: 'shop', projectName: 'shop', projectPath: '/work/shop', missing: false, lastActivityAt: 1 }] },
    files: { projects: { shop: files } },
    processRun: ({ command, args }) => {
      if (!programs.includes(command)) throw new Error('no such program')
      return { exitCode: 0, stdout: args[0] === 'ps' ? ps : '1.0', stderr: '' }
    },
    processStart: async (program) => {
      const { command, args = [], env = {} } = program.options
      // MySQL's statements come on the input, which has to end first.
      setTimeout(async () => {
        const sql = [...args, program.input ?? ''].join('\n')
        ran.push({ command, args: [...args], env: { ...env }, input: program.input ?? '', sql })
        const { out = '', err = '', code = err ? 1 : 0 } = answer({ command, args, env, sql, input: program.input ?? '' }) ?? {}
        if (out) await program.output(out, 'stdout')
        if (err) await program.output(err, 'stderr')
        await program.exit(code)
      }, 1)
    },
  })
  let id = 0
  const ask = async (type, more = {}, locale = 'en') => {
    id += 1
    const before = plugin.posted.length
    await plugin.emit('ui.message', { view: 'databases', frame: 'one', params: {}, locale, message: { type, id, db: '', ...more } })
    for (let turn = 0; turn < 400 && plugin.posted.length === before; turn += 1) await new Promise((resolve) => setTimeout(resolve, 5))
    const said = plain(plugin.posted.at(-1))
    return said.message ?? said
  }
  return { plugin, ran, ask }
}

test('finds the addresses of a project, and shows no password', async () => {
  const { ask, plugin } = databases({
    files: {
      '.env': ENV,
      '.env.production': 'DATABASE_URL=postgres://live:live@live.example.com/shop',
      'apps/api/.env.local': `${LARAVEL}REPORTS=postgres://ann:x@db.example.com:6000/reports?sslmode=require\nAPI=https://example.com/shop\n`,
    },
    secrets: { addresses: 'mine=mysql://root@localhost/blog  postgres://ann:other@localhost:5432/shop nonsense' },
  })
  const { all } = await ask('connections')
  assert.deepEqual(all.map(({ id, title, from, where, remote }) => [id, title, from, where, remote]), [
    [PG, 'shop', 'env', '.env · DATABASE_URL', false],
    ['postgres:ann@db.example.com:6000/reports', 'reports', 'env', 'apps/api/.env.local · REPORTS', true],
    [MY, 'shop', 'env', 'apps/api/.env.local · DB_HOST', false],
    ['mysql:root@localhost:3306/blog', 'mine', 'setting', '', false],
    // The same address with another password is another way in.
    [`setting:${PG}`, 'shop', 'setting', '', false],
  ])
  assert.ok(!/cret|other|live/.test(JSON.stringify([plugin.posted, await plugin.exports.list_databases({}, {})].map(plain))))
})

test('hands a password over as a variable only, and asks to read only', async () => {
  const { ask, ran } = databases({ files: { '.env': ENV, 'api/.env': LARAVEL }, answer: ({ command }) => (command === 'psql' ? { out: csv(['a,b\n1,␀␀\n"x,""y""\n2",\n']) } : { out: `<resultset statement="x"><row><field name="a">1</field><field name="b" xsi:nil="true" /></row></resultset><resultset statement="m"><row><field name="${MARK}">-1</field></row></resultset>` }) })
  const one = await ask('run', { connection: PG, sql: 'select a, b from t' })
  assert.deepEqual(one.results, [{ columns: ['a', 'b'], rows: [['1', null], ['x,"y"\n2', '']], count: 2, cut: false, status: '' }])
  const two = await ask('run', { connection: MY, sql: 'select a, b from t' })
  assert.deepEqual(two.results[0].rows, [['1', null]])
  const [psql, mysql] = ran
  assert.equal(psql.env.PGPASSWORD, 'se@cret')
  assert.match(psql.sql, /begin read only/)
  assert.equal(mysql.env.MYSQL_PWD, 'se@cret')
  assert.match(mysql.input, /^set session .*\nset session transaction read only;/)
  assert.ok(mysql.args.includes('--local-infile=0') && mysql.args.includes('--binary-mode'))
  assert.ok(ran.every(({ args, input }) => !/cret/.test(args.join(' ') + input)))
})

test('runs nothing that changes data before the user agreed', async () => {
  const { ask, ran } = databases({ files: { '.env': ENV, 'api/.env': LARAVEL }, answer: ({ sql }) => ({ out: /begin read only/.test(sql) ? csv(['']) : csv(['UPDATE 2\n'], { reads: false }) }) })
  const changes = [
    'update t set a = 1', 'select 1; delete from t', 'select 1; commit; drop table t', "select E'a'\n'\\' ' ; commit; delete from t; -- '",
    'select $a$ $a$; truncate t; select $a$ $a$', "select set_config('transaction_read_only', 'off', false)", '/* select */ insert into t values (1)', 'call wipe()', 'set role admin',
  ]
  for (const sql of changes) {
    const { confirm, results } = await ask('run', { connection: PG, sql })
    assert.ok(confirm?.length > 0 && !results, sql)
  }
  for (const sql of ['/*!50000 delete from t */', "select 'a\\'; delete from t; -- '; drop table t", "select 1 into outfile '/tmp/x'", 'handler t open']) assert.ok((await ask('run', { connection: MY, sql })).confirm?.length > 0, sql)
  assert.equal(ran.length, 0)
  const { results } = await ask('run', { connection: PG, sql: changes[0], write: true })
  assert.equal(results[0].status, 'UPDATE 2')
  assert.ok(!/begin read only/.test(ran[0].sql))
  // These begin as one that reads does. The database refuses them in the transaction they run in.
  for (const sql of ['with x as (delete from t returning *) select * from x', 'explain analyze delete from t', 'select * into u from t']) {
    await ask('run', { connection: PG, sql })
    assert.match(ran.at(-1).sql, /begin read only/, sql)
  }
  // Words in a text or a comment change nothing.
  for (const sql of ["select 'delete from t; drop table t'", 'select 1 -- update t', 'select "update" from t']) assert.ok(!(await ask('run', { connection: PG, sql })).confirm, sql)
})

test('asks about a function that writes, and then lets it', async () => {
  const { ask } = databases({ answer: ({ sql }) => (/begin read only/.test(sql) ? { out: csv([]), err: 'ERROR:  cannot execute nextval() in a read-only transaction\n' } : { out: csv(['nextval\n7\n'], { reads: false }) }) })
  const sql = "select nextval('ids')"
  const asked = await ask('run', { connection: PG, sql })
  assert.deepEqual([asked.confirm, asked.hidden], [[sql], true])
  assert.deepEqual((await ask('run', { connection: PG, sql, write: true })).results[0].rows, [['7']])
})

test('takes one condition as a filter, and no command of the program', async () => {
  const { ask, ran } = databases()
  const wanted = { schema: 'public', table: 't' }
  for (const where of ['1=1; drop table t', 'true) union select 1; --', '1=1 \\! id']) assert.equal((await ask('count', { connection: PG, wanted: { ...wanted, where } })).error.kind, 'filter', where)
  assert.equal((await ask('run', { connection: PG, sql: '\\! id' })).error.kind, 'command')
  assert.equal(ran.length, 0)
})

test('goes into a container for a database whose program is not here', async () => {
  const line = (...fields) => fields.map((field) => JSON.stringify(field)).join('\t')
  const { ask, ran } = databases({
    programs: ['docker'],
    ps: [line('shop-db-1', 'postgres:17', '127.0.0.1:5432->5432/tcp', 'db'), line('blog', 'mariadb:11', '3306/tcp', ''), line('web', 'nginx', '80/tcp', 'web')].join('\n'),
    answer: ({ args }) => (args.includes('blog') ? { out: `<resultset statement="x"><row><field name="n">1</field></row></resultset><resultset statement="m"><row><field name="${MARK}">-1</field></row></resultset>` } : { out: csv(['n\n1\n']) }),
  })
  const { all } = await ask('connections')
  assert.deepEqual(all.map(({ id, container, remote }) => [id, container, remote]), [[PG, 'shop-db-1', false], ['docker:blog', 'blog', false]])
  for (const { id } of all) assert.deepEqual((await ask('run', { connection: id, sql: 'select 1 as n' })).results[0].rows, [['1']])
  assert.deepEqual(ran[0].args.slice(0, 2), ['exec', '-i'])
  // Its name goes along, and its value only as a variable.
  assert.ok(ran[0].args.includes('PGPASSWORD') && ran[0].env.PGPASSWORD === 'se@cret' && ran[0].env.PGPORT === '5432')
  // It signs in with what the container itself knows, which never comes out.
  assert.ok(ran[1].args.some((part) => part.includes('$MYSQL_ROOT_PASSWORD')) && Object.keys(ran[1].env).length === 0)
  assert.ok(!/cret/.test(ran.map(({ args }) => args.join(' ')).join(' ')))
})

test('says what is wrong in the words of the user', async () => {
  const says = async (err, locale = 'en') => (await databases({ answer: () => ({ err }) }).ask('tables', { connection: PG }, locale)).error
  assert.equal((await says('psql: error: connection to server at "localhost", port 5432 failed: Connection refused')).kind, 'refused')
  assert.equal((await says('psql: error: FATAL:  password authentication failed for user "ann"')).kind, 'password')
  assert.equal((await says('psql: error: could not translate host name "db" to address')).kind, 'unknown')
  assert.equal((await says('ERROR:  canceling statement due to statement timeout')).kind, 'slow')
  assert.equal((await says("ERROR 2013 (HY000): Lost connection to MySQL server at 'reading initial communication packet'")).kind, 'refused')
  const maria = databases({ files: { '.env': LARAVEL }, answer: () => ({ err: "WARNING: no certificate\n--------------\nselect 'connection refused'\n--------------\n\nERROR 1054 (42S22) at line 5: Unknown column 'x' in 'WHERE'\n" }) })
  assert.deepEqual((await maria.ask('tables', { connection: MY })).error, { kind: 'said', title: 'The database refused', detail: "ERROR 1054 (42S22): Unknown column 'x' in 'WHERE'" })
  assert.deepEqual(await says('ERROR:  relation "x" does not exist', 'zh-CN'), { kind: 'said', title: '数据库返回错误', detail: 'relation "x" does not exist' })
  assert.equal((await databases({ programs: [] }).ask('tables', { connection: PG })).error.kind, 'noPsql')
  assert.equal((await databases().ask('tables', { connection: 'postgres:no@where/x' })).error.kind, 'gone')
})

test('agents only read, one statement, and nothing on other computers', async () => {
  const files = { '.env': ENV, 'api/.env': 'LIVE=postgres://ann:x@db.example.com/live' }
  const answer = () => ({ out: csv([`id\n${Array.from({ length: 80 }, (_one, at) => `${at}\n`).join('')}`]) })
  const { plugin, ran } = databases({ files, answer })
  const { query_database: query, list_databases: list } = plugin.exports
  const { rows, note } = plain(await query({ sql: 'select id from t', database: 'shop' }))
  assert.deepEqual([rows.length, /first 50 of 80/.test(note)], [50, true])
  assert.deepEqual(plain(await list({})).databases.map(({ name, may_be_read }) => [name, may_be_read]), [['shop', true], ['live', false]])
  const before = ran.length
  for (const sql of ['delete from t', 'select 1; select 2', 'select 1; commit; delete from t', '']) await assert.rejects(query({ sql, database: 'shop' }))
  await assert.rejects(query({ sql: 'select 1', database: 'live' }), /not on this computer/)
  await assert.rejects(databases({ files, answer, settings: { agents: 'off' } }).plugin.exports.query_database({ sql: 'select 1' }), /turned off/)
  assert.equal(ran.length, before)
  assert.equal(plain(await databases({ files, answer, settings: { agents: 'all' } }).plugin.exports.query_database({ sql: 'select 1', database: 'live' })).rows.length, 50)
})

test('keeps the last statements of a database, and clears them', async () => {
  const { ask, plugin } = databases({ answer: () => ({ out: csv(['a\n1\n']) }) })
  for (const sql of ['select 1', 'select 2', 'select 1']) await ask('run', { connection: PG, sql })
  assert.deepEqual((await ask('connections')).history.map(({ sql }) => sql), ['select 1', 'select 2'])
  await ask('clear', { connection: PG })
  assert.deepEqual(plain(plugin.storage.get('history')), [])
})

test('has plain pages where its own page cannot be shown', async () => {
  const page = async (made, view, params = {}, locale = 'en') => plain((await made.plugin.emit('view.data', { view, params, locale }))[0]).blocks
  const none = await page(databases({ files: {} }), 'list', {}, 'zh-CN')
  assert.equal(none[0].title, '没有找到数据库')
  const made = databases({ answer: () => ({ out: csv(['a,b,c,d,e,f\npublic,orders,table,12,100,\n', 'datname\nshop\n']) }) })
  const [{ rows }] = await page(made, 'list')
  const [tables] = await page(made, 'tables', rows[0].open.params)
  assert.deepEqual(tables.rows.map(({ title, end, open }) => [title, end, open.view]), [['orders', 'about 12 rows', 'table']])
  const [wrong] = await page(databases({ answer: () => ({ err: 'psql: error: Connection refused' }) }), 'tables', rows[0].open.params)
  assert.deepEqual([wrong.type, wrong.title], ['notice', 'The database does not answer'])
})
