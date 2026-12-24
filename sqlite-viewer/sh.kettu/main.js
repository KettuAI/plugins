// @ts-check

// Reads the file format of SQLite itself (https://sqlite.org/fileformat2.html), page by page and
// never the whole file, so nothing has to be installed and nothing can be written. What a program
// has changed and not yet moved into the database is read from the `-wal` file beside it.

/** @typedef {import('../../types/index.d.ts').ViewSubject} Subject */
/** @typedef {import('../../types/index.d.ts').ViewContext} Context */
/** @typedef {null | number | string | bigint | { blob: Uint8Array }} Value */
/**
 * @typedef {object} Source
 * @property {number} size
 * @property {(offset: number, length: number) => Promise<Uint8Array>} read
 */
/**
 * @typedef {object} Column
 * @property {string} name
 * @property {string} type
 * @property {boolean} notNull
 * @property {number} key Its place in the primary key, from 1; 0 when it is not in it.
 * @property {boolean} rowid Another name of the row's own id, which is not in the row.
 * @property {boolean} computed Worked out when it is read, so its values are not in the file.
 * @property {Value} initial What rows from before the column was added have.
 * @property {string | null} fallback The default as the statement has it.
 */
/** @typedef {{ page: number, start: number, count: number, cell: number | null }} Piece Rows in their order: a leaf, or one cell of an inner page. */
/**
 * @typedef {object} Walk
 * @property {{ page: number, next: number, children: number[], cells: boolean }[]} stack
 * @property {Piece[]} pieces
 * @property {number} rows
 * @property {number} visited
 */
/**
 * @typedef {object} Table
 * @property {string} name
 * @property {'table' | 'view' | 'virtual'} kind
 * @property {number} root
 * @property {string} sql
 * @property {Column[]} columns
 * @property {boolean} withoutRowid
 * @property {{ name: string, sql: string }[]} others Its indexes and triggers.
 * @property {Walk | null} walk
 */
/**
 * @typedef {object} Database
 * @property {Source} file
 * @property {Source | null} wal
 * @property {Map<number, number>} changed Where the `-wal` file has the latest state of a page.
 * @property {number} pageSize
 * @property {number} usable
 * @property {number} pages
 * @property {'utf8' | 'utf16le' | 'utf16be'} encoding
 * @property {Table[]} tables
 * @property {string | null} note
 */

/** @type {Record<'en' | 'zh-CN', Record<string, string>>} */
const TEXT = {
  en: {
    notSqlite: 'This is not a SQLite database, or it is encrypted.',
    notHere: 'Kettu passes on files of this size only from the project’s own folder. Open the project, not a session in a worktree, to see it.',
    damaged: 'The database is damaged at page {page}.',
    walTooLarge: 'The latest changes, still in the -wal file, are not shown: that file is too large.',
    walUnseen: 'Changes a program has not yet written into the database may be missing here.',
    noTable: 'There is no table {name} any more.',
    tables: 'Tables',
    rows: 'Rows',
    more: 'over {count}',
    empty: 'No tables',
    emptyText: 'The database holds no tables yet.',
    noRows: 'No rows',
    view: 'View',
    virtual: 'Virtual table',
    open: 'Show rows',
    bytes: 'BLOB, {size} bytes',
    noFile: 'Open a database in the Files panel to see it here.',
  },
  'zh-CN': {
    notSqlite: '这不是 SQLite 数据库，或者它已加密。',
    notHere: '这么大的文件，Kettu 只能从项目自己的目录读取。请在项目里打开，而不是在使用工作树的会话里打开。',
    damaged: '数据库在第 {page} 页损坏。',
    walTooLarge: '-wal 文件太大，其中还没有写入数据库的最新改动没有显示。',
    walUnseen: '程序还没有写入数据库的改动，可能没有显示在这里。',
    noTable: '数据表 {name} 已经不存在。',
    tables: '数据表',
    rows: '行数',
    more: '超过 {count}',
    empty: '没有数据表',
    emptyText: '这个数据库里还没有数据表。',
    noRows: '没有数据',
    view: '视图',
    virtual: '虚拟表',
    open: '查看数据',
    bytes: 'BLOB，{size} 字节',
    noFile: '在文件面板里打开数据库后会显示在这里。',
  },
}
/** A problem with the file, which the user is told in their language. */
class Problem extends Error {
  /** @param {string} key @param {Record<string, string | number>} [values] */
  constructor(key, values = {}) {
    super(key)
    this.key = key
    this.values = values
  }
}
/** @param {string} locale */
const words = (locale) => {
  const table = locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en
  return (/** @type {string} */ key, /** @type {Record<string, string | number>} */ values = {}) =>
    table[key].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))
}
/** @param {any} error @param {string} locale */
const reason = (error, locale) => (error instanceof Problem ? words(locale)(error.key, error.values) : String(error?.message ?? error))

