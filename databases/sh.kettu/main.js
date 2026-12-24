// @ts-check

// Asks PostgreSQL and MySQL through their own programs, psql and mysql, here or inside the container
// the database runs in. Where a database is and how to sign in is read from the project's .env files
// each time, or left to the container: a password is never kept, shown or put on a command line.
// Everything runs in a transaction that is read-only, unless the user agreed to a change in the page.

/** @typedef {import('../../types/index.d.ts').PageBlock} PageBlock */
/** @typedef {import('../../types/index.d.ts').PageViewData} PageViewData */
/** @typedef {'postgres' | 'mysql'} Kind */
/** @typedef {{ name: string, service: string, kind: Kind, port: number, inside: number }} Container */
/**
 * @typedef {object} Connection
 * @property {string} id Stays the same while its address does.
 * @property {Kind} kind
 * @property {string} title
 * @property {'env' | 'docker' | 'setting'} from
 * @property {string} where The file and the variable, or the container.
 * @property {string} project The key of the project it was found in.
 * @property {string} projectName
 * @property {string} host
 * @property {number} port
 * @property {string} user
 * @property {string} password
 * @property {string} db
 * @property {string} ssl
 * @property {boolean} remote
 * @property {Container | null} container The one it runs in, when that is known.
 */
/** A value, or null; only its start when it is long. @typedef {string | null} Value */
/** @typedef {{ columns: string[], rows: Value[][], cut: boolean, status: string }} Result */
/** @typedef {{ schema: string, name: string, kind: 'table' | 'view' | 'other', rows: number, bytes: number, comment: string }} Table */
/** @typedef {{ name: string, type: string, nullable: boolean, fallback: string, extra: string, comment: string, sort: 'number' | 'text' | 'bytes', base: string }} Column */
/** @typedef {{ name: string, columns: string[], unique: boolean, primary: boolean, about: string }} Index */
/** @typedef {{ name: string, columns: string[], schema: string, table: string, to: string[] }} Link */
/** @typedef {{ columns: Column[], indexes: Index[], links: Link[], linkedBy: Link[], checks: string[], definition: string, key: string[] }} Structure */

const SECOND = 1000
/** What one question may bring: more is of no use on a page, and the script has 64 MB in all. */
const MOST_OUTPUT = 4_000_000
const PER_PAGE = 100
/** Of a value in a grid. The rest comes when it is opened. */
const CLIP = 500
const MOST_TABLES = 2000

// ---- What can go wrong, in words for the page and for agents

/** @type {Record<string, [string, string]>} */
const PROBLEMS = {
  noPsql: ['The psql program was not found', '没有找到 psql 程序'],
  noMysql: ['The mysql program was not found', '没有找到 mysql 程序'],
  refused: ['The database does not answer', '数据库没有响应'],
  unknown: ['The address was not found', '找不到这个地址'],
  password: ['The database did not accept the sign-in', '数据库拒绝了登录'],
  slow: ['The database took too long', '数据库响应超时'],
  gone: ['This database is no longer there', '这个数据库已经不在了'],
  said: ['The database refused', '数据库返回错误'],
  filter: ['A filter is one condition, such as total > 100', '筛选只能写一个条件，例如 total > 100'],
  command: ['This is a command of the psql or mysql program, not SQL', '这是 psql 或 mysql 程序自己的命令，不是 SQL'],
  many: ['These are more than 100 statements', '一次最多执行 100 条语句'],
}
class Problem extends Error {
  /** @param {keyof typeof PROBLEMS & string} kind @param {string} [detail] */
  constructor(kind, detail = '') {
    super(detail ? `${PROBLEMS[kind][0]}: ${detail}` : PROBLEMS[kind][0])
    this.kind = kind
    this.detail = detail
  }
}
const clip = (/** @type {string} */ text, /** @type {number} */ most) => (text.length > most ? `${text.slice(0, most)}…` : text)
const messageOf = (/** @type {unknown} */ error) => String(/** @type {any} */ (error)?.message ?? error)

// ---- Running a program

/** @typedef {{ out: string[], size: number, err: string, done: boolean, wake: () => void }} Stream */
/** @type {Map<string, Stream>} */
const streams = new Map()
/** The first words can be here before the start is answered. @param {string} id */
function streamOf(id) {
  let stream = streams.get(id)
  if (!stream) streams.set(id, (stream = { out: [], size: 0, err: '', done: false, wake: () => {} }))
  return stream
}
kettu.on('process.output', ({ id, stream: name, text }) => {
  const stream = streamOf(id)
  if (name === 'stderr') stream.err = (stream.err + text).slice(0, 20_000)
  else if (stream.size <= MOST_OUTPUT) {
    stream.out.push(text)
    stream.size += text.length
    if (stream.size > MOST_OUTPUT) stream.wake()
  }
})
kettu.on('process.exit', ({ id }) => {
  const stream = streamOf(id)
  stream.done = true
  stream.wake()
})

/**
 * Runs a program and takes the start of what it writes; `process.run` would keep the end.
 * @param {{ command: string, args: string[], env: Record<string, string>, input?: string, seconds: number }} options
 */
async function collect({ command, args, env, input, seconds }) {
  const { id } = await kettu.call('process.start', { command, args, env })
  const stream = streamOf(id)
  await kettu.call('process.write', { id, text: input ?? '', end: true }).catch(() => {})
  let late = false
  await new Promise((resolve) => {
    stream.wake = () => resolve(null)
    if (stream.done || stream.size > MOST_OUTPUT) resolve(null)
    setTimeout(() => {
      late = !stream.done
      resolve(null)
    }, seconds * SECOND)
  })
  if (!stream.done) await kettu.call('process.kill', { id, signal: 'SIGKILL' }).catch(() => {})
  streams.delete(id)
  const cut = stream.size > MOST_OUTPUT
  return { out: stream.out.join(''), err: stream.err, cut, late: late && !cut }
}

const PROGRAMS = {
  postgres: [
    'psql', '/opt/homebrew/opt/libpq/bin/psql', '/usr/local/opt/libpq/bin/psql', '/Applications/Postgres.app/Contents/Versions/latest/bin/psql',
    ...[19, 18, 17, 16, 15, 14].flatMap((version) => [`/opt/homebrew/opt/postgresql@${version}/bin/psql`, `/usr/local/opt/postgresql@${version}/bin/psql`, `/usr/lib/postgresql/${version}/bin/psql`, `C:\\Program Files\\PostgreSQL\\${version}\\bin\\psql.exe`]),
  ],
  mysql: [
    'mysql', 'mariadb', '/opt/homebrew/opt/mysql-client/bin/mysql', '/usr/local/opt/mysql-client/bin/mysql', '/opt/homebrew/opt/mariadb/bin/mariadb', '/usr/local/mysql/bin/mysql',
    'C:\\Program Files\\MySQL\\MySQL Server 9.4\\bin\\mysql.exe', 'C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin\\mysql.exe', 'C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe',
  ],
  docker: [
    'docker', '/usr/local/bin/docker', '/opt/homebrew/bin/docker', '/Applications/Docker.app/Contents/Resources/bin/docker', '/Applications/OrbStack.app/Contents/MacOS/xbin/docker', '/snap/bin/docker',
    'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe',
  ],
}
/** Where each was found; empty when it is nowhere. @type {Map<string, string>} */
const found = new Map()
const SETTING = { postgres: 'psql', mysql: 'mysql', docker: 'docker' }

/** @param {'postgres' | 'mysql' | 'docker'} name @returns {Promise<string>} */
async function programOf(name) {
  const known = found.get(name)
  if (known !== undefined) return known
  const chosen = String((await kettu.call('settings.get', SETTING[name])) ?? '').trim()
  let at = ''
  for (const command of chosen ? [chosen] : PROGRAMS[name]) {
    try {
      const { exitCode } = await kettu.call('process.run', { command, args: ['--version'], timeoutMs: 10_000 })
      if (exitCode === 0) at = command
    } catch {
      // There is no such program.
    }
    if (at) break
  }
  found.set(name, at)
  return at
}
kettu.on('settings.changed', () => {
  found.clear()
  forget()
})

// ---- Where databases are

const LOCAL = /^(?:localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0|host\.docker\.internal|[\w-]+\.orb\.local)$/i
const HOST = /^(?:[A-Za-z0-9_](?:[\w.-]*[A-Za-z0-9_])?|\[?[0-9A-Fa-f:.]+\]?)$/
const PORT = { postgres: 5432, mysql: 3306 }