// ---- Bytes

/** What one read asks for: as much as a call gives, and whole groups of base64. */
const CHUNK = 384 * 1024
const MOST_CHUNKS = 16
const MOST_WAL = 64 * 1024 * 1024

const SIGNS = new Uint8Array(128)
for (let at = 0; at < 64; at += 1) SIGNS['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.charCodeAt(at)] = at

/** Bytes `from` to `to` of what a base64 text holds, without reading the rest of it. @param {string} text @param {number} from @param {number} to */
function decode(text, from, to) {
  const bytes = new Uint8Array(to - from)
  let group = Math.floor(from / 3)
  for (let at = group * 3; at < to; at += 3, group += 1) {
    const start = group * 4
    const value =
      (SIGNS[text.charCodeAt(start)] << 18) |
      (SIGNS[text.charCodeAt(start + 1)] << 12) |
      ((SIGNS[text.charCodeAt(start + 2)] ?? 0) << 6) |
      (SIGNS[text.charCodeAt(start + 3)] ?? 0)
    if (at >= from && at < to) bytes[at - from] = value >> 16
    if (at + 1 >= from && at + 1 < to) bytes[at + 1 - from] = value >> 8
    if (at + 2 >= from && at + 2 < to) bytes[at + 2 - from] = value
  }
  return bytes
}

/** A file read in parts, the last ones kept. @param {number} size @param {(offset: number) => Promise<string>} fetch @returns {Source} */
function source(size, fetch) {
  /** @type {Map<number, Promise<string>>} */
  const chunks = new Map()
  const chunk = (/** @type {number} */ index) => {
    const kept = chunks.get(index) ?? fetch(index * CHUNK)
    chunks.delete(index)
    chunks.set(index, kept)
    kept.catch(() => chunks.delete(index))
    if (chunks.size > MOST_CHUNKS) chunks.delete(/** @type {number} */ (chunks.keys().next().value))
    return kept
  }
  return {
    size,
    async read(offset, length) {
      if (offset < 0 || offset + length > size) throw new Problem('damaged', { page: '?' })
      const first = Math.floor(offset / CHUNK)
      const last = Math.floor((offset + length - 1) / CHUNK)
      if (first === last) return decode(await chunk(first), offset - first * CHUNK, offset - first * CHUNK + length)
      const bytes = new Uint8Array(length)
      for (let index = first; index <= last; index += 1) {
        const from = Math.max(0, offset - index * CHUNK)
        const to = Math.min(CHUNK, offset + length - index * CHUNK)
        bytes.set(decode(await chunk(index), from, to), index * CHUNK + from - offset)
      }
      return bytes
    },
  }
}

/** @param {Uint8Array} bytes @param {number} at */
const u16 = (bytes, at) => (bytes[at] << 8) | bytes[at + 1]
/** @param {Uint8Array} bytes @param {number} at */
const u32 = (bytes, at) => ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0

/** A number of one to nine bytes, and where the next thing starts. @param {Uint8Array} bytes @param {number} at @returns {[number, number]} */
function varint(bytes, at) {
  let value = 0
  for (let index = 0; index < 8; index += 1) {
    const byte = bytes[at + index]
    value = value * 128 + (byte & 127)
    if (byte < 128) return [value, at + index + 1]
  }
  return [value * 256 + bytes[at + 8], at + 9]
}
/** The same for a row's id, which may be below zero. @param {Uint8Array} bytes @param {number} at @returns {[number | bigint, number]} */
function rowid(bytes, at) {
  const [value, next] = varint(bytes, at)
  if (value <= Number.MAX_SAFE_INTEGER) return [value, next]
  let exact = 0n
  for (let index = at; index < next; index += 1) {
    exact = index === at + 8 ? (exact << 8n) | BigInt(bytes[index]) : (exact << 7n) | BigInt(bytes[index] & 127)
  }
  return [small(BigInt.asIntN(64, exact)), next]
}
/** @param {bigint} value */
const small = (value) => (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value)

/** @param {Uint8Array} bytes @param {Database['encoding']} encoding */
function textOf(bytes, encoding) {
  /** @type {string[]} */
  const out = []
  /** @type {number[]} */
  let codes = []
  const flush = () => {
    out.push(String.fromCharCode(...codes))
    codes = []
  }
  if (encoding !== 'utf8') {
    const high = encoding === 'utf16be' ? 0 : 1
    for (let at = 0; at + 1 < bytes.length; at += 2) {
      codes.push((bytes[at + high] << 8) | bytes[at + 1 - high])
      if (codes.length > 4000) flush()
    }
    flush()
    return out.join('')
  }
  for (let at = 0; at < bytes.length; ) {
    const byte = bytes[at]
    const more = byte < 0x80 ? 0 : byte >= 0xf0 && byte < 0xf8 ? 3 : byte >= 0xe0 && byte < 0xf0 ? 2 : byte >= 0xc2 && byte < 0xe0 ? 1 : -1
    let code = more === 0 ? byte : more > 0 ? byte & (0x3f >> more) : 0xfffd
    let read = 1
    for (; read <= more; read += 1) {
      const next = bytes[at + read]
      if ((next & 0xc0) !== 0x80) {
        code = 0xfffd
        break
      }
      code = (code << 6) | (next & 0x3f)
    }
    at += Math.max(1, read)
    if (code > 0x10ffff) code = 0xfffd
    if (code > 0xffff) codes.push(0xd7c0 + (code >> 10), 0xdc00 | (code & 0x3ff))
    else codes.push(code)
    if (codes.length > 4000) flush()
  }
  flush()
  return out.join('')
}

// ---- Pages

/** Bytes of a page, from the `-wal` file when that has a later one. @param {Database} db @param {number} page @param {number} from @param {number} length */
function part(db, page, from, length) {
  if (!Number.isInteger(page) || page < 1 || page > db.pages) throw new Problem('damaged', { page })
  const at = db.changed.get(page)
  return at !== undefined && db.wal ? db.wal.read(at + from, length) : db.file.read((page - 1) * db.pageSize + from, length)
}
/** @param {Database} db @param {number} page */
const whole = (db, page) => part(db, page, 0, db.pageSize)

/** Which pages the `-wal` file has, up to its last whole change. @param {Source} wal @param {number} pageSize */
async function changes(wal, pageSize) {
  /** @type {Map<number, number>} */
  const changed = new Map()
  let pages = 0
  if (wal.size < 32) return { changed, pages }
  const head = await wal.read(0, 32)
  if (u32(head, 0) >>> 1 !== 0x377f0682 >>> 1 || u32(head, 8) !== pageSize) return { changed, pages }
  /** @type {[number, number][]} */
  let open = []
  for (let at = 32; at + 24 + pageSize <= wal.size; at += 24 + pageSize) {
    const frame = await wal.read(at, 16)
    // A frame of an earlier round has other salts: from there on the file is what was left of it.
    if (u32(frame, 8) !== u32(head, 16) || u32(frame, 12) !== u32(head, 20)) break
    open.push([u32(frame, 0), at + 24])
    if (u32(frame, 4) === 0) continue
    pages = u32(frame, 4)
    for (const [page, start] of open) changed.set(page, start)
    open = []
  }
  return { changed, pages }
}

/** The kind of a page and its cells. @param {Uint8Array} bytes @param {number} page */
function header(bytes, page) {
  const at = page === 1 ? 100 : 0
  const kind = bytes[at]
  if (kind !== 2 && kind !== 5 && kind !== 10 && kind !== 13) throw new Problem('damaged', { page })
  return { inner: kind === 2 || kind === 5, index: kind === 2 || kind === 10, count: u16(bytes, at + 3), at }
}
/** @param {Uint8Array} bytes @param {ReturnType<typeof header>} head @param {number} cell */
const cellAt = (bytes, head, cell) => u16(bytes, head.at + (head.inner ? 12 : 8) + cell * 2)

/** @param {number} root @returns {Walk} */
const walkFrom = (root) => ({ stack: [{ page: root, next: 0, children: [], cells: false }], pieces: [], rows: 0, visited: 0 })

/** Goes on through a table's pages until it has seen so many rows, or the time is over. @param {Database} db @param {Walk} walk @param {number} rows @param {number} until */
async function grow(db, walk, rows, until) {
  const add = (/** @type {number} */ page, /** @type {number} */ count, /** @type {number | null} */ cell) => {
    if (count > 0) walk.pieces.push({ page, start: walk.rows, count, cell })
    walk.rows += count
  }
  while (walk.stack.length > 0 && walk.rows < rows && Date.now() < until) {
    const top = walk.stack[walk.stack.length - 1]
    if (top.next === 0) {
      // More pages than there are, or deeper than a tree can be: it leads back into itself.
      walk.visited += 1
      if (walk.visited > db.pages || walk.stack.length > 40) throw new Problem('damaged', { page: top.page })
      const start = await part(db, top.page, 0, top.page === 1 ? 112 : 12)
      const head = header(start, top.page)
      if (!head.inner) {
        add(top.page, head.count, null)
        walk.stack.pop()
        continue
      }
      const bytes = await whole(db, top.page)
      for (let cell = 0; cell < head.count; cell += 1) top.children.push(u32(bytes, cellAt(bytes, head, cell)))
      top.children.push(u32(bytes, head.at + 8))
      top.cells = head.index
    } else if (top.cells && top.next < top.children.length) {
      add(top.page, 1, top.next - 1)
    }
    if (top.next >= top.children.length) {
      walk.stack.pop()
      continue
    }
    walk.stack.push({ page: top.children[top.next], next: 0, children: [], cells: false })
    top.next += 1
  }
}

/** What a cell holds, with the pages it goes on to. @param {Database} db @param {Uint8Array} bytes @param {number} at @param {number} size @param {boolean} index @param {number} [most] */
async function payload(db, bytes, at, size, index, most = Infinity) {
  const { usable } = db
  const room = index ? Math.floor(((usable - 12) * 64) / 255) - 23 : usable - 35
  if (size <= room) return bytes.subarray(at, at + size)
  const least = Math.floor(((usable - 12) * 32) / 255) - 23
  const wanted = least + ((size - least) % (usable - 4))
  const here = wanted <= room ? wanted : least
  if (most <= here) return bytes.subarray(at, at + here)
  const length = Math.min(size, most)
  const all = new Uint8Array(length)
  all.set(bytes.subarray(at, at + here))
  let next = u32(bytes, at + here)
  for (let read = here; read < length; ) {
    const more = await part(db, next, 0, usable)
    const taken = more.subarray(4, 4 + Math.min(usable - 4, length - read))
    all.set(taken, read)
    read += taken.length
    next = u32(more, 0)
  }
  return all
}

/** The values of a row. @param {Uint8Array} bytes @param {Database['encoding']} encoding @returns {Value[]} */
function record(bytes, encoding) {
  /** @type {Value[]} */
  const values = []
  let [end, at] = varint(bytes, 0)
  let body = end
  while (at < end) {
    let type
    ;[type, at] = varint(bytes, at)
    if (type === 0) values.push(null)
    else if (type <= 6) {
      const length = type < 5 ? type : type === 5 ? 6 : 8
      let value = 0n
      for (let index = 0; index < length; index += 1) value = (value << 8n) | BigInt(bytes[body + index] ?? 0)
      values.push(small(BigInt.asIntN(length * 8, value)))
      body += length
    } else if (type === 7) {
      values.push(body + 8 <= bytes.length ? new DataView(bytes.buffer, bytes.byteOffset + body, 8).getFloat64(0) : null)
      body += 8
    } else if (type === 8 || type === 9) values.push(type - 8)
    else {
      const length = Math.floor((type - 12) / 2)
      const own = bytes.subarray(body, body + length)
      values.push(type % 2 === 1 ? textOf(own, encoding) : { blob: own })
      body += length
    }
  }
  return values
}

/** The row at a cell. @param {Database} db @param {Uint8Array} bytes @param {number} page @param {number} cell */
async function rowAt(db, bytes, page, cell) {
  const head = header(bytes, page)
  let at = cellAt(bytes, head, cell) + (head.inner ? 4 : 0)
  let size
  ;[size, at] = varint(bytes, at)
  /** @type {number | bigint | null} */
  let id = null
  if (!head.index) [id, at] = rowid(bytes, at)
  if (size > 2 ** 31) throw new Problem('damaged', { page })
  return { id, values: record(await payload(db, bytes, at, size, head.index), db.encoding) }
}

// ---- What the tables are

/** The words of a statement, each with what is quoted or in brackets as one. @param {string} sql */
function split(sql) {
  /** @type {{ text: string, quoted: boolean }[]} */
  const found = []
  for (let at = 0; at < sql.length; ) {
    const rest = sql.slice(at)
    const space = /^(?:\s+|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))/.exec(rest)
    if (space) {
      at += space[0].length
      continue
    }
    const quote = { '"': '"', '`': '`', "'": "'", '[': ']' }[rest[0]]
    if (quote) {
      let end = 1
      while (end < rest.length && (rest[end] !== quote || (quote !== ']' && rest[end + 1] === quote))) end += rest[end] === quote ? 2 : 1
      const inner = rest.slice(1, end)
      found.push({ text: rest[0] === "'" ? rest.slice(0, end + 1) : inner.split(quote + quote).join(quote), quoted: true })
      at += end + 1
    } else if (rest[0] === '(') {
      let depth = 0
      let end = 0
      do {
        const part_ = /^(?:'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|[\s\S])/.exec(rest.slice(end))?.[0] ?? ')'
        if (part_ === '(') depth += 1
        if (part_ === ')') depth -= 1
        end += part_.length
      } while (depth > 0 && end < rest.length)
      found.push({ text: rest.slice(0, end), quoted: false })
      at += end
    } else {
      const word = /^(?:[\p{L}\p{N}_$.]+|[^\s])/u.exec(rest)?.[0] ?? rest[0]
      found.push({ text: word, quoted: false })
      at += word.length
    }
  }
  return found
}

const STARTS = /^(constraint|primary|not|null|unique|check|default|collate|references|generated|as)$/i

/** A default as a value; null for one that has to be worked out. @param {string} text @returns {Value} */
function literal(text) {
  const inner = text.replace(/^\((.*)\)$/s, '$1').trim()
  if (/^'.*'$/s.test(inner)) return inner.slice(1, -1).replace(/''/g, "'")
  if (/^[+-]?\s*(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(inner)) return Number(inner.replace(/\s/g, ''))
  if (/^true$/i.test(inner)) return 1
  return /^false$/i.test(inner) ? 0 : null
}

/** The columns of a `CREATE TABLE`. @param {string} sql @returns {{ columns: Column[], withoutRowid: boolean }} */
function columnsOf(sql) {
  const all = split(sql)
  const at = all.findIndex(({ text, quoted }) => !quoted && text.startsWith('('))
  if (at < 0) return { columns: [], withoutRowid: false }
  const withoutRowid = /without\s+rowid/i.test(all.slice(at + 1).map(({ text }) => text).join(' '))
  /** @type {{ text: string, quoted: boolean }[][]} */
  const parts = [[]]
  for (const word of split(all[at].text.slice(1, -1))) {
    if (word.text === ',' && !word.quoted) parts.push([])
    else parts[parts.length - 1].push(word)
  }
  /** @type {Column[]} */
  const columns = []
  /** @type {string[]} */
  let keys = []
  for (const part_ of parts) {
    if (part_.length === 0) continue
    const [first, ...rest] = part_
    if (!first.quoted && /^(constraint|primary|unique|check|foreign)$/i.test(first.text)) {
      const key = part_.findIndex(({ text }, index) => /^primary$/i.test(text) && /^key$/i.test(part_[index + 1]?.text ?? ''))
      if (key >= 0) {
        const named = split((part_[key + 2]?.text ?? '()').slice(1, -1))
        keys = named.filter((_word, index) => index === 0 || named[index - 1].text === ',').map(({ text }) => text.toLowerCase())
      }
      continue
    }
    const end = rest.findIndex(({ text, quoted }) => !quoted && STARTS.test(text))
    const type = (end < 0 ? rest : rest.slice(0, end)).map(({ text }) => text).join(' ')
    const rules = end < 0 ? [] : rest.slice(end)
    const rule = (/** @type {RegExp} */ of) => rules.findIndex(({ text, quoted }) => !quoted && of.test(text))
    const primary = rule(/^primary$/i)
    const set = rule(/^default$/i)
    const sign = set >= 0 && /^[+-]$/.test(rules[set + 1]?.text ?? '') ? 2 : 1
    const fallback = set < 0 ? null : rules.slice(set + 1, set + 1 + sign).map(({ text }) => text).join('')
    const computed = rule(/^as$/i) >= 0 && rule(/^stored$/i) < 0
    columns.push({
      name: first.text.replace(/^'(.*)'$/s, '$1'),
      type,
      notNull: rules.some(({ text }, index) => /^not$/i.test(text) && /^null$/i.test(rules[index + 1]?.text ?? '')),
      key: primary >= 0 ? 1 : 0,
      // `DESC` there makes it a column of its own, by an old mistake SQLite keeps.
      rowid: primary >= 0 && /^integer$/i.test(type) && !/^desc$/i.test(rules[primary + 2]?.text ?? ''),
      computed,
      initial: fallback === null ? null : literal(fallback),
      fallback,
    })
  }
  keys.forEach((name, index) => {
    const column = columns.find((item) => item.name.toLowerCase() === name)
    if (!column) return
    column.key = index + 1
    column.rowid = keys.length === 1 && /^integer$/i.test(column.type)
  })
  if (withoutRowid) for (const column of columns) column.rowid = false
  return { columns, withoutRowid }
}

/** The order in which a row holds its columns. @param {Table} table */
function stored({ columns, withoutRowid }) {
  const kept = columns.filter(({ computed }) => !computed)
  if (!withoutRowid) return kept
  return [...kept.filter(({ key }) => key > 0).sort((a, b) => a.key - b.key), ...kept.filter(({ key }) => key === 0)]
}

/** The values of a row in the order of the table's columns. @param {Table} table @param {{ id: number | bigint | null, values: Value[] }} row @returns {Value[]} */
function arranged(table, { id, values }) {
  const order = stored(table)
  if (table.columns.length === 0) return values
  return table.columns.map((column) => {
    if (column.rowid) return id
    const at = order.indexOf(column)
    if (at < 0) return null
    const value = at < values.length ? values[at] : column.initial
    // A column of real numbers keeps whole ones as integers.
    return typeof value === 'number' && Number.isInteger(value) && /real|floa|doub/i.test(column.type) && Math.abs(value) < 1e15 ? `${value}.0` : value
  })
}

/** @param {Source} file @param {Source | null} wal @param {string | null} note @returns {Promise<Database>} */
async function openDatabase(file, wal, note) {
  /** @type {Database} */
  const db = { file, wal, changed: new Map(), pageSize: 4096, usable: 4096, pages: 0, encoding: 'utf8', tables: [], note }
  if (file.size === 0 && !wal) return db
  // A database that was never moved out of its `-wal` file is empty itself.
  const walSize = file.size === 0 && wal && wal.size >= 32 ? u32(await wal.read(0, 32), 8) : 0
  let head = file.size >= 100 ? await file.read(0, 100) : new Uint8Array(100)
  const size = walSize || (u16(head, 16) === 1 ? 65536 : u16(head, 16))
  const named = () => textOf(head.subarray(0, 15), 'utf8') === 'SQLite format 3'
  if (!walSize && (!named() || size < 512 || size & (size - 1))) throw new Problem('notSqlite')
  db.pageSize = size
  db.pages = Math.floor(file.size / size)
  if (wal) {
    const { changed, pages } = await changes(wal, size)
    db.changed = changed
    db.pages = Math.max(db.pages, pages)
    if (changed.has(1)) head = await part(db, 1, 0, 100)
    if (!named()) throw new Problem('notSqlite')
  }
  db.usable = size - head[20]
  db.encoding = u32(head, 56) === 2 ? 'utf16le' : u32(head, 56) === 3 ? 'utf16be' : 'utf8'

  const walk = walkFrom(1)
  await grow(db, walk, 50_000, Infinity)
  /** @type {Map<string, Table['others']>} */
  const others = new Map()
  for (const piece of walk.pieces) {
    const bytes = await whole(db, piece.page)
    for (let cell = 0; cell < piece.count; cell += 1) {
      const [type, name, of, root, sql] = (await rowAt(db, bytes, piece.page, cell)).values
      const text = String(sql ?? '')
      if (type === 'table' || type === 'view') {
        const kind = type === 'view' ? 'view' : /^\s*create\s+virtual/i.test(text) ? 'virtual' : 'table'
        const known = kind === 'table' ? columnsOf(text) : { columns: [], withoutRowid: false }
        db.tables.push({ name: String(name), kind, root: Number(root), sql: text, ...known, others: [], walk: null })
      } else {
        const key = String(of).toLowerCase()
        others.set(key, [...(others.get(key) ?? []), { name: String(name), sql: text }])
      }
    }
  }
  const rank = (/** @type {Table} */ { name, kind }) => (kind === 'view' ? 1 : name.startsWith('sqlite_') ? 2 : 0)
  db.tables.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  for (const table of db.tables) table.others = others.get(table.name.toLowerCase()) ?? []
  return db
}

/** Goes through rows from `offset` on until `each` answers false; where it stopped. @param {Database} db @param {Table} table @param {number} offset @param {number} until @param {(values: Value[], row: number) => boolean} each */
async function through(db, table, offset, until, each) {
  const walk = (table.walk ??= walkFrom(table.root))
  for (let row = offset; ; ) {
    if (row >= walk.rows) {
      if (walk.stack.length === 0) return { row, end: true }
      await grow(db, walk, row + 1, until)
      if (row >= walk.rows) return { row, end: walk.stack.length === 0 }
    }
    let low = 0
    let high = walk.pieces.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (walk.pieces[middle].start <= row) low = middle
      else high = middle - 1
    }
    const piece = walk.pieces[low]
    const bytes = await whole(db, piece.page)
    for (let cell = row - piece.start; cell < piece.count; cell += 1, row += 1) {
      if (!each(arranged(table, await rowAt(db, bytes, piece.page, piece.cell ?? cell)), row)) return { row: row + 1, end: false }
      if (Date.now() > until) return { row: row + 1, end: false }
    }
  }
}