const decoded = (/** @type {string} */ text) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}
/** @param {string} text @returns {Pick<Connection, 'kind' | 'host' | 'port' | 'user' | 'password' | 'db' | 'ssl'> | null} */
function addressOf(text) {
  const [, scheme, rest] = /^(?:jdbc:)?(postgres|postgresql|postgis|mysql2?|mariadb)(?:\+\w+)?:\/\/(.+)$/s.exec(text.trim()) ?? []
  if (!scheme || /[\0\r\n]/.test(rest)) return null
  /** @type {Kind} */
  const kind = scheme.startsWith('postg') ? 'postgres' : 'mysql'
  const asked = rest.indexOf('?')
  const main = asked < 0 ? rest : rest.slice(0, asked)
  const extra = new Map((asked < 0 ? '' : rest.slice(asked + 1)).split('#')[0].split('&').map((pair) => [pair.split('=')[0].toLowerCase(), decoded(pair.split('=').slice(1).join('='))]))
  // A password may hold an @ or a / nobody wrote in the way an address wants it.
  const at = main.lastIndexOf('@')
  const [user, ...password] = at < 0 ? [''] : main.slice(0, at).split(':')
  const [, host, port, db] = /^(\[[^\]]+\]|[^:/]*)(?::(\d{1,5}))?(?:\/(.*))?$/s.exec(main.slice(at + 1)) ?? []
  if (host === undefined || (host && !HOST.test(host))) return null
  const ssl = extra.get('sslmode') ?? ''
  return {
    kind,
    host: host.replace(/^\[|\]$/g, '') || 'localhost',
    port: Number(port ?? PORT[kind]),
    user: decoded(user) || (extra.get('user') ?? ''),
    password: decoded(password.join(':')) || (extra.get('password') ?? ''),
    db: decoded(db ?? ''),
    ssl: /^(?:disable|allow|prefer|require|verify-ca|verify-full)$/.test(ssl) ? ssl : '',
  }
}