// ---- The files

/** @type {Map<string, { mark: string, db: Promise<Database> }>} */
const databases = new Map()

/** @param {{ project: string, path: string }} place @param {number} size */
const fileSource = (place, size) =>
  source(size, async (offset) => (await kettu.call('files.read', { ...place, as: 'base64', offset, length: CHUNK })).base64 ?? '')

/** @param {string} project @param {string} path */
async function fromProject(project, path) {
  const [main, beside] = await Promise.all([
    kettu.call('files.stat', { project, path }),
    kettu.call('files.stat', { project, path: `${path}-wal` }).catch(() => null),
  ])
  if (!main || main.size === null) throw new Problem('noFile')
  const mark = [main.size, main.modifiedAt, beside?.size, beside?.modifiedAt].join(' ')
  const key = `${project}\n${path}`
  const kept = databases.get(key)
  if (kept?.mark === mark) return kept.db
  const walSize = beside?.size ?? 0
  const small_ = walSize > 0 && walSize <= MOST_WAL
  const db = openDatabase(
    fileSource({ project, path }, main.size),
    small_ ? fileSource({ project, path: `${path}-wal` }, walSize) : null,
    walSize > MOST_WAL ? 'walTooLarge' : null,
  )
  databases.delete(key)
  databases.set(key, { mark, db })
  if (databases.size > 2) databases.delete(/** @type {string} */ (databases.keys().next().value))
  db.catch(() => databases.delete(key))
  return db
}