/** @param {string} text */
function readEnv(text) {
  /** @type {Record<string, string>} */
  const values = {}
  for (const line of text.split(/\r?\n/)) {
    const [, key, raw] = /^\s*(?:export\s+)?([A-Za-z_][\w.]*)\s*=\s*(.*?)\s*$/.exec(line) ?? []
    if (!key) continue
    const [, quote, quoted] = /^(["'`])(.*?)\1(?:\s+#.*)?$/.exec(raw) ?? []
    const value = quote ? quoted : raw.replace(/(^|\s+)#.*$/, '')
    values[key] = quote === "'" ? value : value.replace(/(\\)?\$(?:\{(\w+)(?::-([^}]*))?\}|(\w+))/g, (all, kept, braced, fallback, bare) => (kept ? all.slice(1) : (values[braced ?? bare] || fallback || '')))
  }
  return values
}

/** @param {Record<string, string>} values @returns {{ key: string, address: NonNullable<ReturnType<typeof addressOf>> }[]} */
function addressesIn(values) {
  const all = Object.entries(values).flatMap(([key, value]) => {
    const address = addressOf(value)
    return address ? [{ key, address }] : []
  })
  // The way some frameworks write it: each part a variable of its own.
  const kind = /^(?:pgsql|postgres(?:ql)?|pg)$/i.test(values.DB_CONNECTION ?? values.DB_DIALECT ?? values.DB_CLIENT ?? values.DB_TYPE ?? '')
    ? 'postgres'
    : /^(?:mysql2?|mariadb)$/i.test(values.DB_CONNECTION ?? values.DB_DIALECT ?? values.DB_CLIENT ?? values.DB_TYPE ?? '')
      ? 'mysql'
      : null
  const host = values.DB_HOST ?? 'localhost'
  if (kind && HOST.test(host)) {
    all.push({
      key: 'DB_HOST',
      address: {
        kind, host, port: Number(values.DB_PORT) || PORT[kind], user: values.DB_USERNAME ?? values.DB_USER ?? '', password: values.DB_PASSWORD ?? values.DB_PASS ?? '',
        db: values.DB_DATABASE ?? values.DB_NAME ?? '', ssl: '',
      },
    })
  }
  return all
}

/** Later ones win, as they do for the project itself. What is meant for production is left alone. */
const ENV_FILES = ['.env', '.env.development', '.env.local', '.env.development.local']
const FOLDERS = /^(?:api|app|backend|server|web|db|database|prisma|site|www)$/i
const GROUPS = /^(?:apps|packages|services)$/i

/** The folders of a project that may have an .env of their own. @param {string} project */
async function foldersOf(project) {
  const list = async (/** @type {string} */ path) =>
    (await kettu.call('files.list', { project, path, limit: 500 }).catch(() => ({ entries: [] }))).entries.filter(({ kind }) => kind === 'folder').map(({ path: one }) => one.replace(/^\.\//, ''))
  const top = await list('.')
  const inside = await Promise.all(top.filter((path) => GROUPS.test(path)).map(list))
  return ['', ...top.filter((path) => FOLDERS.test(path)), ...inside.flat()].slice(0, 25)
}

/** @param {{ projectKey: string, projectName: string }} project */
async function connectionsOf({ projectKey, projectName }) {
  const folders = await foldersOf(projectKey)
  const all = await Promise.all(
    folders.map(async (folder) => {
      /** @type {Record<string, string>} */
      let values = {}
      /** @type {Record<string, string>} */
      const from = {}
      const files = await Promise.all(ENV_FILES.map((file) => kettu.call('files.read', { project: projectKey, path: folder ? `${folder}/${file}` : file, length: 100_000 }).then(({ text }) => text ?? '', () => '')))
      files.forEach((text, at) => {
        const read = readEnv(text)
        for (const key of Object.keys(read)) from[key] = folder ? `${folder}/${ENV_FILES[at]}` : ENV_FILES[at]
        values = { ...values, ...read }
      })
      return addressesIn(values).map(({ key, address }) => ({ ...address, where: `${from[key]} · ${key}`, from: /** @type {const} */ ('env'), project: projectKey, projectName }))
    }),
  )
  return all.flat()
}

const IMAGE = /(?:^|\/)(?:(postgres|postgis|pgvector|timescaledb|timescaledb-ha|supabase-postgres|pgrouting)|(mysql|mysql-server|mariadb|percona|percona-server))(?:[:@]|$)/i

/** @returns {Promise<Container[]>} */
async function containers() {
  const docker = await programOf('docker')
  if (!docker) return []
  const format = '{{json .Names}}\t{{json .Image}}\t{{json .Ports}}\t{{json (.Label "com.docker.compose.service")}}'
  const { stdout, exitCode } = await kettu.call('process.run', { command: docker, args: ['ps', '--no-trunc', '--format', format], timeoutMs: 8000 }).catch(() => ({ stdout: '', exitCode: 1 }))
  if (exitCode !== 0) return []
  return stdout.split('\n').flatMap((line) => {
    try {
      const [name, image, ports, service] = line.split('\t').map((part) => String(JSON.parse(part)))
      const known = IMAGE.exec(image)
      /** @type {Kind | null} */
      const kind = known?.[1] ? 'postgres' : known?.[2] ? 'mysql' : /\b5432\/tcp/.test(ports) ? 'postgres' : /\b3306\/tcp/.test(ports) ? 'mysql' : null
      if (!kind || !/^[\w.-]+$/.test(name)) return []
      const inside = PORT[kind]
      return [{ name, service, kind, inside, port: Number(new RegExp(`:(\\d+)->${inside}/tcp`).exec(ports)?.[1] ?? 0) }]
    } catch {
      return []
    }
  })
}

/** The addresses the user wrote into the setting: one after the other, a name before each if they like. */
async function chosenOnes() {
  const text = String((await kettu.call('settings.secret', 'addresses')) ?? '')
  return text.split(/\s+/).flatMap((part) => {
    const [, name = '', address] = /^(?:([^\s=:/]+)=)?(.+)$/.exec(part) ?? []
    const read = address ? addressOf(address) : null
    return read ? [{ ...read, name }] : []
  })
}

/** @type {{ at: number, all: Connection[], projects: string } | null} */
let known = null
const forget = () => {
  known = null
  lists.clear()
}

/** Every database there is a way to, that of the project first. @param {{ project?: string, again?: boolean }} [options] */
async function connections({ project = '', again = false } = {}) {
  if (known && !again && known.projects === project && Date.now() - known.at < 20 * SECOND) return known.all
  const { projects } = await kettu.call('workspace.projects')
  const some = projects.filter(({ missing }) => !missing).sort((a, b) => Number(b.projectKey === project) - Number(a.projectKey === project) || (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)).slice(0, 15)
  const [running, written, ...found] = await Promise.all([containers(), chosenOnes(), ...some.map(({ projectKey, projectName }) => connectionsOf({ projectKey: projectKey ?? '', projectName: projectName ?? '' }).catch(() => []))])
  /** @type {Map<string, Connection>} */
  const all = new Map()
  const inContainer = (/** @type {{ kind: Kind, host: string, port: number }} */ { kind, host, port }) =>
    running.find((one) => one.kind === kind && ((LOCAL.test(host) && one.port === port) || (one.service !== '' && one.service === host) || one.name === host)) ?? null
  const add = (/** @type {Omit<Connection, 'id' | 'remote' | 'container' | 'title'> & { name?: string }} */ { name, ...one }) => {
    const address = `${one.kind}:${one.user}@${one.host}:${one.port}/${one.db}`
    const before = all.get(address)
    if (name && before?.password === one.password) before.title = name
    if (before && (one.from !== 'setting' || before.password === one.password)) return
    // With a password of its own it is another way in, which the user wrote for a reason.
    const id = before ? `setting:${address}` : address
    const container = inContainer(one)
    if (!all.has(id)) all.set(id, { ...one, id, title: name || one.db || one.host, container, remote: !LOCAL.test(one.host) && !container })
  }
  for (const one of found.flat()) add(one)
  for (const one of written) add({ ...one, from: 'setting', where: '', project: '', projectName: '' })
  const taken = new Set([...all.values()].map(({ container }) => container?.name))
  for (const one of running) {
    if (taken.has(one.name)) continue
    const id = `docker:${one.name}`
    all.set(id, { id, kind: one.kind, title: one.name, from: 'docker', where: one.name, project: '', projectName: '', host: '', port: one.port, user: '', password: '', db: '', ssl: '', remote: false, container: one })
  }
  known = { at: Date.now(), projects: project, all: [...all.values()] }
  return known.all
}

// ---- SQL: where a statement ends, and whether it only reads

/**
 * Takes a text apart into its statements. `bare` is the same without comments and with nothing in the quotes, to look for words in.
 * @param {string} text @param {Kind} kind @returns {{ sql: string, bare: string }[]}
 */
function statementsIn(text, kind) {
  const mysql = kind === 'mysql'
  /** @type {{ sql: string, bare: string }[]} */
  const all = []
  let bare = ''
  let start = 0
  let at = 0
  const end = () => {
    const sql = text.slice(start, at).trim()
    if (bare.trim()) all.push({ sql, bare: bare.trim() })
    bare = ''
  }
  /** Goes past a quote that ends as it began. @param {string} quote @param {boolean} escapes */
  const past = (quote, escapes) => {
    at += 1
    for (; at < text.length; at += 1) {
      if (escapes && text[at] === '\\') at += 1
      else if (text[at] === quote) {
        if (text[at + 1] !== quote) break
        at += 1
      }
    }
    at += 1
  }
  while (at < text.length) {
    const here = text[at]
    const two = text.slice(at, at + 2)
    if (here === ';') {
      end()
      at += 1
      start = at
    } else if ((two === '--' && (!mysql || /\s/.test(text[at + 2] ?? ' '))) || (mysql && here === '#')) {
      const next = text.indexOf('\n', at)
      at = next < 0 ? text.length : next
      bare += ' '
    } else if (two === '/*') {
      // MySQL runs what stands in /*! … */, so it is no comment.
      const runs = mysql && /^\/\*M?!/.test(text.slice(at, at + 4))
      let depth = 0
      do {
        if (text.startsWith('/*', at)) {
          depth = mysql ? 1 : depth + 1
          at += 2
        } else if (text.startsWith('*/', at)) {
          depth -= 1
          at += 2
        } else at += 1
      } while (depth > 0 && at < text.length)
      bare += runs ? ' /*!*/ ' : ' '
    } else if (here === "'" || here === '"' || (mysql && here === '`')) {
      const from = at
      const escapes = here !== '`' && (mysql || (here === "'" && /(?:^|[^\w$])e$/i.test(text.slice(Math.max(0, at - 2), at))))
      past(here, escapes)
      // PostgreSQL goes on with a string on the next line, and by the rules it began with.
      for (let more; !mysql && here === "'" && (more = /^[ \t\f\v]*(?:--[^\n\r]*)?[\n\r](?:\s|--[^\n\r]*[\n\r])*(?=')/.exec(text.slice(at))); ) {
        at += more[0].length
        past(here, escapes)
      }
      bare += here === "'" || (mysql && here === '"') ? "''" : `"${text.slice(from + 1, at - 1).replace(/\W/g, '_')}"`
    } else if (!mysql && here === '$' && !/[\w$]/.test(text[at - 1] ?? '')) {
      const tag = /^\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/.exec(text.slice(at, at + 80))?.[0]
      if (!tag) {
        bare += here
        at += 1
      } else {
        const close = text.indexOf(tag, at + tag.length)
        at = close < 0 ? text.length : close + tag.length
        bare += "''"
      }
    } else {
      bare += here
      at += 1
    }
  }
  at = Math.min(at, text.length)
  end()
  return all
}

const firstWord = (/** @type {string} */ bare) => (/^[\s(]*([a-z]+)/i.exec(bare)?.[1] ?? '').toLowerCase()
const READS = new Set(['select', 'with', 'show', 'explain', 'describe', 'desc', 'values', 'table'])
/** The end of the read-only transaction, looked for in the quotes as well in case a statement was not taken apart as the database does it. */
const LEAVES = /;(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:commit|rollback|abort|end|set|reset|begin|start|discard|prepare)\b/i
/** The database itself refuses what writes. This keeps out what would take that back or go around it. @param {{ sql: string, bare: string }} statement */
const onlyReads = ({ sql, bare }) => !LEAVES.test(sql) && READS.has(firstWord(bare)) && !/\/\*!\*\/|\\|\bset_config\s*\(|\binto\s+(?:outfile|dumpfile)\b/i.test(bare)
/** What the programs would take as a command of their own instead of sending it. @param {{ bare: string }} statement */
const notSql = ({ bare }) => /\\/.test(bare) || /^(?:source|system|tee|notee|pager|nopager|edit|delimiter|connect|rehash|prompt)\b/i.test(bare)

/** @param {Kind} kind */
const quote = (kind) => ({
  text: (/** @type {string} */ value) => (kind === 'mysql' ? `'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'` : `'${value.replace(/'/g, "''")}'`),
  name: (/** @type {string} */ value) => (kind === 'mysql' ? `\`${value.replace(/`/g, '``')}\`` : `"${value.replace(/"/g, '""')}"`),
})

// ---- Asking

const NULL = '\u2400\u2400'
const MARK = '\u2402kettu\u2402'

/** @param {string} text @returns {Value[][]} */
function readCsv(text) {
  /** @type {Value[][]} */
  const rows = []
  /** @type {Value[]} */
  let row = []
  let at = 0
  while (at < text.length) {
    let value
    let quoted = false
    if (text[at] === '"') {
      quoted = true
      value = ''
      at += 1
      for (;;) {
        const next = text.indexOf('"', at)
        // It was cut off inside a value.
        if (next < 0) return rows
        value += text.slice(at, next)
        at = next + 1
        if (text[at] !== '"') break
        value += '"'
        at += 1
      }
    } else {
      const next = /[,\n]/g
      next.lastIndex = at
      const stop = next.exec(text)?.index
      if (stop === undefined) return rows
      value = text.slice(at, stop)
      at = stop
    }
    row.push(!quoted && value === NULL ? null : value)
    if (text[at] === '\n' || at >= text.length) {
      rows.push(row)
      row = []
    }
    at += 1
  }
  return rows
}
const STATUS = /^(?:INSERT \d+ \d+|(?:SELECT|UPDATE|DELETE|MERGE|COPY|MOVE|FETCH) \d+|[A-Z]{2,}(?: [A-Z]+){0,3})$/

const plainText = (/** @type {string} */ text) =>
  text.replace(/&(?:lt|gt|quot|amp|apos|#(\d+)|#x([\da-f]+));/gi, (all, decimal, hex) => (decimal ? String.fromCodePoint(Number(decimal)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ({ '&lt;': '<', '&gt;': '>', '&quot;': '"', '&amp;': '&', '&apos;': "'" })[all.toLowerCase()] ?? all))
/** What mysql --xml writes: a <resultset> for each answer. @param {string} text */
function readXml(text) {
  return text.split('<resultset ').slice(1).map((part) => {
    /** @type {string[]} */
    let columns = []
    /** @type {Value[][]} */
    const rows = []
    for (const [, body] of part.matchAll(/<row>([\s\S]*?)<\/row>/g)) {
      const cells = [...body.matchAll(/<field name="([^"]*)"(?: xsi:nil="true" \/>|>([\s\S]*?)<\/field>)/g)]
      if (rows.length === 0) columns = cells.map(([, name]) => plainText(name))
      rows.push(cells.map(([, , value]) => (value === undefined ? null : plainText(value))))
    }
    return { columns, rows }
  })
}

/** @param {string} said @param {Connection} connection */
function whatWentWrong(said, connection) {
  // MariaDB's program writes warnings and the whole statement before its error.
  const text = (connection.kind === 'mysql' ? said.slice(Math.max(0, said.lastIndexOf('\nERROR ') + 1)) : said)
    .split('\n')
    .filter((line) => line.trim() && !/^(?:mysql|mariadb): (?:\[Warning\]|Deprecated)/i.test(line))
    .join('\n')
    .replace(/^psql: error: /, '')
    .replace(/^(ERROR \d+ \(\w+\)) at line \d+/, '$1')
  const shown = clip((connection.password.length > 3 ? text.split(connection.password).join('•••') : text).trim(), 1500)
  if (/password authentication failed|access denied for user|no password supplied|no pg_hba\.conf entry|role ".*" does not exist/i.test(text)) return new Problem('password', shown)
  if (/could not translate host name|unknown (?:mysql|mariadb)? ?server host|nodename nor servname|name or service not known/i.test(text)) return new Problem('unknown', shown)
  if (/statement timeout|maximum statement execution time|max_statement_time/i.test(text)) return new Problem('slow', shown)
  if (/connection refused|can't connect to|timeout expired|timed out|server closed the connection|lost connection to|no such container|is not running|is the server running/i.test(text)) return new Problem('refused', shown)
  return new Problem('said', shown.replace(/^ERROR:\s+/, ''))
}

/** Inside a container without an address: it knows its own user and password, and they stay there. */
const INSIDE = {
  postgres: 'd=$1; shift; exec psql -U "${POSTGRES_USER:-postgres}" -d "${d:-${POSTGRES_DB:-${POSTGRES_USER:-postgres}}}" "$@"',
  mysql: [
    'd=${1:-${MARIADB_DATABASE:-$MYSQL_DATABASE}}; shift; c=$(command -v mariadb || command -v mysql); p=${MARIADB_ROOT_PASSWORD:-$MYSQL_ROOT_PASSWORD}; u=root',
    'if [ -z "$p" ] && [ -n "${MARIADB_USER:-$MYSQL_USER}" ]; then u=${MARIADB_USER:-$MYSQL_USER}; p=${MARIADB_PASSWORD:-$MYSQL_PASSWORD}; fi',
    'MYSQL_PWD=$p; export MYSQL_PWD; exec "$c" --user="$u" ${d:+--database="$d"} "$@"',
  ].join('; '),
}
const INSIDE_MYSQL = 'c=$(command -v mariadb || command -v mysql); exec "$c" "$@"'

/**
 * Asks a database one statement after the other, all in one session. Each gives one result; the first that fails ends it.
 * @param {Connection} connection @param {string} db Another database on the same server; its own when empty.
 * @param {{ sql: string }[]} statements @param {{ write?: boolean, seconds?: number }} [options]
 * @returns {Promise<{ results: Result[], error: Problem | null }>}
 */
async function run(connection, db, statements, { write = false, seconds = 30 } = {}) {
  const { kind, container } = connection
  const database = db || connection.db
  const own = connection.from !== 'docker'
  const local = own && !(container && !LOCAL.test(connection.host)) ? await programOf(kind) : ''
  if (!local && !container) throw new Problem(kind === 'postgres' ? 'noPsql' : 'noMysql')
  const host = local ? connection.host : '127.0.0.1'
  const port = local ? connection.port : (container?.inside ?? PORT[kind])
  /** @type {Record<string, string>} */
  const env = {}
  /** @type {string[]} */
  let args
  let input = ''
  if (kind === 'postgres') {
    const before = write ? [] : [`begin read only; set local standard_conforming_strings = on; set local statement_timeout = ${seconds * SECOND}`]
    args = ['-X', '-w', '--csv', '-v', 'ON_ERROR_STOP=1', '-P', `null=${NULL}`]
    for (const sql of before) args.push('-c', sql, '-c', `\\echo ${MARK}`)
    for (const { sql } of statements) args.push('-c', sql, '-c', `\\echo ${MARK}`)
    if (own) Object.assign(env, { PGHOST: host, PGPORT: String(port), PGCONNECT_TIMEOUT: '8', PGAPPNAME: 'Kettu', ...(connection.user ? { PGUSER: connection.user } : {}), ...(database ? { PGDATABASE: database } : {}), ...(connection.password ? { PGPASSWORD: connection.password } : {}), ...(local && connection.ssl ? { PGSSLMODE: connection.ssl } : {}) })
    env.PGCLIENTENCODING = 'UTF8'
  } else {
    // A server may ask this program for files of this computer; it gets none.
    args = ['--default-character-set=utf8mb4', '--local-infile=0', '--connect-timeout=8', '--skip-auto-rehash', '--batch', '--xml', '--binary-mode']
    if (own) {
      // By its name it would be asked through a socket, whatever the port says.
      args.push(`--host=${/^localhost$/i.test(host) ? '127.0.0.1' : host}`, `--port=${port}`, ...(connection.user ? [`--user=${connection.user}`] : []), ...(database ? [`--database=${database}`] : []))
      if (connection.password) env.MYSQL_PWD = connection.password
    }
    const mark = `select row_count() as \`${MARK}\`;\n`
    input = [
      "set session sql_mode = replace(@@sql_mode, 'NO_BACKSLASH_ESCAPES', '');\n",
      ...(write ? [] : [`set session transaction read only;\n/*!50708 set session max_execution_time = ${seconds * SECOND} */;\n/*M!100101 set session max_statement_time = ${seconds} */;\nstart transaction read only;\n`]),
      ...statements.map(({ sql }) => `${sql}\n;\n${mark}`),
    ].join('')
  }
  let command = local
  if (!local && container) {
    command = await programOf('docker')
    const inner = own ? (kind === 'postgres' ? ['psql', ...args] : ['sh', '-c', INSIDE_MYSQL, 'sh', ...args]) : ['sh', '-c', INSIDE[kind], 'sh', database, ...args]
    args = ['exec', '-i', ...Object.keys(env).flatMap((name) => ['-e', name]), container.name, ...inner]
  }
  const { out, err, cut, late } = await collect({ command, args, env, input, seconds: seconds + 12 }).catch((error) => {
    found.delete(local ? kind : 'docker')
    throw new Problem('said', messageOf(error))
  })
  /** @type {Result[]} */
  const results = []
  if (kind === 'postgres') {
    const parts = out.split(`${MARK}\n`).slice(write ? 0 : 1)
    parts.slice(0, statements.length).forEach((part, at) => {
      if (!part && at === parts.length - 1) return
      const last = part.trimEnd().split('\n').pop() ?? ''
      const status = STATUS.test(last) && !cut ? last : ''
      const rest = status ? part.slice(0, part.trimEnd().length - last.length) : part
      const [columns, ...rows] = readCsv(rest)
      results.push({ columns: (columns ?? []).map(String), rows, cut: cut && at === parts.length - 1, status: columns ? '' : status })
    })
  } else {
    /** @type {Result} */
    let result = { columns: [], rows: [], cut: false, status: '' }
    for (const { columns, rows } of readXml(out)) {
      if (columns[0] === MARK) {
        const changed = Number(rows[0]?.[0] ?? -1)
        results.push({ ...result, status: result.columns.length === 0 && changed >= 0 ? `${changed}` : '' })
        result = { columns: [], rows: [], cut: false, status: '' }
      } else result = { columns, rows, cut: false, status: '' }
    }
    if (cut) results.push({ ...result, cut: true })
  }
  const complete = cut || results.length >= statements.length
  return { results, error: late ? new Problem('slow') : complete ? null : whatWentWrong(err, connection) }
}

/** For the questions of the plugin itself, which all have to be answered. @param {Connection} connection @param {string} db @param {string[]} questions @param {number} [seconds] */
async function look(connection, db, questions, seconds = 15) {
  const { results, error } = await run(connection, db, questions.map((sql) => ({ sql })), { seconds })
  if (error) throw error
  return results
}

// ---- What a database holds

/** @type {Map<string, { at: number, tables: Table[], databases: string[] }>} */
const lists = new Map()

/** @param {Connection} connection @param {string} db @param {boolean} [again] */
async function tablesOf(connection, db, again = false) {
  const key = `${connection.id}\n${db}`
  const kept = lists.get(key)
  if (kept && !again && Date.now() - kept.at < 60 * SECOND) return kept
  const { text } = quote(connection.kind)
  const database = db || connection.db
  const [tables, databases] =
    connection.kind === 'postgres'
      ? await look(connection, db, [
          `select n.nspname, c.relname, case when c.relkind in ('v','m') then 'view' when c.relkind = 'f' then 'other' else 'table' end, greatest(c.reltuples, -1)::bigint, case when c.relkind in ('r','m') then pg_total_relation_size(c.oid) else -1 end, coalesce(obj_description(c.oid, 'pg_class'), '')
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where c.relkind in ('r','p','v','m','f') and n.nspname not in ('pg_catalog','information_schema') and n.nspname !~ '^pg_(toast|temp)' and coalesce(to_jsonb(c)->>'relispartition', 'false') = 'false' and has_schema_privilege(n.oid, 'usage')
           order by n.nspname <> 'public', n.nspname, c.relname limit ${MOST_TABLES}`,
          'select datname from pg_database where datallowconn and not datistemplate order by 1',
        ])
      : await look(connection, db, [
          `select table_schema, table_name, if(table_type like '%VIEW%', 'view', 'table'), coalesce(table_rows, -1), coalesce(data_length + index_length, -1), if(table_type like '%VIEW%', '', table_comment)
           from information_schema.tables where table_schema not in ('mysql','information_schema','performance_schema','sys') ${database ? `and table_schema = ${text(database)}` : ''}
           order by 1, 2 limit ${MOST_TABLES}`,
          "select schema_name from information_schema.schemata where schema_name not in ('mysql','information_schema','performance_schema','sys') order by 1",
        ])
  const list = {
    at: Date.now(),
    tables: tables.rows.map(([schema, name, kind, rows, bytes, comment]) => ({ schema: schema ?? '', name: name ?? '', kind: /** @type {Table['kind']} */ (kind), rows: Number(rows ?? -1), bytes: Number(bytes ?? -1), comment: comment ?? '' })),
    databases: databases.rows.map(([name]) => name ?? ''),
  }
  lists.set(key, list)
  return list
}

const listIn = (/** @type {Value} */ json) => {
  try {
    const list = JSON.parse(json ?? '[]')
    return Array.isArray(list) ? list.map(String) : []
  } catch {
    return []
  }
}

/** @param {Connection} connection @param {string} db @param {string} schema @param {string} table @returns {Promise<Structure>} */
async function structureOf(connection, db, schema, table) {
  const { text, name } = quote(connection.kind)
  if (connection.kind === 'postgres') {
    const self = `${text(`${name(schema)}.${name(table)}`)}::regclass`
    const names = (/** @type {string} */ keys, /** @type {string} */ relation) => `(select json_agg(a.attname order by k.n) from unnest(${keys}) with ordinality k(num, n) join pg_attribute a on a.attrelid = ${relation} and a.attnum = k.num)`
    const [columns, indexes, constraints, view] = await look(connection, db, [
      `select a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, coalesce(pg_get_expr(d.adbin, d.adrelid), ''), coalesce(to_jsonb(a)->>'attidentity', ''), coalesce(to_jsonb(a)->>'attgenerated', ''), coalesce(col_description(a.attrelid, a.attnum), ''), t.typcategory, t.typname
       from pg_attribute a join pg_type t on t.oid = a.atttypid left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where a.attrelid = ${self} and a.attnum > 0 and not a.attisdropped order by a.attnum`,
      `select i.relname, x.indisprimary, x.indisunique, pg_get_indexdef(x.indexrelid), ${names('x.indkey::int2[]', 'x.indrelid')}
       from pg_index x join pg_class i on i.oid = x.indexrelid where x.indrelid = ${self} order by not x.indisprimary, i.relname`,
      `select c.conname, c.contype, pg_get_constraintdef(c.oid), c.conrelid = ${self}, sn.nspname, sc.relname, tn.nspname, tc.relname, ${names('c.conkey', 'c.conrelid')}, ${names('c.confkey', 'c.confrelid')}
       from pg_constraint c join pg_class sc on sc.oid = c.conrelid join pg_namespace sn on sn.oid = sc.relnamespace left join pg_class tc on tc.oid = c.confrelid left join pg_namespace tn on tn.oid = tc.relnamespace
       where c.contype in ('f','c') and (c.conrelid = ${self} or c.confrelid = ${self}) order by c.conname`,
      `select pg_get_viewdef(c.oid, true) from pg_class c where c.oid = ${self} and c.relkind in ('v','m')`,
    ])
    const links = constraints.rows.filter(([, kind]) => kind === 'f')
    return {
      columns: columns.rows.map(([column, type, filled, fallback, identity, generated, comment, category, base]) => ({
        name: column ?? '', type: type ?? '', nullable: filled !== 't', fallback: fallback ?? '', extra: generated ? 'generated' : identity ? 'identity' : '', comment: comment ?? '',
        sort: base === 'bytea' ? 'bytes' : category === 'N' ? 'number' : 'text', base: base ?? '',
      })),
      indexes: indexes.rows.map(([index, primary, unique, about, keys]) => ({ name: index ?? '', primary: primary === 't', unique: unique === 't', about: about ?? '', columns: listIn(keys) })),
      links: links.filter((row) => row[3] === 't').map(([link, , , , , , toSchema, toTable, keys, to]) => ({ name: link ?? '', columns: listIn(keys), schema: toSchema ?? '', table: toTable ?? '', to: listIn(to) })),
      linkedBy: links.filter((row) => `${row[6]}.${row[7]}` === `${schema}.${table}`).map(([link, , , , fromSchema, fromTable, , , keys, to]) => ({ name: link ?? '', columns: listIn(keys), schema: fromSchema ?? '', table: fromTable ?? '', to: listIn(to) })),
      checks: constraints.rows.filter(([, kind]) => kind === 'c').map((row) => row[2] ?? ''),
      definition: view.rows[0]?.[0] ?? '',
      key: listIn(indexes.rows.find(([, primary]) => primary === 't')?.[4] ?? null),
    }
  }
  const here = `table_schema = ${text(schema)} and table_name = ${text(table)}`
  const [columns, indexes, links, view] = await look(connection, db, [
    `select column_name, column_type, is_nullable, nullif(column_default, 'NULL'), extra, column_comment, data_type from information_schema.columns where ${here} order by ordinal_position`,
    `select index_name, non_unique, column_name, index_type from information_schema.statistics where ${here} order by index_name <> 'PRIMARY', index_name, seq_in_index`,
    `select constraint_name, table_schema, table_name, column_name, referenced_table_schema, referenced_table_name, referenced_column_name from information_schema.key_column_usage
     where referenced_table_name is not null and ((${here}) or (referenced_table_schema = ${text(schema)} and referenced_table_name = ${text(table)})) order by table_schema, table_name, constraint_name, ordinal_position`,
    `select view_definition from information_schema.views where ${here}`,
  ])
  /** @type {Map<string, Index>} */
  const byName = new Map()
  for (const [index, several, column, type] of indexes.rows) {
    const one = byName.get(index ?? '') ?? { name: index ?? '', columns: [], unique: several === '0', primary: index === 'PRIMARY', about: (type ?? '').toLowerCase() }
    one.columns.push(column ?? '(…)')
    byName.set(index ?? '', one)
  }
  const grouped = (/** @type {Value[][]} */ rows, /** @type {boolean} */ out) => {
    /** @type {Map<string, Link>} */
    const all = new Map()
    for (const [link, fromSchema, fromTable, column, toSchema, toTable, to] of rows) {
      const id = `${fromSchema}.${fromTable}.${link}`
      const one = all.get(id) ?? { name: link ?? '', columns: [], schema: (out ? toSchema : fromSchema) ?? '', table: (out ? toTable : fromTable) ?? '', to: [] }
      one.columns.push(column ?? '')
      one.to.push(to ?? '')
      all.set(id, one)
    }
    return [...all.values()]
  }
  return {
    columns: columns.rows.map(([column, type, nullable, fallback, extra, comment, base]) => ({
      name: column ?? '', type: type ?? '', nullable: nullable === 'YES', fallback: fallback ?? '', extra: (extra ?? '').replace(/\bDEFAULT_GENERATED\b/i, '').trim().toLowerCase(), comment: comment ?? '',
      sort: /blob|binary/i.test(base ?? '') ? 'bytes' : /int|decimal|float|double|^year$/i.test(base ?? '') ? 'number' : 'text', base: (base ?? '').toLowerCase(),
    })),
    indexes: [...byName.values()],
    links: grouped(links.rows.filter((row) => row[1] === schema && row[2] === table), true),
    linkedBy: grouped(links.rows.filter((row) => row[4] === schema && row[5] === table), false),
    checks: [],
    definition: view.rows[0]?.[0] ?? '',
    key: byName.get('PRIMARY')?.columns ?? [],
  }
}

/** @typedef {{ schema: string, table: string, where?: string, sort?: string, descending?: boolean, offset?: number }} Wanted */

/** How a value is asked for: a text by its start, bytes by how many they are. @param {Kind} kind @param {Column} column @param {number} most */
function shown(kind, column, most) {
  const own = quote(kind).name(column.name)
  if (kind === 'postgres') return column.sort === 'bytes' ? `octet_length(${own})::text` : `left(${own}::text, ${most})`
  if (column.sort === 'bytes') return `length(${own})`
  if (column.sort === 'number' || /^(?:date|time|datetime|timestamp)$/.test(column.base)) return own
  if (column.base === 'bit') return `${own} + 0`
  if (/^(?:geometry|point|linestring|polygon|multi\w+|geom\w*collection)$/.test(column.base)) return `left(st_astext(${own}), ${most})`
  return `left(cast(${own} as char), ${most})`
}
/** @param {Kind} kind @param {Structure} structure @param {Wanted} wanted */
function tail(kind, structure, { schema, table, where = '', sort = '', descending = false }) {
  const { name } = quote(kind)
  const by = structure.columns.some((column) => column.name === sort) ? [`${name(sort)}${descending ? ' desc' : ''}`] : []
  // The key as well, so that rows with the same value keep their place from page to page.
  const order = [...by, ...structure.key.filter((column) => column !== sort && column !== '(…)').map(name)]
  return `from ${name(schema)}.${name(table)}${where.trim() ? `\nwhere (${where.trim()}\n)` : ''}${order.length > 0 ? `\norder by ${order.join(', ')}` : ''}`
}
/** One condition and nothing after it. @param {Kind} kind @param {string} where */
function checkWhere(kind, where) {
  if (!where.trim()) return
  const all = statementsIn(`select 1 where (${where}\n)`, kind)
  if (all.length !== 1 || !onlyReads(all[0])) throw new Problem('filter')
}

/** @param {Connection} connection @param {string} db @param {Wanted} wanted @param {number} [count] */
async function rowsOf(connection, db, wanted, count = PER_PAGE) {
  const { kind } = connection
  checkWhere(kind, wanted.where ?? '')
  const structure = await structureOf(connection, db, wanted.schema, wanted.table)
  if (structure.columns.length === 0) throw new Problem('said', `There is no table ${wanted.schema}.${wanted.table}`)
  const offset = Math.max(0, Math.floor(wanted.offset ?? 0))
  const columns = structure.columns.map((column, at) => `${shown(kind, column, CLIP + 1)} as c${at}`)
  const [{ rows }] = await look(connection, db, [`select ${columns.join(', ')}\n${tail(kind, structure, wanted)}\nlimit ${count + 1} offset ${offset}`], 30)
  return { structure, offset, rows: rows.slice(0, count), more: rows.length > count }
}

// ---- The page

/** @param {unknown} error @param {string} locale */
function told(error, locale) {
  const problem = error instanceof Problem ? error : new Problem('said', messageOf(error))
  return { kind: problem.kind, title: PROBLEMS[problem.kind][locale === 'zh-CN' ? 1 : 0], detail: problem.detail }
}
/** What the page may know of a connection: never the password. @param {Connection} connection */
const about = ({ id, kind, title, from, where, project, projectName, host, port, user, db, remote, container }) => ({ id, kind, title, from, where, project, projectName, host, port, user, db, remote, container: container?.name ?? '' })

/** @param {string} id @param {string} project */
async function connectionOf(id, project) {
  const connection = (await connections({ project })).find((one) => one.id === id) ?? (await connections({ project, again: true })).find((one) => one.id === id)
  if (!connection) throw new Problem('gone')
  return connection
}

/** The last results of the pages that are open, for the whole of a value. @type {Map<string, Result[]>} */
const last = new Map()
/** The most rows and characters of a result that go to a page. */
const MOST_ROWS = 500
const MOST_MESSAGE = 700_000

/** @param {Result} result @param {number} [room] */
function forPage({ columns, rows, cut, status }, room = MOST_MESSAGE) {
  /** @type {(Value | { t: string, n: number })[][]} */
  const some = []
  for (const row of rows.slice(0, MOST_ROWS)) {
    const cells = row.map((value) => (value !== null && value.length > CLIP ? { t: value.slice(0, CLIP), n: value.length } : value))
    room -= cells.reduce((sum, cell) => sum + (cell === null ? 5 : typeof cell === 'string' ? cell.length + 3 : cell.t.length + 20), 10)
    if (room < 0 && some.length > 0) break
    some.push(cells)
  }
  return { columns, rows: some, count: rows.length, cut, status }
}

const HISTORY = 50
/** @param {string} connection @param {string} sql */
async function remember(connection, sql) {
  if (sql.length > 5000) return
  const all = /** @type {{ connection: string, sql: string }[]} */ ((await kettu.call('storage.get', 'history')) ?? [])
  await kettu.call('storage.set', 'history', [{ connection, sql }, ...all.filter((one) => one.connection !== connection || one.sql !== sql)].slice(0, HISTORY))
}

/** @type {Record<string, (said: any, project: string) => Promise<object>>} */
const ANSWERS = {
  async connections({ again }, project) {
    const all = await connections({ project, again: again === true })
    return { all: all.map(about), history: (await kettu.call('storage.get', 'history')) ?? [], look: await kettu.call('storage.get', 'look') }
  },
  async tables({ connection, db, again }, project) {
    const { tables, databases } = await tablesOf(await connectionOf(connection, project), db, again === true)
    return { tables, databases }
  },
  async rows({ connection, db, wanted }, project) {
    const { structure, offset, rows, more } = await rowsOf(await connectionOf(connection, project), db, wanted)
    return { ...forPage({ columns: [], rows, cut: false, status: '' }), columns: structure.columns, key: structure.key, links: structure.links, offset, more }
  },
  async count({ connection, db, wanted }, project) {
    const one = await connectionOf(connection, project)
    checkWhere(one.kind, wanted.where ?? '')
    const { name } = quote(one.kind)
    const where = (wanted.where ?? '').trim()
    // A large table may take long to count. Then the page keeps the estimate.
    const [{ rows }] = await look(one, db, [`select count(*) from ${name(wanted.schema)}.${name(wanted.table)}${where ? `\nwhere (${where}\n)` : ''}`], 5)
    return { count: Number(rows[0]?.[0] ?? 0) }
  },
  async structure({ connection, db, wanted }, project) {
    return { structure: await structureOf(await connectionOf(connection, project), db, wanted.schema, wanted.table) }
  },
  /** The whole of one value of a table. */
  async cell({ connection, db, wanted, column }, project) {
    const one = await connectionOf(connection, project)
    checkWhere(one.kind, wanted.where ?? '')
    const structure = await structureOf(one, db, wanted.schema, wanted.table)
    const asked = structure.columns.find(({ name }) => name === column)
    if (!asked) throw new Problem('gone')
    const value = asked.sort === 'bytes' ? (one.kind === 'postgres' ? `encode(substring(${quote(one.kind).name(column)} from 1 for 4096), 'hex')` : `lower(hex(left(${quote(one.kind).name(column)}, 4096)))`) : shown(one.kind, asked, 200_000)
    const [{ rows }] = await look(one, db, [`select ${value} as c0\n${tail(one.kind, structure, wanted)}\nlimit 1 offset ${Math.max(0, Math.floor(wanted.offset ?? 0))}`])
    return { value: rows[0]?.[0] ?? null, bytes: asked.sort === 'bytes' }
  },
  async run({ connection, db, sql, write, frame }, project) {
    const one = await connectionOf(connection, project)
    const statements = statementsIn(String(sql), one.kind)
    if (statements.length === 0) return { results: [] }
    if (statements.length > 100) throw new Problem('many')
    const odd = statements.find(notSql)
    if (odd) throw new Problem('command', clip(odd.sql, 80))
    const writes = statements.filter((statement) => !onlyReads(statement))
    // Asked for first: nothing of it has run by then.
    const agreed = write === true
    if (writes.length > 0 && !agreed) return { confirm: writes.slice(0, 3).map(({ sql: text }) => clip(text.replace(/\s+/g, ' '), 200)), writes: writes.length }
    const started = Date.now()
    const { results, error } = await run(one, db, statements, { write: agreed, seconds: agreed ? 600 : 60 })
    // A function a SELECT calls may write as well.
    if (error && !agreed && /read[- ]only transaction/i.test(error.detail)) return { confirm: statements.slice(0, 3).map(({ sql: text }) => clip(text.replace(/\s+/g, ' '), 200)), writes: statements.length, hidden: true }
    if (agreed) lists.clear()
    await remember(connection, String(sql).trim())
    last.delete(frame)
    last.set(frame, results)
    for (const old of [...last.keys()].slice(0, -3)) last.delete(old)
    return { results: results.map((result) => forPage(result, MOST_MESSAGE / results.length)), took: Date.now() - started, ...(error ? { failed: error, at: results.length } : {}) }
  },
  /** The whole of one value of the last results. */
  async value({ result, row, column, frame }) {
    return { value: clip(last.get(frame)?.[result]?.rows[row]?.[column] ?? '', 300_000), bytes: false }
  },
  async csv({ result, frame }) {
    const one = last.get(frame)?.[result]
    if (!one) throw new Problem('gone')
    const field = (/** @type {Value} */ value) => (value === null ? '' : /[",\n\r]/.test(value) || value === '' ? `"${value.replace(/"/g, '""')}"` : value)
    let text = `${one.columns.map(field).join(',')}\n`
    let rows = 0
    for (const row of one.rows) {
      const next = `${row.map(field).join(',')}\n`
      if (text.length + next.length > 900_000) break
      text += next
      rows += 1
    }
    return { text, rows, all: one.rows.length }
  },
  async look({ look: value }) {
    await kettu.call('storage.set', 'look', value ?? null)
    return {}
  },
  async clear({ connection }) {
    const all = /** @type {{ connection: string }[]} */ ((await kettu.call('storage.get', 'history')) ?? [])
    await kettu.call('storage.set', 'history', all.filter((one) => one.connection !== connection))
    return {}
  },
}

kettu.on('ui.message', async ({ frame, message, locale, context }) => {
  const said = /** @type {any} */ (message)
  const answer = ANSWERS[said?.type]
  if (!answer) return
  const to = { view: 'databases', frame }
  const project = context?.project?.projectKey ?? context?.session?.projectKey ?? ''
  try {
    const { failed, ...rest } = /** @type {any} */ (await answer({ ...said, frame }, project))
    await kettu.call('ui.postMessage', { type: said.type, id: said.id, ...rest, ...(failed ? { failed: told(failed, locale) } : {}) }, to)
  } catch (error) {
    await kettu.call('ui.postMessage', { type: said.type, id: said.id, error: told(error, locale) }, to)
  }
})

// ---- For agents: they only ever read

/** @typedef {{ session?: string }} Caller */
/** @param {Caller} caller */
async function projectOf({ session }) {
  const info = session ? await kettu.call('sessions.get', session).catch(() => null) : null
  return info?.projectKey ?? ''
}
const mayAsk = async () => String((await kettu.call('settings.get', 'agents')) ?? 'local')

/** @param {string} wanted @param {Caller} caller */
async function connectionFor(wanted, caller) {
  const may = await mayAsk()
  if (may === 'off') throw new Error('The user turned off database access for agents in the settings of the plugin Databases.')
  const project = await projectOf(caller)
  const all = await connections({ project })
  const usable = all.filter(({ remote }) => may === 'all' || !remote)
  const asked = wanted.trim().toLowerCase()
  const own = usable.filter((one) => one.project !== '' && one.project === project)
  const some = asked
    ? [all.filter(({ id }) => id.toLowerCase() === asked), all.filter(({ title }) => title.toLowerCase() === asked), all.filter(({ title, where, container }) => `${title} ${where} ${container?.name ?? ''}`.toLowerCase().includes(asked))].find((list) => list.length > 0) ?? []
    : own.length > 0 ? own : usable
  if (some.length === 1) {
    if (may !== 'all' && some[0].remote) throw new Error(`${some[0].title} runs on ${some[0].host}, not on this computer. Agents may only read such a database when the user allows it in the settings of the plugin Databases.`)
    return some[0]
  }
  if (all.length === 0) throw new Error('No database was found: no address in the .env files of the project, no running container, none in the settings of the plugin Databases.')
  throw new Error(`${some.length === 0 ? `There is no database "${clip(wanted, 80)}".` : 'Say which database.'} These are there: ${(some.length > 0 ? some : all).slice(0, 15).map(({ id, title }) => `${title} (${id})`).join(', ')}.`)
}
/** An error an agent can work with. @template T @param {() => Promise<T>} work */
async function plainly(work) {
  try {
    return await work()
  } catch (error) {
    if (error instanceof Problem && (error.kind === 'noPsql' || error.kind === 'noMysql')) throw new Error(`${error.message}. It is needed to reach a database that runs in no container here.`)
    throw error instanceof Error ? new Error(error.message) : error
  }
}

exports.list_databases = (/** @type {object} */ _given, /** @type {Caller} */ caller = {}) =>
  plainly(async () => {
    const may = await mayAsk()
    const project = await projectOf(caller)
    const all = await connections({ project, again: true })
    return {
      databases: all.map((one) => ({
        id: one.id,
        name: one.title,
        type: one.kind === 'postgres' ? 'PostgreSQL' : 'MySQL or MariaDB',
        found_in: one.from === 'env' ? `${one.projectName}: ${one.where}` : one.from === 'docker' ? `container ${one.where}` : 'the settings of the plugin',
        ...(one.host ? { host: `${one.host}:${one.port}` } : {}),
        ...(one.project && one.project === project ? { of_this_project: true } : {}),
        may_be_read: may === 'all' || (may === 'local' && !one.remote),
      })),
      ...(all.length === 0 ? { note: 'None was found: no address in the .env files of a project, no running container, none in the settings of the plugin Databases.' } : {}),
    }
  })

/** What a structure is, short enough to be read with many others. @param {Structure} structure */
const forAgent = ({ columns, indexes, links, linkedBy, checks, definition }) => ({
  columns: columns.map(({ name, type, nullable, fallback, extra, comment }) => [name, type, nullable ? '' : 'not null', fallback ? `default ${clip(fallback, 200)}` : '', extra, comment ? `-- ${clip(comment, 300)}` : ''].filter(Boolean).join(' ')),
  indexes: indexes.map(({ name, columns: keys, unique, primary }) => `${primary ? 'primary key' : unique ? 'unique' : 'index'} ${name} (${keys.join(', ')})`),
  ...(links.length > 0 ? { foreign_keys: links.map(({ columns: keys, schema, table, to }) => `${keys.join(', ')} -> ${schema}.${table} (${to.join(', ')})`) } : {}),
  ...(linkedBy.length > 0 ? { referenced_by: linkedBy.map(({ columns: keys, schema, table, to }) => `${schema}.${table} (${keys.join(', ')}) -> ${to.join(', ')}`) } : {}),
  ...(checks.length > 0 ? { checks: checks.map((check) => clip(check, 300)) } : {}),
  ...(definition ? { definition: clip(definition, 6000) } : {}),
})
/** @param {Table[]} tables @param {string} wanted */
function tableIn(tables, wanted) {
  const exact = tables.find(({ schema, name }) => name === wanted || `${schema}.${name}` === wanted)
  const asked = wanted.trim().replace(/["`]/g, '').toLowerCase()
  const some = exact ? [exact] : tables.filter(({ schema, name }) => `${schema}.${name}`.toLowerCase() === asked)
  const all = some.length > 0 ? some : tables.filter(({ name }) => name.toLowerCase() === asked)
  if (all.length === 1) return all[0]
  const near = all.length > 0 ? all : tables.filter(({ name }) => name.toLowerCase().includes(asked))
  throw new Error(`${all.length > 1 ? `Several tables are called "${clip(wanted, 80)}"` : `There is no table "${clip(wanted, 80)}"`}.${near.length > 0 ? ` These are close: ${near.slice(0, 20).map(({ schema, name }) => `${schema}.${name}`).join(', ')}.` : ''}`)
}

exports.describe_database = (/** @type {{ database?: string, table?: string, db?: string }} */ { database = '', table = '', db = '' } = {}, /** @type {Caller} */ caller = {}) =>
  plainly(async () => {
    const connection = await connectionFor(database, caller)
    const { tables, databases } = await tablesOf(connection, db, true)
    if (table.trim()) {
      const one = tableIn(tables, table)
      return { database: connection.id, table: `${one.schema}.${one.name}`, ...(one.comment ? { comment: one.comment } : {}), ...forAgent(await structureOf(connection, db, one.schema, one.name)) }
    }
    const other = databases.filter((name) => name !== (db || connection.db))
    return {
      database: connection.id,
      tables: tables.slice(0, 400).map(({ schema, name, kind, rows, comment }) => `${schema}.${name}${kind === 'view' ? ' (view)' : rows >= 0 ? ` (about ${rows} rows)` : ''}${comment ? ` -- ${clip(comment, 150)}` : ''}`),
      ...(tables.length > 400 ? { more_tables: tables.length - 400 } : {}),
      ...(other.length > 0 ? { other_databases_on_this_server: other.slice(0, 50) } : {}),
      note: 'Name a table for its columns, keys and references.',
    }
  })

exports.query_database = (/** @type {{ sql: string, database?: string, db?: string, limit?: number }} */ { sql, database = '', db = '', limit = 50 }, /** @type {Caller} */ caller = {}) =>
  plainly(async () => {
    const connection = await connectionFor(database, caller)
    const statements = statementsIn(sql, connection.kind)
    if (statements.length !== 1) throw new Error(statements.length === 0 ? 'There is no statement.' : 'Give one statement at a time.')
    if (!onlyReads(statements[0])) throw new Error('This tool only reads: SELECT, WITH, SHOW, EXPLAIN, DESCRIBE, VALUES or TABLE. Ask the user to run a statement that changes something, on the page Databases.')
    const { results, error } = await run(connection, db, statements, { seconds: 30 })
    if (error) throw error
    const { columns, rows, cut } = results[0] ?? { columns: [], rows: [], cut: false }
    let room = 60_000
    const some = []
    for (const row of rows.slice(0, Math.min(500, Math.max(1, Math.floor(limit))))) {
      const cells = row.map((value) => (value === null ? null : clip(value, 1000)))
      room -= JSON.stringify(cells).length
      if (room < 0 && some.length > 0) break
      some.push(cells)
    }
    return {
      database: connection.id,
      columns,
      rows: some,
      ...(some.length < rows.length || cut ? { note: `These are the first ${some.length} of ${cut ? 'more than ' : ''}${rows.length} rows. Add a LIMIT, a WHERE or an aggregate for less.` } : {}),
    }
  })

// ---- @ in the composer: what a table looks like

/** Short and always the same, as an id with a long address in it would be refused. @param {string} text */
function hash(text) {
  let value = 0x811c9dc5
  for (let at = 0; at < text.length; at += 1) value = Math.imul(value ^ text.charCodeAt(at), 0x01000193) >>> 0
  return value.toString(36)
}
kettu.on('mention.search', async ({ query }) => {
  const typed = query.trim().toLowerCase()
  const all = (await connections().catch(() => [])).filter(({ remote }) => !remote).slice(0, 6)
  const some = await Promise.all(all.map(async (connection) => ({ connection, tables: (await tablesOf(connection, '').catch(() => null))?.tables ?? [] })))
  return {
    items: some
      .flatMap(({ connection, tables }) => tables.map((table) => ({ connection, table })))
      .filter(({ connection, table }) => `${table.schema}.${table.name} ${connection.title}`.toLowerCase().includes(typed))
      .map(({ connection, table }) => ({ connection, table, id: `${hash(connection.id)}:${table.schema}.${table.name}` }))
      .filter(({ id }) => id.length <= 128)
      .slice(0, 20)
      .map(({ connection, table, id }) => ({ id, title: table.name, subtitle: [connection.title, connection.kind === 'postgres' ? 'PostgreSQL' : 'MySQL', ['public', connection.db].includes(table.schema) ? '' : table.schema].filter(Boolean).join(' · '), icon: /** @type {const} */ ('database'), word: table.name.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 40) })),
  }
})
kettu.on('mention.content', async ({ item }) => {
  const at = item.indexOf(':')
  const connection = (await connections()).find(({ id }) => hash(id) === item.slice(0, at))
  if (!connection) throw new Problem('gone')
  const table = (await tablesOf(connection, '')).tables.find(({ schema, name }) => `${schema}.${name}` === item.slice(at + 1))
  if (!table) throw new Problem('gone')
  const facts = forAgent(await structureOf(connection, '', table.schema, table.name))
  const lines = Object.entries(facts).flatMap(([key, value]) => ['', `${key.replace(/_/g, ' ')}:`, ...(Array.isArray(value) ? value.map((one) => `- ${one}`) : [value])])
  return { title: table.name, text: clip(`${connection.kind === 'postgres' ? 'PostgreSQL' : 'MySQL'} table ${table.schema}.${table.name} in the database ${connection.title}${table.comment ? ` (${table.comment})` : ''}\n${lines.join('\n')}`, 15_900) }
})

// ---- The plain pages, for where the page of its own is not shown

/** @type {Record<'en' | 'zh-CN', Record<string, string>>} */
const TEXT = {
  en: {
    none: 'No database was found', noneText: 'It looks for DATABASE_URL and the like in the .env files of your projects, and for running containers. You can add addresses in the settings of this plugin.',
    remote: 'Remote', view: 'View', about: 'about {rows} rows', noTables: 'No tables yet', columns: 'Columns', column: 'Column', type: 'Type', facts: 'More', rows: 'First rows', again: 'Try again', noRows: 'No rows',
  },
  'zh-CN': {
    none: '没有找到数据库', noneText: '会查找项目 .env 文件里的 DATABASE_URL 等地址，以及正在运行的容器。也可以在插件设置里填写地址。',
    remote: '远程', view: '视图', about: '约 {rows} 行', noTables: '还没有数据表', columns: '列', column: '列', type: '类型', facts: '说明', rows: '前几行', again: '重试', noRows: '没有数据',
  },
}
/** @param {string} view @param {Record<string, string>} params @param {string} locale @param {string} project @returns {Promise<PageBlock[]>} */
async function plainPage(view, params, locale, project) {
  const say = (/** @type {string} */ key, /** @type {Record<string, string | number>} */ values = {}) => (locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))
  const all = await connections({ project })
  if (view === 'list') {
    if (all.length === 0) return [{ type: 'notice', tone: 'info', title: say('none'), text: say('noneText') }]
    return [
      {
        type: 'list', id: 'databases',
        rows: all.slice(0, 100).map((one) => ({
          id: hash(one.id), title: one.title, subtitle: [one.projectName, one.where, one.host ? `${one.host}:${one.port}` : ''].filter(Boolean).join(' · '), icon: /** @type {const} */ ('database'),
          ...(one.remote ? { badges: [{ text: say('remote'), tone: /** @type {const} */ ('warning') }] } : {}),
          open: { view: 'tables', params: { connection: hash(one.id) } },
        })),
      },
    ]
  }
  const connection = all.find(({ id }) => hash(id) === params.connection)
  if (!connection) throw new Problem('gone')
  if (view === 'tables') {
    const { tables } = await tablesOf(connection, '')
    if (tables.length === 0) return [{ type: 'text', muted: true, text: say('noTables') }]
    return [
      {
        type: 'list', id: 'tables',
        rows: tables.slice(0, 200).map(({ schema, name, kind, rows, comment }) => ({
          id: clip(`${schema}.${name}`, 100), title: name, subtitle: [schema, comment].filter(Boolean).join(' · ').slice(0, 200), icon: /** @type {const} */ ('list'),
          end: kind === 'view' ? say('view') : rows >= 0 ? say('about', { rows: rows.toLocaleString(locale) }) : '',
          open: { view: 'table', params: { connection: params.connection, schema: schema.slice(0, 200), table: name.slice(0, 200) } },
        })),
      },
    ]
  }
  const { structure, rows } = await rowsOf(connection, '', { schema: params.schema ?? '', table: params.table ?? '' }, 20)
  const some = structure.columns.slice(0, 8)
  return [
    {
      type: 'table', id: 'columns', title: say('columns'),
      columns: [{ key: 'name', label: say('column') }, { key: 'type', label: say('type'), mono: true }, { key: 'facts', label: say('facts') }],
      rows: structure.columns.slice(0, 200).map(({ name, type, nullable, extra, comment }, at) => ({ id: String(at), cells: { name: clip(name, 100), type: clip(type, 100), facts: clip([structure.key.includes(name) ? 'primary key' : '', nullable ? '' : 'not null', extra, comment].filter(Boolean).join(' · '), 200) } })),
    },
    rows.length === 0
      ? { type: 'text', muted: true, text: say('noRows') }
      : {
          type: 'table', id: 'rows', title: say('rows'),
          columns: some.map(({ name }, at) => ({ key: `c${at}`, label: clip(name, 60) })),
          rows: rows.map((row, at) => ({ id: String(at), cells: Object.fromEntries(some.map((_one, column) => [`c${column}`, row[column] === null ? 'NULL' : clip(String(row[column]).replace(/\s+/g, ' '), 100)])) })),
        },
  ]
}
kettu.on('view.data', async ({ view, params, locale, context }) => {
  if (view === 'databases') return undefined
  try {
    return /** @type {PageViewData} */ ({ blocks: await plainPage(view, params, locale, context?.project?.projectKey ?? context?.session?.projectKey ?? '') })
  } catch (error) {
    const { title, detail } = told(error, locale)
    return { blocks: [{ type: 'notice', tone: 'danger', title, ...(detail ? { text: clip(detail, 900) } : {}) }] }
  }
})
kettu.on('action.run', async ({ action }) => (action === 'open' ? { open: { view: 'databases', params: {} } } : undefined))