/** The database a view is shown for. @param {{ subject?: Subject, context?: Context, params?: Record<string, string> }} asked */
async function databaseOf({ subject, context, params = {} }) {
  const file = subject?.file
  const project = context?.project?.projectKey ?? params.project
  const path = file?.path ?? params.path
  if (project && path) return fromProject(project, path)
  if (!file) throw new Problem('noFile')
  // In a session's worktree Kettu names no place to read from, only the bytes of a small file.
  if (file.base64 === undefined && file.text === undefined) throw new Problem('notHere')
  if (file.text) throw new Problem('notSqlite')
  const base64 = file.base64 ?? ''
  const key = `\n${path}`
  const mark = `${file.size} ${base64.length} ${base64.slice(0, 200)}`
  const kept = databases.get(key)
  if (kept?.mark === mark) return kept.db
  const whole_ = source(file.size, async (offset) => base64.slice((offset / 3) * 4, ((offset + CHUNK) / 3) * 4))
  const db = openDatabase(whole_, null, null).then(async (opened) => {
    const head = file.size >= 100 ? await whole_.read(18, 1) : [1]
    return head[0] === 2 ? { ...opened, note: 'walUnseen' } : opened
  })
  databases.set(key, { mark, db })
  db.catch(() => databases.delete(key))
  return db
}

/** @param {Database} db @param {unknown} name */
function tableOf(db, name) {
  const table = db.tables.find((item) => item.name === name)
  if (!table) throw new Problem('noTable', { name: String(name) })
  return table
}

// ---- What the page is told

const MOST_SHOWN = 300
const PER_PAGE = 100
const MOST_TEXT = 200_000

/** @param {Uint8Array} bytes @param {number} most */
const hex = (bytes, most) => [...bytes.subarray(0, most)].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')

/** A value as the page draws it: its kind, its text, and its length when it was cut. @param {Value} value @param {number} most */
function shown(value, most) {
  if (value === null) return { k: 'null', t: 'NULL' }
  if (typeof value === 'object') return { k: 'blob', t: hex(value.blob, Math.min(most, 4096)), n: value.blob.length }
  if (typeof value !== 'string') return { k: 'number', t: String(value) }
  return { k: 'text', t: value.slice(0, most), ...(value.length > most ? { n: value.length } : {}) }
}

/** @param {Table} table */
const counted = ({ kind, walk }) => (kind !== 'table' ? null : { rows: walk?.rows ?? 0, end: walk !== null && walk.stack.length === 0 })

/** @param {Database} db @param {string} locale */
const overview = (db, locale) => ({
  type: 'open',
  note: db.note ? words(locale)(db.note) : null,
  tables: db.tables.map((table) => ({ name: table.name, kind: table.kind, count: counted(table) })),
})

/** @param {any} message @param {Database} db */
async function answer(message, db) {
  const table = tableOf(db, message.table)
  if (message.type === 'structure') {
    return {
      columns: table.columns.map(({ name, type, notNull, key, fallback, computed }) => ({ name, type, notNull, key: key > 0, fallback, computed })),
      statements: [{ name: table.name, sql: table.sql }, ...table.others.filter(({ sql }) => sql)],
    }
  }
  if (table.kind !== 'table') return { rows: [], columns: [], from: 0, next: null, count: null }
  if (message.type === 'count') {
    const walk = (table.walk ??= walkFrom(table.root))
    await grow(db, walk, Infinity, Date.now() + 1500)
    return { count: counted(table) }
  }
  const offset = Number.isSafeInteger(message.offset) && message.offset > 0 ? message.offset : 0
  if (message.type === 'cell') {
    /** @type {Value} */
    let found = null
    await through(db, table, offset, Date.now() + 10_000, (values) => {
      found = values[message.column] ?? null
      return false
    })
    return { value: shown(found, MOST_TEXT) }
  }
  const wanted = String(message.filter ?? '').trim().toLowerCase()
  /** @type {{ row: number, cells: ReturnType<typeof shown>[] }[]} */
  const rows = []
  let width = table.columns.length
  const { row, end } = await through(db, table, offset, Date.now() + (wanted ? 3000 : 10_000), (values, at) => {
    const matches = !wanted || values.some((value) => value !== null && typeof value !== 'object' && String(value).toLowerCase().includes(wanted))
    if (matches) rows.push({ row: at, cells: values.map((value) => shown(value, MOST_SHOWN)) })
    width = Math.max(width, values.length)
    return rows.length < PER_PAGE
  })
  const columns = table.columns.length > 0 ? table.columns.map(({ name, type }) => ({ name, type })) : Array.from({ length: width }, (_none, at) => ({ name: `${at + 1}`, type: '' }))
  const count = counted(table)
  return { columns, rows, from: offset, next: end || (count?.end && row >= count.rows) ? null : row, count }
}

kettu.on('ui.message', async ({ view, frame, message, locale, subject, context, params }) => {
  if (view !== 'database' || typeof message !== 'object' || message === null) return
  const asked = /** @type {any} */ (message)
  const reply = (/** @type {object} */ body) => kettu.call('ui.postMessage', { id: asked.id, ...body }, { frame })
  try {
    const db = await databaseOf({ subject, context, params })
    if (asked.type === 'open') await reply(overview(db, locale))
    else if (['rows', 'cell', 'count', 'structure'].includes(asked.type)) await reply({ type: asked.type, table: asked.table, ...(await answer(asked, db)) })
  } catch (error) {
    await reply({ type: 'error', text: reason(error, locale) })
  }
})

// ---- The same in blocks, where an app draws no pages of a plugin's own

kettu.on('view.data', async (request) => {
  if (request.view !== 'tables') return
  const { locale, params, context, subject, tables } = request
  const say = words(locale)
  try {
    const db = await databaseOf(request)
    if (!params.table) {
      return {
        blocks: [
          ...(db.note ? [/** @type {const} */ ({ type: 'text', text: say(db.note), muted: true })] : []),
          {
            type: 'list',
            id: 'tables',
            rows: db.tables.slice(0, 1000).map((table) => ({
              id: table.name.slice(0, 128),
              title: table.name.slice(0, 200),
              ...(table.kind === 'table' ? {} : { end: say(table.kind) }),
              icon: /** @type {const} */ ('database'),
              actions: [
                {
                  id: 'open',
                  label: say('open'),
                  open: {
                    view: 'tables',
                    params: { table: table.name.slice(0, 200), project: context?.project?.projectKey ?? params.project ?? '', path: subject?.file?.path ?? params.path ?? '' },
                  },
                },
              ],
            })),
            empty: { title: say('empty'), description: say('emptyText') },
          },
        ],
      }
    }
    const table = tableOf(db, params.table)
    if (table.kind !== 'table') return { blocks: [{ type: 'heading', text: table.name }, { type: 'code', language: 'sql', code: table.sql.slice(0, 20_000) }] }
    const page = tables?.rows?.page ?? 1
    const found = /** @type {any} */ (await answer({ type: 'rows', table: table.name, offset: (page - 1) * PER_PAGE }, db))
    return {
      blocks: [
        { type: 'heading', text: table.name },
        {
          type: 'table',
          id: 'rows',
          columns: found.columns.slice(0, 16).map((/** @type {{ name: string }} */ { name }, /** @type {number} */ at) => ({ key: `c${at}`, label: name })),
          rows: found.rows.map((/** @type {{ row: number, cells: { t: string }[] }} */ { row, cells }) => ({
            id: String(row),
            cells: Object.fromEntries(cells.slice(0, 16).map(({ t }, at) => [`c${at}`, t])),
          })),
          paging: { page, more: found.next !== null, ...(found.count.end ? { total: found.count.rows, pages: Math.max(1, Math.ceil(found.count.rows / PER_PAGE)) } : {}) },
          empty: { title: say('noRows') },
        },
        { type: 'disclosure', title: 'SQL', blocks: [{ type: 'code', language: 'sql', code: table.sql.slice(0, 20_000) }] },
      ],
    }
  } catch (error) {
    throw new Error(reason(error, locale))
  }
})
