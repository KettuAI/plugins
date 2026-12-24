// @ts-check
// The toolbox. All it can do is in this file, and Kettu and the page both load it: Kettu as the plugin's
// script, for Search, for selected text and for clients that do not show the page; the page (index.html) so
// that what you type is worked out right where you type it. Nothing is sent anywhere.

/**
 * @typedef {'info' | 'success' | 'warning' | 'danger'} Tone
 * @typedef {{ label: string, value: string, note?: string, tone?: Tone }} Row
 * @typedef {{ text: string, mark?: 'match' | 'other' | 'add' | 'remove' | 'faint' }} Part
 * @typedef {{ kind: 'note', tone: Tone, text: string }
 *   | { kind: 'text', label: string, value: string }
 *   | { kind: 'rows', label?: string, rows: Row[] }
 *   | { kind: 'marks', label: string, parts: Part[] }
 *   | { kind: 'color', value: string }} Section
 * @typedef {Record<string, string>} Values what is in the inputs and options of a tool; a switch is '1' or ''
 * @typedef {(en: string, zh: string) => string} Say
 * @typedef {{ say: Say, now: number, random: (count: number) => number[] }} Env
 * @typedef {{ en: string, zh: string }} Words
 * @typedef {{ key: string, label: Words, lines?: boolean, hint?: Words }} Input
 * @typedef {{ key: string, label: Words, choices?: [value: string, label: Words | string][], number?: [least: number, most: number], value: string, when?: [key: string, ...values: string[]] }} Option
 * @typedef {{ id: string, title: Words, inputs: Input[], options: Option[], sample: Values, again?: boolean, run: (values: Values, env: Env) => Section[] }} Tool
 */

/** What is wrong with the input, in words for the user. */
class Wrong extends Error {}

const MOST = 2_000_000
const HEX = '0123456789abcdef'
/** @param {string} text @param {number} max */
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
/** @param {number} value @param {number} [length] */
const pad = (value, length = 2) => String(value).padStart(length, '0')

// ---- Text and bytes

/** @param {string} text */
function toBytes(text) {
  const bytes = []
  for (const char of text) {
    let code = /** @type {number} */ (char.codePointAt(0))
    if (code >= 0xd800 && code < 0xe000) code = 0xfffd
    if (code < 0x80) bytes.push(code)
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63))
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
  }
  return bytes
}
/** The text of UTF-8 bytes, or null when they are something else. @param {number[]} bytes */
function fromBytes(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; ) {
    const first = bytes[i++]
    const more = first < 0x80 ? 0 : first >= 0xc2 && first < 0xe0 ? 1 : first >= 0xe0 && first < 0xf0 ? 2 : first >= 0xf0 && first < 0xf5 ? 3 : -1
    if (more < 0) return null
    let code = more === 0 ? first : first & (0x3f >> more)
    for (let n = 0; n < more; n++) {
      if (i >= bytes.length || bytes[i] >> 6 !== 2) return null
      code = (code << 6) | (bytes[i++] & 63)
    }
    if ((more === 2 && code < 0x800) || (more === 3 && code < 0x10000) || code > 0x10ffff || (code >= 0xd800 && code < 0xe000)) return null
    text += String.fromCodePoint(code)
  }
  return text
}
/** @param {number[]} bytes */
const hexOf = (bytes) => bytes.map((byte) => HEX[byte >> 4] + HEX[byte & 15]).join('')

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
/** @param {number[]} bytes @param {boolean} [forUrl] */
function toBase64(bytes, forUrl) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const three = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    for (let n = 0; n < 4; n++) text += i + n > bytes.length ? '=' : BASE64[(three >> (18 - 6 * n)) & 63]
  }
  return forUrl ? text.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '') : text
}
/** The bytes of Base64 of either alphabet, or null. @param {string} text */
function fromBase64(text) {
  const clean = text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')
  if (!clean || /[^A-Za-z0-9+/]/.test(clean) || clean.length % 4 === 1) return null
  const bytes = []
  for (let i = 0; i < clean.length; i += 4) {
    const four = [0, 1, 2, 3].map((n) => (clean[i + n] ? BASE64.indexOf(clean[i + n]) : 0))
    const three = (four[0] << 18) | (four[1] << 12) | (four[2] << 6) | four[3]
    bytes.push(three >> 16, (three >> 8) & 255, three & 255)
  }
  return bytes.slice(0, Math.floor((clean.length * 3) / 4))
}
/** @param {string} text */
const unhex = (text) => {
  const clean = text.replace(/0x|\\x|[\s:,-]/gi, '')
  return clean && clean.length % 2 === 0 && /^[\da-f]+$/i.test(clean) ? (clean.match(/../g) ?? []).map((two) => parseInt(two, 16)) : null
}
/** Text one can read: no control characters but tabs and line ends. @param {string | null} text @returns {text is string} */
const readable = (text) => text !== null && text !== '' && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffd]/.test(text)

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', times: '×', euro: '€', pound: '£', yen: '¥', deg: '°', laquo: '«', raquo: '»' }
/** @param {string} text */
const unescapeHtml = (text) =>
  text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{2,8}));/gi, (all, decimal, hex, name) => {
    const code = decimal ? Number(decimal) : hex ? parseInt(hex, 16) : null
    if (code !== null) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
    return /** @type {Record<string, string>} */ (ENTITIES)[name] ?? all
  })
/** @param {string} text */
const escapeHtml = (text) => text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? '&#39;')
/** `\n`, `\u4f60`, `\u{1f600}` and `\x41` as what they stand for. @param {string} text */
const unescapeText = (text) =>
  text.replace(/\\(?:u\{([\da-f]{1,6})\}|u([\da-f]{4})|x([\da-f]{2})|([nrtbf0"'\\/]))/gi, (all, point, unit, byte, one) => {
    if (one) return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', 0: '\0' }[/** @type {string} */ (one)] ?? one
    const code = parseInt(point ?? unit ?? byte, 16)
    return code > 0x10ffff ? all : point ? String.fromCodePoint(code) : String.fromCharCode(code)
  })
/** @param {string} text */
const escapeUnits = (text) => text.replace(/[^\x20-\x7e\n]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)
/** Percent encoding undone, or null when it is broken. @param {string} text */
function unescapeUrl(text) {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '))
  } catch {
    return null
  }
}

// ---- JSON

/**
 * @typedef {{ type: 'object', entries: [string, Node][] } | { type: 'array', items: Node[] } | { type: 'string', value: string } | { type: 'number', raw: string } | { type: 'word', raw: 'true' | 'false' | 'null' }} Node
 */
const DEEPEST = 200

/**
 * Reads JSON, one value or several after one another. It keeps every number as it is written, and takes
 * what people and programs often write in its place: comments, commas at the end, single quotes, keys
 * without quotes and Python's words. `loose` says that some of it was there.
 * @param {string} text @param {Say} say @returns {{ values: Node[], loose: boolean }}
 */
function readJson(text, say) {
  let at = text.startsWith('\ufeff') ? 1 : 0
  let loose = false
  /** @param {string} what @param {number} [where] @returns {never} */
  const fail = (what, where = at) => {
    const before = text.slice(0, where).split('\n')
    const column = before[before.length - 1].length
    const line = text.split('\n')[before.length - 1] ?? ''
    const from = Math.max(0, column - 40)
    const shown = `${from ? '…' : ''}${line.slice(from, column + 30)}`
    throw new Wrong(`${say(`Line ${before.length}, column ${column + 1}: ${what}`, `第 ${before.length} 行第 ${column + 1} 列：${what}`)}\n${shown}\n${' '.repeat(column - from + (from ? 1 : 0))}^`)
  }
  const space = () => {
    for (;;) {
      const [blank] = /^\s*/.exec(text.slice(at, at + 200)) ?? ['']
      at += blank.length
      if (blank.length === 200) continue
      const start = text.slice(at, at + 2)
      if (start !== '//' && start !== '/*' && text[at] !== '#') return
      loose = true
      const end = start === '/*' ? text.indexOf('*/', at + 2) : text.indexOf('\n', at)
      if (start === '/*' && end < 0) fail(say('this comment does not end', '注释没有结束'))
      at = end < 0 ? text.length : end + (start === '/*' ? 2 : 1)
    }
  }
  const string = () => {
    const quote = text[at]
    const start = at
    if (quote === "'") loose = true
    let value = ''
    for (at++; ; ) {
      const char = text[at]
      if (char === undefined || char === '\n') fail(say('this text has no closing quote', '字符串缺少结束引号'), start)
      if (char === quote) break
      if (char !== '\\') {
        value += char
        at++
        continue
      }
      const [all, escape] = /^\\(u[\da-f]{4}|x[\da-f]{2}|[^ux])/i.exec(text.slice(at, at + 6)) ?? []
      if (!all) fail(say('this escape is not complete', '转义字符不完整'))
      if (!/^["\\/bfnrtu]/.test(/** @type {string} */ (escape))) loose = true
      value += unescapeText(/** @type {string} */ (all))
      at += /** @type {string} */ (all).length
    }
    at++
    return value
  }
  /** @param {number} depth @returns {Node} */
  const value = (depth) => {
    space()
    if (depth > DEEPEST) fail(say(`more than ${DEEPEST} levels deep`, `嵌套超过 ${DEEPEST} 层`))
    const char = text[at]
    if (char === undefined) fail(say('a value is missing', '缺少一个值'))
    if (char === '"' || char === "'") return { type: 'string', value: string() }
    if (char === '{' || char === '[') {
      const start = at++
      const end = char === '{' ? '}' : ']'
      /** @type {[string, Node][]} */
      const entries = []
      /** @type {Node[]} */
      const items = []
      for (let first = true; ; first = false) {
        space()
        if (text[at] === undefined) fail(say(`this ${char} is never closed`, `这个 ${char} 没有闭合`), start)
        if (text[at] === end) {
          if (!first) loose = true
          break
        }
        if (char === '[') items.push(value(depth + 1))
        else {
          const [plain] = /^[\p{L}_$][\p{L}\p{N}_$-]*|^\d+/u.exec(text.slice(at, at + 200)) ?? []
          let key = plain ?? ''
          if (plain) {
            loose = true
            at += plain.length
          } else if (text[at] === '"' || text[at] === "'") key = string()
          else fail(say('a key in quotes belongs here', '这里应该是带引号的键'))
          space()
          if (text[at] !== ':') fail(say('a colon is missing after the key', '键后面缺少冒号'))
          at++
          entries.push([key, value(depth + 1)])
        }
        space()
        if (text[at] === ',') {
          at++
          continue
        }
        if (text[at] === end) break
        if (text[at] === undefined) fail(say(`this ${char} is never closed`, `这个 ${char} 没有闭合`), start)
        fail(say(`a comma or ${end} is missing`, `缺少逗号或 ${end}`))
      }
      at++
      return char === '{' ? { type: 'object', entries } : { type: 'array', items }
    }
    const [word] = /^[^\s,:[\]{}"'/]+/.exec(text.slice(at, at + 2000)) ?? ['']
    const known = { true: 'true', false: 'false', null: 'null', True: 'true', False: 'false', None: 'null', undefined: 'null', NaN: 'null' }[word]
    if (known) {
      if (known !== word) loose = true
      at += word.length
      return { type: 'word', raw: /** @type {'true' | 'false' | 'null'} */ (known) }
    }
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(word)) {
      at += word.length
      return { type: 'number', raw: word }
    }
    return fail(word ? say(`“${clip(word, 30)}” is not a value`, `“${clip(word, 30)}”不是有效的值`) : say(`${char} does not belong here`, `这里不应该有 ${char}`))
  }
  const values = [value(0)]
  for (space(); at < text.length && values.length < 100_000; space()) {
    // Several values are only taken when each has a line of its own.
    if (text[at] === ',' || !/\n\s*$/.test(text.slice(Math.max(0, at - 200), at))) fail(say('there is something after the end', '结尾之后还有内容'))
    values.push(value(0))
  }
  return { values, loose }
}

/** @param {Node} node @returns {Node} */
function sorted(node) {
  if (node.type === 'array') return { type: 'array', items: node.items.map(sorted) }
  if (node.type !== 'object') return node
  return { type: 'object', entries: node.entries.map(([key, value]) => /** @type {[string, Node]} */ ([key, sorted(value)])).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) }
}
/** @param {Node} node @param {string} indent for each level; '' for one line @param {string} [before] @returns {string} */
function writeJson(node, indent, before = '') {
  if (node.type === 'string') return JSON.stringify(node.value)
  if (node.type === 'number' || node.type === 'word') return node.raw
  const [open, close] = node.type === 'object' ? '{}' : '[]'
  const inner = before + indent
  const parts = node.type === 'object' ? node.entries.map(([key, value]) => `${JSON.stringify(key)}:${indent && ' '}${writeJson(value, indent, inner)}`) : node.items.map((item) => writeJson(item, indent, inner))
  if (parts.length === 0) return open + close
  return indent ? `${open}\n${parts.map((part) => inner + part).join(',\n')}\n${before}${close}` : open + parts.join(',') + close
}

/** @param {string} text */
const yamlText = (text) => (/^[\p{L}_][\p{L}\p{N}_ ./@-]*$/u.test(text) && !/\s$|^(?:true|false|null|yes|no|on|off|y|n)$/i.test(text) ? text : JSON.stringify(text))
/** @param {Node} node @param {string} [before] @returns {string} lines without the first one's indent */
function writeYaml(node, before = '') {
  if (node.type === 'string') return yamlText(node.value)
  if (node.type === 'number' || node.type === 'word') return node.raw
  if (node.type === 'array') return node.items.length === 0 ? '[]' : node.items.map((item) => `- ${writeYaml(item, `${before}  `)}`).join(`\n${before}`)
  if (node.entries.length === 0) return '{}'
  return node.entries
    .map(([key, value]) => {
      const nested = (value.type === 'object' && value.entries.length > 0) || (value.type === 'array' && value.items.length > 0)
      return `${yamlText(key)}:${nested ? `\n${before}  ${writeYaml(value, `${before}  `)}` : ` ${writeYaml(value)}`}`
    })
    .join(`\n${before}`)
}

/** @param {Node} root */
function writeTypes(root) {
  /** @typedef {{ words: Set<string>, items: Shape | null, fields: Map<string, { shape: Shape, count: number }> | null, objects: number }} Shape */
  /** @returns {Shape} */
  const nothing = () => ({ words: new Set(), items: null, fields: null, objects: 0 })
  /** @param {Shape} shape @param {Node} node */
  const learn = (shape, node) => {
    if (node.type === 'array') {
      const items = (shape.items ??= nothing())
      for (const item of node.items) learn(items, item)
    } else if (node.type === 'object') {
      const fields = (shape.fields ??= new Map())
      shape.objects++
      for (const [key, value] of new Map(node.entries)) {
        const field = fields.get(key) ?? { shape: nothing(), count: 0 }
        field.count++
        learn(field.shape, value)
        fields.set(key, field)
      }
    } else shape.words.add(node.type === 'word' ? (node.raw === 'null' ? 'null' : 'boolean') : node.type)
    return shape
  }
  /** @type {Map<string, string>} */
  const made = new Map()
  /** @param {string} key */
  const nameOf = (key) => {
    const name = camel(key, true).replace(/^(\d)/, '_$1') || 'Item'
    let free = name
    for (let n = 2; made.has(free); n++) free = `${name}${n}`
    made.set(free, '')
    return free
  }
  /** @param {Shape} shape @param {string} key @returns {string} */
  const typeOf = (shape, key) => {
    const types = []
    if (shape.fields) {
      const name = nameOf(key)
      const lines = [...shape.fields].map(([field, { shape: inner, count }]) => `  ${/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(field) ? field : JSON.stringify(field)}${count < shape.objects ? '?' : ''}: ${typeOf(inner, field)}`)
      made.set(name, lines.length ? `interface ${name} {\n${lines.join('\n')}\n}` : `type ${name} = Record<string, never>`)
      types.push(name)
    }
    if (shape.items) {
      const inner = typeOf(shape.items, /s$/i.test(key) && !/ss$/i.test(key) ? key.replace(/ies$/i, 'y').replace(/s$/i, '') : `${key}Item`)
      types.push(inner.includes(' | ') ? `(${inner})[]` : `${inner}[]`)
    }
    types.push(...[...shape.words].sort((a, b) => Number(a === 'null') - Number(b === 'null')))
    return types.join(' | ') || 'unknown'
  }
  const whole = typeOf(learn(nothing(), root), 'Root')
  return [...made.values(), ...(whole === 'Root' ? [] : [`type ${made.has('Root') ? 'Whole' : 'Root'} = ${whole}`])].join('\n\n')
}

/** @param {Node[]} rows @param {Say} say */
function writeCsv(rows, say) {
  const list = rows.length === 1 && rows[0].type === 'array' ? rows[0].items : rows
  const objects = list.flatMap((row) => (row.type === 'object' ? [new Map(row.entries)] : []))
  if (objects.length === 0 || objects.length !== list.length) throw new Wrong(say('A table needs a list of objects.', '转成表格需要一个对象列表。'))
  const columns = [...new Set(objects.flatMap((row) => [...row.keys()]))]
  /** @param {string} text */
  const cell = (text) => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text)
  /** @param {Node | undefined} node */
  const plain = (node) => (!node || (node.type === 'word' && node.raw === 'null') ? '' : node.type === 'string' ? node.value : writeJson(node, ''))
  return [columns, ...objects.map((row) => columns.map((column) => plain(row.get(column))))].map((row) => row.map(cell).join(',')).join('\n')
}

// ---- Hashes

/** The first bits after the point of the roots of the first primes, which SHA-2 is made with. */
const roots = (() => {
  /** @type {{ square: bigint[], cube: bigint[] } | null} */
  let known = null
  return () => {
    if (known) return known
    /** @type {number[]} */
    const primes = []
    for (let n = 2; primes.length < 80; n++) if (primes.every((prime) => n % prime)) primes.push(n)
    /** The `power`th root of a number, without its fraction. @param {bigint} value @param {bigint} power */
    const root = (value, power) => {
      let guess = 1n << 70n
      for (;;) {
        const next = ((power - 1n) * guess + value / guess ** (power - 1n)) / power
        if (next >= guess) return guess
        guess = next
      }
    }
    known = {
      square: primes.slice(0, 8).map((prime) => BigInt.asUintN(64, root(BigInt(prime) << 128n, 2n))),
      cube: primes.map((prime) => BigInt.asUintN(64, root(BigInt(prime) << 192n, 3n))),
    }
    return known
  }
})()
/** The bytes with their length at the end, up to whole blocks. @param {number[]} bytes @param {number} block @param {boolean} [little] */
function padded(bytes, block, little) {
  const room = block / 8
  const whole = bytes.concat(0x80)
  while (whole.length % block !== block - room) whole.push(0)
  const length = Array.from({ length: room }, (_none, n) => (n < 6 ? Math.floor((bytes.length * 8) / 256 ** n) % 256 : 0))
  return whole.concat(little ? length : length.reverse())
}
/** @param {number[]} words 32 bits each @param {boolean} [little] */
const bytesOf = (words, little) => words.flatMap((word) => (little ? [word & 255, (word >>> 8) & 255, (word >>> 16) & 255, word >>> 24] : [word >>> 24, (word >>> 16) & 255, (word >>> 8) & 255, word & 255]))
/** @param {number} value @param {number} by */
const left = (value, by) => (value << by) | (value >>> (32 - by))
/** @param {number} value @param {number} by */
const right = (value, by) => (value >>> by) | (value << (32 - by))

/** @param {number[]} bytes */
function md5(bytes) {
  const data = padded(bytes, 64, true)
  const turns = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]]
  const constants = Array.from({ length: 64 }, (_none, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0)
  const state = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476]
  for (let at = 0; at < data.length; at += 64) {
    let [a, b, c, d] = state
    for (let i = 0; i < 64; i++) {
      const round = i >> 4
      const mixed = [(b & c) | (~b & d), (d & b) | (~d & c), b ^ c ^ d, c ^ (b | ~d)][round]
      const word = at + 4 * [i, (5 * i + 1) % 16, (3 * i + 5) % 16, (7 * i) % 16][round]
      const sum = (a + mixed + constants[i] + (data[word] | (data[word + 1] << 8) | (data[word + 2] << 16) | (data[word + 3] << 24))) | 0
      ;[a, d, c, b] = [d, c, b, (b + left(sum, turns[round][i % 4])) | 0]
    }
    for (const [i, value] of [a, b, c, d].entries()) state[i] = (state[i] + value) | 0
  }
  return bytesOf(state, true)
}
/** @param {number[]} data @param {number} at @param {number} length */
function wordsAt(data, at, length) {
  const words = new Int32Array(length)
  for (let i = 0; i < 16; i++) words[i] = (data[at + i * 4] << 24) | (data[at + i * 4 + 1] << 16) | (data[at + i * 4 + 2] << 8) | data[at + i * 4 + 3]
  return words
}
/** @param {number[]} bytes */
function sha1(bytes) {
  const data = padded(bytes, 64)
  const state = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476, 0xc3d2e1f0 | 0]
  for (let at = 0; at < data.length; at += 64) {
    const words = wordsAt(data, at, 80)
    for (let i = 16; i < 80; i++) words[i] = left(words[i - 3] ^ words[i - 8] ^ words[i - 14] ^ words[i - 16], 1)
    let [a, b, c, d, e] = state
    for (let i = 0; i < 80; i++) {
      const mixed = i < 20 ? ((b & c) | (~b & d)) + 0x5a827999 : i < 40 ? (b ^ c ^ d) + 0x6ed9eba1 : i < 60 ? ((b & c) | (b & d) | (c & d)) + 0x8f1bbcdc : (b ^ c ^ d) + 0xca62c1d6
      const next = (left(a, 5) + mixed + e + words[i]) | 0
      e = d
      d = c
      c = left(b, 30)
      b = a
      a = next
    }
    for (const [i, value] of [a, b, c, d, e].entries()) state[i] = (state[i] + value) | 0
  }
  return bytesOf(state)
}
/** @param {number[]} bytes */
function sha256(bytes) {
  const data = padded(bytes, 64)
  const constants = roots().cube.slice(0, 64).map((root) => Number(root >> 32n) | 0)
  const state = roots().square.map((root) => Number(root >> 32n) | 0)
  for (let at = 0; at < data.length; at += 64) {
    const words = wordsAt(data, at, 64)
    for (let i = 16; i < 64; i++) {
      const [x, y] = [words[i - 15], words[i - 2]]
      words[i] = words[i - 16] + (right(x, 7) ^ right(x, 18) ^ (x >>> 3)) + words[i - 7] + (right(y, 17) ^ right(y, 19) ^ (y >>> 10))
    }
    let [a, b, c, d, e, f, g, h] = state
    for (let i = 0; i < 64; i++) {
      const one = (h + (right(e, 6) ^ right(e, 11) ^ right(e, 25)) + ((e & f) ^ (~e & g)) + constants[i] + words[i]) | 0
      const two = ((right(a, 2) ^ right(a, 13) ^ right(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0
      h = g
      g = f
      f = e
      e = (d + one) | 0
      d = c
      c = b
      b = a
      a = (one + two) | 0
    }
    for (const [i, value] of [a, b, c, d, e, f, g, h].entries()) state[i] = (state[i] + value) | 0
  }
  return bytesOf(state)
}
/** SHA-512 with its 64 bits as two numbers: `BigInt` takes seconds for a long text. @param {number[]} bytes */
function sha512(bytes) {
  const data = padded(bytes, 128)
  const constants = Int32Array.from(roots().cube.flatMap((root) => [Number(root >> 32n) | 0, Number(root & 0xffffffffn) | 0]))
  const state = Int32Array.from(roots().square.flatMap((root) => [Number(root >> 32n) | 0, Number(root & 0xffffffffn) | 0]))
  const words = new Int32Array(160)
  const now = new Int32Array(16)
  /** @param {number} high @param {number} low @param {number} by the high half of a turn to the right; the low half with both swapped */
  const turn = (high, low, by) => (by < 32 ? (high >>> by) | (low << (32 - by)) : (low >>> (by - 32)) | (high << (64 - by)))
  for (let at = 0; at < data.length; at += 128) {
    for (let i = 0; i < 32; i++) words[i] = (data[at + i * 4] << 24) | (data[at + i * 4 + 1] << 16) | (data[at + i * 4 + 2] << 8) | data[at + i * 4 + 3]
    for (let i = 32; i < 160; i += 2) {
      const [xh, xl, yh, yl] = [words[i - 30], words[i - 29], words[i - 4], words[i - 3]]
      const low = ((turn(xl, xh, 1) ^ turn(xl, xh, 8) ^ ((xl >>> 7) | (xh << 25))) >>> 0) + (words[i - 13] >>> 0) + ((turn(yl, yh, 19) ^ turn(yl, yh, 61) ^ ((yl >>> 6) | (yh << 26))) >>> 0) + (words[i - 31] >>> 0)
      words[i + 1] = low
      words[i] = (turn(xh, xl, 1) ^ turn(xh, xl, 8) ^ (xh >>> 7)) + words[i - 14] + (turn(yh, yl, 19) ^ turn(yh, yl, 61) ^ (yh >>> 6)) + words[i - 32] + Math.floor(low / 2 ** 32)
    }
    now.set(state)
    for (let i = 0; i < 160; i += 2) {
      const [ah, al, bh, bl, ch, cl, , , eh, el, fh, fl, gh, gl, hh, hl] = now
      const low = (hl >>> 0) + ((turn(el, eh, 14) ^ turn(el, eh, 18) ^ turn(el, eh, 41)) >>> 0) + (((el & fl) ^ (~el & gl)) >>> 0) + (constants[i + 1] >>> 0) + (words[i + 1] >>> 0)
      const high = (hh + (turn(eh, el, 14) ^ turn(eh, el, 18) ^ turn(eh, el, 41)) + ((eh & fh) ^ (~eh & gh)) + constants[i] + words[i] + Math.floor(low / 2 ** 32)) | 0
      const lowTwo = ((turn(al, ah, 28) ^ turn(al, ah, 34) ^ turn(al, ah, 39)) >>> 0) + (((al & bl) ^ (al & cl) ^ (bl & cl)) >>> 0)
      const highTwo = (turn(ah, al, 28) ^ turn(ah, al, 34) ^ turn(ah, al, 39)) + ((ah & bh) ^ (ah & ch) ^ (bh & ch)) + Math.floor(lowTwo / 2 ** 32)
      now.copyWithin(2, 0, 14)
      const e = (now[9] >>> 0) + (low >>> 0)
      now[9] = e
      now[8] = now[8] + high + Math.floor(e / 2 ** 32)
      const a = (low >>> 0) + (lowTwo >>> 0)
      now[1] = a
      now[0] = high + highTwo + Math.floor(a / 2 ** 32)
    }
    for (let i = 14; i >= 0; i -= 2) {
      const low = (state[i + 1] >>> 0) + (now[i + 1] >>> 0)
      state[i + 1] = low
      state[i] = state[i] + now[i] + Math.floor(low / 2 ** 32)
    }
  }
  return bytesOf([...state])
}
/** @type {[name: string, hash: (bytes: number[]) => number[], block: number][]} */
const HASHES = [['MD5', md5, 64], ['SHA-1', sha1, 64], ['SHA-256', sha256, 64], ['SHA-512', sha512, 128]]
/** @param {(bytes: number[]) => number[]} hash @param {number} block @param {number[]} key @param {number[]} data */
function hmac(hash, block, key, data) {
  const short = key.length > block ? hash(key) : key
  const whole = Array.from({ length: block }, (_none, i) => short[i] ?? 0)
  return hash(whole.map((byte) => byte ^ 0x5c).concat(hash(whole.map((byte) => byte ^ 0x36).concat(data))))
}

// ---- Time

/** Kettu's sandbox knows how far this computer's clock is from UTC, and no other zone. */
const ZONED = typeof Intl !== 'undefined'
const HERE = ZONED ? Intl.DateTimeFormat().resolvedOptions().timeZone : ''
/** @param {number} at @param {string} zone @returns {{ text: string, offset: number }} the time on a clock there, and how many minutes it is ahead of UTC */
function clock(at, zone) {
  let ahead = zone === HERE ? -new Date(at).getTimezoneOffset() : 0
  if (zone !== 'UTC' && zone !== HERE && ZONED) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(at)
    const [year, month, day, hour, minute, second] = ['year', 'month', 'day', 'hour', 'minute', 'second'].map((type) => Number(parts.find((part) => part.type === type)?.value))
    ahead = Math.round((Date.UTC(year, month - 1, day, hour, minute, second) - Math.floor(at / 1000) * 1000) / 60_000)
  }
  const there = new Date(at + ahead * 60_000)
  return { text: there.toISOString().slice(0, 19).replace('T', ' '), offset: ahead }
}
/** @param {number} minutes */
const offsetName = (minutes) => `UTC${minutes ? `${minutes < 0 ? '−' : '+'}${Math.floor(Math.abs(minutes) / 60)}${minutes % 60 ? `:${pad(Math.abs(minutes) % 60)}` : ''}` : ''}`
/** @param {number} ms @param {Say} say @param {number} [most] how many units */
function lengthOf(ms, say, most = 2) {
  /** @type {[number, string, string][]} */
  const units = [[86_400_000, 'day', '天'], [3_600_000, 'hour', '小时'], [60_000, 'minute', '分钟'], [1000, 'second', '秒']]
  const parts = []
  let rest = Math.abs(ms)
  for (const [size, en, zh] of units) {
    const count = Math.floor(rest / size)
    if (count && parts.length < most) parts.push(say(`${count} ${en}${count === 1 ? '' : 's'}`, `${count} ${zh}`))
    else if (parts.length) break
    rest -= count * size
  }
  return parts.join(' ') || say(`${Math.round(Math.abs(ms))} ms`, `${Math.round(Math.abs(ms))} 毫秒`)
}
/** @param {number} at @param {Env} env */
function ago(at, { now, say }) {
  if (Math.abs(at - now) < 1000) return say('now', '现在')
  const years = Math.abs(at - now) / 31_557_600_000
  const length = years >= 2 ? say(`${years.toFixed(1)} years`, `${years.toFixed(1)} 年`) : lengthOf(at - now, say, Math.abs(at - now) < 7 * 86_400_000 ? 2 : 1)
  return at < now ? say(`${length} ago`, `${length}前`) : say(`in ${length}`, `${length}后`)
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MONTH = new RegExp(`\\b(?:${MONTHS.join('|')})[a-z]*\\b`, 'i')
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
/** @param {number} day @param {Say} say */
const dayName = (day, say) => say(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][day], `星期${'日一二三四五六'[day]}`)

/**
 * A moment as it is written: seconds, milliseconds, microseconds or nanoseconds since 1970, or a date.
 * @param {string} text @returns {{ at: number, unit: string } | null}
 */
function readTime(text) {
  const clean = text.trim().replace(/^["']|["'],?$/g, '')
  if (/^-?\d{1,20}(?:\.\d+)?$/.test(clean)) {
    const digits = clean.replace(/^-|\..*$/g, '').length
    const [unit, size] = digits <= 11 ? ['s', 1000] : digits <= 14 ? ['ms', 1] : digits <= 17 ? ['µs', 1e-3] : ['ns', 1e-6]
    const at = Number(clean) * /** @type {number} */ (size)
    return Math.abs(at) <= 8.64e15 ? { at: Math.round(at), unit: String(unit) } : null
  }
  const [, year, month, day, hour, minute, second, part = '', zone] = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?)?\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})?$/i.exec(clean) ?? []
  if (year) {
    const [y, mo, d, h, mi, s, ms] = [year, month, day, hour ?? 0, minute ?? 0, second ?? 0, part.slice(0, 3).padEnd(3, '0')].map(Number)
    const utc = Date.UTC(y, mo - 1, d, h, mi, s, ms)
    if (mo < 1 || mo > 12 || d < 1 || new Date(utc).getUTCDate() !== (h === 24 ? d + 1 : d) || h > 23 || mi > 59 || s > 60) return null
    if (zone) {
      const [, sign, hours, minutes] = /^([+-])(\d{2}):?(\d{2})$/.exec(zone) ?? []
      return { at: utc - (sign ? (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) * 60_000 : 0), unit: 'date' }
    }
    return { at: new Date(y, mo - 1, d, h, mi, s, ms).getTime(), unit: 'date' }
  }
  const at = MONTH.test(clean) && /\b\d{4}\b/.test(clean) ? Date.parse(clean) : NaN
  return Number.isNaN(at) ? null : { at, unit: 'date' }
}
/** @param {number} at @param {string} zone */
function weekOf(at, zone) {
  const day = new Date(at + clock(at, zone).offset * 60_000)
  day.setUTCHours(0, 0, 0, 0)
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7))
  return `${day.getUTCFullYear()}-W${pad(Math.ceil(((day.getTime() - Date.UTC(day.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7))}`
}
/** @param {number} at @param {string} zone @param {Env} env @returns {Row[]} */
function timeRows(at, zone, env) {
  const { say } = env
  const zones = [...new Set([HERE, 'UTC', ...(zone && ZONED ? [zone] : [])])]
  const { text, offset } = clock(at, HERE)
  return [
    ...zones.map((one) => ({ label: one === HERE && one !== 'UTC' ? say('Here', '本地') : one.replace(/_/g, ' '), value: clock(at, one).text, ...(one === 'UTC' ? {} : { note: one === HERE ? [one, offsetName(offset)].filter(Boolean).join(', ') : offsetName(clock(at, one).offset) }) })),
    { label: 'ISO 8601', value: new Date(at).toISOString() },
    { label: say('Unix seconds', 'Unix 秒'), value: String(Math.floor(at / 1000)) },
    { label: say('Unix milliseconds', 'Unix 毫秒'), value: String(at) },
    { label: say('From now', '距离现在'), value: ago(at, env) },
    { label: say('Day', '日期'), value: dayName(new Date(`${text.slice(0, 10)}T00:00:00Z`).getUTCDay(), say), note: say(`week ${weekOf(at, HERE)}`, `第 ${weekOf(at, HERE)} 周`) },
  ]
}

// ---- Cron

/** @type {[name: Words, least: number, most: number, names: string[]][]} */
const CRON = [
  [{ en: 'Minute', zh: '分钟' }, 0, 59, []],
  [{ en: 'Hour', zh: '小时' }, 0, 23, []],
  [{ en: 'Day of the month', zh: '日' }, 1, 31, []],
  [{ en: 'Month', zh: '月' }, 1, 12, MONTHS],
  [{ en: 'Day of the week', zh: '星期' }, 0, 7, DAYS],
]
const CRON_WORDS = { '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *' }
/** @param {string} text @param {Say} say @returns {{ fields: Set<number>[], parts: string[] }} */
function readCron(text, say) {
  const clean = text.trim().toLowerCase()
  const parts = (/** @type {Record<string, string>} */ (CRON_WORDS)[clean] ?? clean).split(/\s+/)
  if (parts.length !== 5) throw new Wrong(say(`Five fields are needed: minute, hour, day, month and weekday. There ${parts.length === 1 ? 'is 1' : `are ${parts.length}`}.`, `需要五个字段：分钟、小时、日、月、星期。现在有 ${parts.length} 个。`))
  const fields = parts.map((part, n) => {
    const [name, least, most, names] = CRON[n]
    /** @param {string} why @returns {never} */
    const fail = (why) => { throw new Wrong(say(`${name.en}: ${why}`, `${name.zh}：${why}`)) }
    /** @param {string} one */
    const number = (one) => {
      const value = /^\d+$/.test(one) ? Number(one) : names.indexOf(one.slice(0, 3)) + (names === MONTHS ? 1 : 0)
      if ((!/^\d+$/.test(one) && !names.includes(one.slice(0, 3))) || value < least || value > most) fail(say(`“${clip(one, 20)}” is not from ${least} to ${most}`, `“${clip(one, 20)}”不在 ${least} 到 ${most} 之间`))
      return value
    }
    /** @type {Set<number>} */
    const found = new Set()
    for (const item of part.split(',')) {
      const [range, step] = item.split('/')
      const by = step === undefined ? 1 : Number(step)
      if (!Number.isInteger(by) || by < 1) fail(say(`“${clip(item, 20)}” has no whole step`, `“${clip(item, 20)}”的步长不是正整数`))
      const [from, to] = range === '*' ? [least, n === 4 ? 6 : most] : range.includes('-') ? range.split('-').map(number) : [number(range), step === undefined ? number(range) : most]
      if (to < from) fail(say(`“${clip(item, 20)}” runs backwards`, `“${clip(item, 20)}”的范围是反的`))
      for (let value = from; value <= to; value += by) found.add(n === 4 ? value % 7 : value)
    }
    return found
  })
  return { fields, parts }
}
/** The next times, on the clock of this computer. @param {Set<number>[]} fields @param {string[]} parts @param {number} now @param {number} count */
function nextTimes([minutes, hours, days, months, weekdays], parts, now, count) {
  const times = []
  const start = new Date(now)
  // With both a day and a weekday given, either is enough, as cron has it.
  const either = !parts[2].startsWith('*') && !parts[4].startsWith('*')
  for (let ahead = 0; ahead < 366 * 9 && times.length < count; ahead++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + ahead)
    const [inMonth, inWeek] = [days.has(day.getDate()), weekdays.has(day.getDay())]
    if (!months.has(day.getMonth() + 1) || !(either ? inMonth || inWeek : inMonth && inWeek)) continue
    for (const hour of [...hours].sort((a, b) => a - b)) {
      for (const minute of [...minutes].sort((a, b) => a - b)) {
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute)
        // An hour the clock leaps over in spring is not there.
        if (at.getTime() > now && at.getHours() === hour && times.length < count) times.push(at.getTime())
      }
    }
  }
  return times
}
/** @param {string} part @param {number} n @param {Set<number>} values @param {Say} say */
function cronField(part, n, values, say) {
  if (part === '*') return say('every', '每个')
  /** @param {number} value */
  const name = (value) => (n === 4 ? dayName(value % 7, say) : n === 3 ? say(MONTHS[value - 1].replace(/^./, (first) => first.toUpperCase()), `${value} 月`) : n === 1 ? `${pad(value)}:00` : String(value))
  const [, every] = /^\*\/(\d+)$/.exec(part) ?? []
  const list = [...values].sort((a, b) => a - b)
  const run = list.length > 2 && list.every((value, i) => i === 0 || value === list[i - 1] + 1)
  const shown = run ? say(`${name(list[0])} to ${name(list[list.length - 1])}`, `${name(list[0])} 到 ${name(list[list.length - 1])}`) : list.slice(0, 12).map(name).join(say(', ', '、')) + (list.length > 12 ? '…' : '')
  return every && every !== '1' ? say(`every ${every}: ${shown}`, `每隔 ${every}：${shown}`) : shown
}

// ---- Colors

/** @typedef {{ r: number, g: number, b: number, a: number }} Color each from 0 to 1 */
/** @param {string} text @returns {Color | null} */
function readColor(text) {
  const clean = text.trim().toLowerCase().replace(/;$/, '')
  const [, hex] = /^#?([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.exec(clean) ?? []
  if (hex) {
    const [r, g, b, a = 255] = (hex.length < 6 ? [...hex].map((one) => one + one) : hex.match(/../g) ?? []).map((two) => parseInt(two, 16))
    return { r: r / 255, g: g / 255, b: b / 255, a: a / 255 }
  }
  const [, kind, inside] = /^(rgb|hsl|oklch)a?\(([^()]*)\)$/.exec(clean) ?? []
  const parts = (inside ?? '').split(/[\s,/]+/).filter(Boolean)
  if (parts.length < 3 || parts.length > 4 || parts.some((part) => !/^-?[\d.]+(?:%|deg)?$/.test(part))) return null
  /** @param {number} n @param {number} whole what 100 % is @param {number} [unit] what the number is divided by */
  const part = (n, whole, unit = 1) => (parts[n].endsWith('%') ? (parseFloat(parts[n]) / 100) * whole : parseFloat(parts[n]) / unit)
  /** @param {number} value */
  const unit = (value) => Math.min(1, Math.max(0, value))
  const a = parts[3] ? unit(part(3, 1)) : 1
  if (kind === 'rgb') return { r: unit(part(0, 1, 255)), g: unit(part(1, 1, 255)), b: unit(part(2, 1, 255)), a }
  if (kind === 'hsl') {
    const [h, s, l] = [((parseFloat(parts[0]) % 360) + 360) % 360, unit(parseFloat(parts[1]) / 100), unit(parseFloat(parts[2]) / 100)]
    /** @param {number} n */
    const channel = (n) => l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(((n + h / 30) % 12) - 3, 9 - ((n + h / 30) % 12), 1))
    return { r: channel(0), g: channel(8), b: channel(4), a }
  }
  const [l, c, h] = [part(0, 1), part(1, 0.4), (parseFloat(parts[2]) * Math.PI) / 180]
  const [x, y] = [c * Math.cos(h), c * Math.sin(h)]
  const [long, medium, short] = [l + 0.3963377774 * x + 0.2158037573 * y, l - 0.1055613458 * x - 0.0638541728 * y, l - 0.0894841775 * x - 1.291485548 * y].map((one) => one ** 3)
  /** @param {number} value */
  const curve = (value) => unit(value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055)
  return { r: curve(4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short), g: curve(-1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short), b: curve(-0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short), a }
}
/** @param {Color} color */
const linear = ({ r, g, b }) => [r, g, b].map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
/** @param {number} value @param {number} [places] */
const round = (value, places = 0) => String(Number(value.toFixed(places)) || 0)
/** @param {Color} color */
const hexColor = ({ r, g, b, a }) => `#${hexOf([r, g, b, ...(a < 1 ? [a] : [])].map((value) => Math.round(value * 255)))}`
/** @param {Color} color @param {Say} say @returns {Row[]} */
function colorRows(color, say) {
  const { r, g, b, a } = color
  const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)]
  const [light, spread] = [(most + least) / 2, most - least]
  const hue = spread < 1e-9 ? 0 : (most === r ? (g - b) / spread + 6 : most === g ? (b - r) / spread + 2 : (r - g) / spread + 4) * 60
  const strong = spread < 1e-9 ? 0 : spread / (1 - Math.abs(2 * light - 1))
  const [lr, lg, lb] = linear(color)
  const [long, medium, short] = [0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb, 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb, 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb].map(Math.cbrt)
  const [x, y] = [1.9779984951 * long - 2.428592205 * medium + 0.4505937099 * short, 0.0259040371 * long + 0.7827717662 * medium - 0.808675766 * short]
  const chroma = Math.hypot(x, y)
  const end = a < 1 ? ` / ${round(a, 2)}` : ''
  const bright = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb
  /** @param {string} label @param {number} contrast @returns {Row} */
  const contrast = (label, contrast) => ({ label, value: `${contrast.toFixed(2)} : 1`, note: contrast >= 7 ? 'AAA' : contrast >= 4.5 ? 'AA' : contrast >= 3 ? say('AA for large text only', '仅大号文字达到 AA') : say('too little for text', '不适合文字'), tone: contrast >= 4.5 ? 'success' : contrast >= 3 ? 'warning' : 'danger' })
  return [
    { label: 'HEX', value: hexColor(color) },
    { label: 'RGB', value: `rgb(${[r, g, b].map((value) => Math.round(value * 255)).join(' ')}${end})` },
    { label: 'HSL', value: `hsl(${round(hue % 360)} ${round(strong * 100)}% ${round(light * 100)}%${end})` },
    { label: 'OKLCH', value: `oklch(${round(0.2104542553 * long + 0.793617785 * medium - 0.0040720468 * short, 3)} ${round(chroma, 3)} ${chroma < 1e-4 ? 0 : round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360, 1)}${end})` },
    contrast(say('On white', '在白底上'), 1.05 / (bright + 0.05)),
    contrast(say('On black', '在黑底上'), (bright + 0.05) / 0.05),
  ]
}

// ---- Comparing

/**
 * What to take out of one list and put into the other to make them equal, by Myers' method.
 * @param {string[]} one @param {string[]} two @param {(item: string) => string} same what is compared
 * @returns {{ type: 'same' | 'remove' | 'add', text: string }[]}
 */
function compare(one, two, same) {
  const [a, b] = [one.map(same), two.map(same)]
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const [n, m] = [a.length - start - end, b.length - start - end]
  /** @type {{ type: 'same' | 'remove' | 'add', text: string }[]} */
  const middle = []
  /** @type {Int32Array[]} */
  const trace = []
  const most = Math.min(n + m, 1500)
  const reach = new Int32Array(2 * most + 3)
  let steps = -1
  search: for (let d = 0; d <= most; d++) {
    trace.push(reach.slice(most - d, most + d + 3))
    for (let k = -d; k <= d; k += 2) {
      const at = k + most + 1
      let x = k === -d || (k !== d && reach[at - 1] < reach[at + 1]) ? reach[at + 1] : reach[at - 1] + 1
      while (x < n && x - k < m && a[start + x] === b[start + x - k]) x++
      reach[at] = x
      if (x >= n && x - k >= m) {
        steps = d
        break search
      }
    }
  }
  if (steps < 0) {
    // They have next to nothing in common.
    for (const text of one.slice(start, start + n)) middle.push({ type: 'remove', text })
    for (const text of two.slice(start, start + m)) middle.push({ type: 'add', text })
  } else {
    let [x, y] = [n, m]
    for (let d = steps; d >= 0; d--) {
      const before = trace[d]
      const k = x - y
      const at = k + d + 1
      const from = k === -d || (k !== d && before[at - 1] < before[at + 1]) ? k + 1 : k - 1
      const [px, py] = d === 0 ? [0, 0] : [before[from + d + 1], before[from + d + 1] - from]
      while (x > px && y > py) {
        x--
        y--
        middle.push({ type: 'same', text: two[start + y] })
      }
      if (d === 0) break
      if (x === px) middle.push({ type: 'add', text: two[start + --y] })
      else middle.push({ type: 'remove', text: one[start + --x] })
    }
    middle.reverse()
  }
  return [...two.slice(0, start).map((text) => ({ type: /** @type {const} */ ('same'), text })), ...middle, ...two.slice(two.length - end).map((text) => ({ type: /** @type {const} */ ('same'), text }))]
}
/** Two lines that took each other's place, with what differs between them marked. @param {string} one @param {string} two @returns {[Part[], Part[]]} */
function compareLine(one, two) {
  /** @param {string} line */
  const words = (line) => line.match(/[\p{L}\p{N}_]+|\s+|./gsu) ?? []
  const parts = one.length + two.length > 4000 ? [] : compare(words(one), words(two), (word) => word)
  const alike = parts.reduce((sum, { type, text }) => sum + (type === 'same' && text.trim() ? text.length : 0), 0)
  if (alike * 3 < Math.min(one.trim().length, two.trim().length)) return [[{ text: one, mark: 'remove' }], [{ text: two, mark: 'add' }]]
  /** @param {'remove' | 'add'} mark @returns {Part[]} */
  const side = (mark) => parts.filter(({ type }) => type === 'same' || type === mark).map(({ type, text }) => (type === 'same' ? { text } : { text, mark }))
  // The words that stayed are of the other line where only their spaces differ.
  return [side('remove'), side('add')]
}

// ---- Small ones

/** @param {string} text */
const wordsOf = (text) => text.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2').match(/[\p{L}\p{N}]+/gu) ?? []
/** @param {string} word */
const capital = (word) => word.slice(0, 1).toUpperCase() + word.slice(1).toLowerCase()
/** @param {string} text @param {boolean} [first] whether the first word has a capital too */
function camel(text, first) {
  return wordsOf(text).map((word, i) => (i || first ? capital(word) : word.toLowerCase())).join('')
}
/** @param {number} count */
const sizeOf = (count) => (count < 1000 ? `${count} B` : `${count < 1e6 ? (count / 1e3).toFixed(1) : (count / 1e6).toFixed(1)} ${count < 1e6 ? 'kB' : 'MB'}`)

/** @param {string} text @returns {{ value: bigint, base: number } | null} */
function readNumber(text) {
  const clean = text.trim().replace(/(?<=[\da-f])(?:[_,]|\s(?=\d{3}(?!\d)))(?=[\da-f])/gi, '')
  const [, minus, prefix = '', digits] = /^(-?)(0x|0b|0o|#)?([\da-f]+)n?$/i.exec(clean) ?? []
  if (!digits || digits.length > 400) return null
  const base = { '0x': 16, '#': 16, '0b': 2, '0o': 8 }[prefix.toLowerCase()] ?? (/^\d+$/.test(digits) ? 10 : 16)
  if (!(base === 16 ? /^[\da-f]+$/i : base === 10 ? /^\d+$/ : base === 8 ? /^[0-7]+$/ : /^[01]+$/).test(digits)) return null
  const value = BigInt(base === 10 ? digits : `0${{ 16: 'x', 8: 'o', 2: 'b' }[base]}${digits}`)
  return { value: minus ? -value : value, base }
}
/** @param {string} text @param {number} size @param {string} by */
const grouped = (text, size, by) => text.replace(new RegExp(`\\B(?=(?:[\\da-f]{${size}})+$)`, 'gi'), by)

/** @param {string} text */
function readAddress(text) {
  const [, scheme, user, host, port, path, query, hash] = /^([a-z][a-z\d+.-]*):\/\/(?:([^/?#@\s]*)@)?(\[[^\]\s]*\]|[^/?#:\s]*)(?::(\d+))?([^?#\s]*)(?:\?([^#\s]*))?(?:#(\S*))?$/i.exec(text.trim()) ?? []
  return scheme ? { scheme, user, host, port, path, query, hash } : null
}
/** @param {string} text @returns {{ version: string, at: number | null } | null} what an identifier says about itself */
function readId(text) {
  const clean = text.trim().replace(/^urn:uuid:|[{}]/gi, '').toLowerCase()
  const [, version] = /^[\da-f]{8}-[\da-f]{4}-([\da-f])[\da-f]{3}-[\da-f]{4}-[\da-f]{12}$/.exec(clean) ?? []
  const hex = clean.replace(/-/g, '')
  if (version) {
    const at = version === '7' ? parseInt(hex.slice(0, 12), 16) : version === '1' ? Number((BigInt(`0x${hex.slice(13, 16)}${hex.slice(8, 12)}${hex.slice(0, 8)}`) - 122_192_928_000_000_000n) / 10_000n) : null
    return { version: `UUID v${version}`, at }
  }
  if (!/^[0-7][\da-hjkmnp-tv-z]{25}$/.test(clean)) return null
  return { version: 'ULID', at: [...clean.slice(0, 10)].reduce((sum, char) => sum * 32 + CROCKFORD.indexOf(char.toUpperCase()), 0) }
}
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** @param {string} text @returns {{ head: Node, body: Node } | null} */
function readToken(text) {
  const [, ...parts] = /^(?:bearer\s+)?([\w-]+)\.([\w-]+)\.([\w-]*)$/i.exec(text.trim()) ?? []
  const [head, body] = parts.slice(0, 2).map((part) => {
    const plain = fromBytes(fromBase64(part) ?? [255])
    try {
      return plain?.startsWith('{') ? readJson(plain, (en) => en).values[0] : null
    } catch {
      return null
    }
  })
  return head && body ? { head, body } : null
}

// ---- The tools

/** @type {Input} */
const TEXT = { key: 'text', label: { en: 'Text', zh: '文本' }, lines: true }
const ZONES = ['America/Los_Angeles', 'America/New_York', 'America/Sao_Paulo', 'Europe/London', 'Europe/Berlin', 'Europe/Moscow', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Shanghai', 'Asia/Tokyo', 'Australia/Sydney']
/** @param {string} text @param {Say} say */
function needed(text, say) {
  if (text.length > MOST) throw new Wrong(say('This is more than 2 million characters.', '内容超过 200 万个字符。'))
  return text
}
/** @param {string} key @param {Words} label @param {boolean} [on] @returns {Option} */
const onOff = (key, label, on) => ({ key, label, value: on ? '1' : '' })

/** @type {Tool[]} */
const TOOLS = [
  {
    id: 'json',
    title: { en: 'JSON', zh: 'JSON' },
    inputs: [{ ...TEXT, label: { en: 'JSON', zh: 'JSON' } }],
    options: [
      { key: 'to', label: { en: 'Write as', zh: '输出为' }, value: '2', choices: [['2', { en: '2 spaces', zh: '2 个空格' }], ['4', { en: '4 spaces', zh: '4 个空格' }], ['tab', { en: 'Tabs', zh: '制表符' }], ['line', { en: 'One line', zh: '一行' }], ['ts', 'TypeScript'], ['yaml', 'YAML'], ['csv', 'CSV']] },
      onOff('sort', { en: 'Sort keys', zh: '按键排序' }),
    ],
    sample: { text: '{"id": 12345678901234567890, "name": "Ann", "tags": ["a", "b"], "address": {"city": "Bern", "zip": null}}' },
    run({ text, to, sort }, { say }) {
      const { values, loose } = readJson(needed(text, say), say)
      const indent = to === 'tab' ? '\t' : ' '.repeat(Number(to) || 0)
      /** @param {Node[]} found */
      const write = (found) => {
        const nodes = sort ? found.map(sorted) : found
        /** @type {Node} */
        const whole = nodes.length === 1 ? nodes[0] : { type: 'array', items: nodes }
        return to === 'ts' ? writeTypes(whole) : to === 'yaml' ? writeYaml(whole) : to === 'csv' ? writeCsv(nodes, say) : nodes.map((node) => writeJson(node, indent)).join('\n')
      }
      const [first] = values
      if (values.length === 1 && first.type === 'string' && /^\s*[[{]/.test(first.value)) {
        // A log or a field often holds JSON as a text.
        const inside = /** @type {Section} */ ({ kind: 'text', label: say('The JSON inside this text', '这段文本里的 JSON'), value: write(readJson(first.value, say).values) })
        return [inside, { kind: 'text', label: say('The text itself', '文本本身'), value: first.value }]
      }
      return [
        ...(loose ? [/** @type {Section} */ ({ kind: 'note', tone: 'warning', text: say('This was not strict JSON: comments, quotes, commas or words were put right.', '原文不是严格的 JSON：已修正注释、引号、逗号或特殊写法。') })] : []),
        { kind: 'text', label: values.length > 1 ? say(`${values.length} values`, `${values.length} 个值`) : say('Result', '结果'), value: write(values) },
      ]
    },
  },
  {
    id: 'encode',
    title: { en: 'Encode and decode', zh: '编码和解码' },
    inputs: [TEXT],
    options: [{ key: 'way', label: { en: 'Direction', zh: '方向' }, value: 'decode', choices: [['decode', { en: 'Decode', zh: '解码' }], ['encode', { en: 'Encode', zh: '编码' }]] }],
    sample: { text: 'S2V0dHUg4pyoIOS9oOWlvQ==' },
    run({ text, way }, { say }) {
      needed(text, say)
      const names = { base64: 'Base64', url: say('Address (percent encoding)', '网址（百分号编码）'), html: say('HTML entities', 'HTML 实体'), escapes: say('Escapes', '转义字符'), hex: say('Hexadecimal bytes', '十六进制字节') }
      if (way === 'encode') {
        const bytes = toBytes(text)
        return [
          { kind: 'text', label: names.base64, value: toBase64(bytes) },
          ...(toBase64(bytes, true) === toBase64(bytes) ? [] : [/** @type {Section} */ ({ kind: 'text', label: say('Base64 for addresses', 'Base64（网址安全）'), value: toBase64(bytes, true) })]),
          { kind: 'text', label: names.url, value: encodeURIComponent(text.replace(/[\ud800-\udfff]/gu, '\ufffd')) },
          { kind: 'text', label: names.html, value: escapeHtml(text) },
          { kind: 'text', label: say('JSON text', 'JSON 字符串'), value: JSON.stringify(text) },
          { kind: 'text', label: 'Unicode', value: escapeUnits(text) },
          { kind: 'text', label: names.hex, value: hexOf(bytes).replace(/..(?=.)/g, '$& ') },
        ]
      }
      const bytes = fromBase64(text)
      const plain = bytes && fromBytes(bytes)
      const raw = unhex(text)
      /** @type {[string, string | null][]} */
      const found = [
        [names.base64, readable(plain) ? plain : null],
        // A plus alone is no sign of it: Base64 has them as well.
        [names.url, /%[\da-f]{2}/i.test(text) ? unescapeUrl(text) : null],
        [names.html, unescapeHtml(text)],
        [names.escapes, unescapeText(text)],
        [names.hex, raw && fromBytes(raw)],
      ]
      const sections = found.filter(([, value]) => value !== null && value !== text && readable(value)).map(([label, value]) => /** @type {Section} */ ({ kind: 'text', label, value }))
      if (sections.length) return sections
      if (bytes && bytes.length && text.trim().length > 15) return [{ kind: 'note', tone: 'info', text: say(`This may be Base64 of ${sizeOf(bytes.length)} of data that is not text.`, `这可能是 Base64，内容是 ${sizeOf(bytes.length)} 的非文本数据。`) }, { kind: 'text', label: names.hex, value: hexOf(bytes.slice(0, 256)).replace(/..(?=.)/g, '$& ') + (bytes.length > 256 ? ' …' : '') }]
      return [{ kind: 'note', tone: 'info', text: say('Nothing here is encoded in a way this tool knows.', '这里没有这个工具认识的编码。') }]
    },
  },
  {
    id: 'jwt',
    title: { en: 'JWT', zh: 'JWT' },
    inputs: [{ ...TEXT, label: { en: 'Token', zh: '令牌' } }],
    options: [],
    sample: { text: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI0MiIsIm5hbWUiOiJBbm4iLCJpYXQiOjE3NjcyMjU2MDAsImV4cCI6MTc2NzMxMjAwMH0.c2lnbmF0dXJl' },
    run({ text }, env) {
      const { say, now } = env
      const token = readToken(text)
      if (!token) throw new Wrong(say('A token has three parts with dots between them, and the first two hold JSON.', '令牌由三段组成，中间用点分隔，前两段是 JSON。'))
      const claims = token.body.type === 'object' ? new Map(token.body.entries) : new Map()
      /** @param {string} name */
      const time = (name) => {
        const node = claims.get(name)
        return node?.type === 'number' ? Number(node.raw) * 1000 : null
      }
      const [expires, starts] = [time('exp'), time('nbf')]
      /** @type {Row[]} */
      const rows = /** @type {[string, string][]} */ ([['iat', say('Issued', '签发时间')], ['nbf', say('Valid from', '生效时间')], ['exp', say('Expires', '过期时间')]]).flatMap(([name, label]) => {
        const at = time(name)
        return at === null || Math.abs(at) > 8.64e15 ? [] : [{ label, value: clock(at, HERE).text, note: ago(at, env) }]
      })
      return [
        expires !== null && expires <= now
          ? { kind: 'note', tone: 'danger', text: say(`It expired ${ago(expires, env)}. The signature is not checked.`, `已在${ago(expires, env)}过期。签名没有校验。`) }
          : starts !== null && starts > now
            ? { kind: 'note', tone: 'warning', text: say(`It is valid ${ago(starts, env)}. The signature is not checked.`, `${ago(starts, env)}才生效。签名没有校验。`) }
            : { kind: 'note', tone: 'info', text: expires === null ? say('It does not say when it expires. The signature is not checked.', '没有写明过期时间。签名没有校验。') : say(`It expires ${ago(expires, env)}. The signature is not checked.`, `${ago(expires, env)}过期。签名没有校验。`) },
        ...(rows.length ? [/** @type {Section} */ ({ kind: 'rows', rows })] : []),
        { kind: 'text', label: say('Payload', '载荷'), value: writeJson(token.body, '  ') },
        { kind: 'text', label: say('Header', '头部'), value: writeJson(token.head, '  ') },
      ]
    },
  },
  {
    id: 'time',
    title: { en: 'Time', zh: '时间' },
    inputs: [{ key: 'text', label: { en: 'Timestamp or date, one on each line', zh: '时间戳或日期，每行一个' }, lines: true, hint: { en: 'Now', zh: '现在' } }],
    options: [{ key: 'zone', label: { en: 'Also in', zh: '同时显示' }, value: '', choices: [['', { en: 'No other zone', zh: '不显示其他时区' }], ...ZONES.map((zone) => /** @type {[string, string]} */ ([zone, zone.replace(/_/g, ' ')]))] }],
    sample: { text: '1767225600' },
    run({ text, zone }, env) {
      const { say, now } = env
      const lines = needed(text, say).split('\n').filter((line) => line.trim())
      if (lines.length === 0) return [{ kind: 'rows', rows: timeRows(now, zone, env) }]
      const times = lines.slice(0, 500).map((line) => ({ line: line.trim(), time: readTime(line) }))
      const [{ time: first }] = times
      if (times.length === 1) {
        if (!first) throw new Wrong(say('This is no timestamp and no date, such as 1767225600 or 2026-01-01 08:30.', '这不是时间戳，也不是日期，例如 1767225600 或 2026-01-01 08:30。'))
        return [{ kind: 'rows', rows: timeRows(first.at, zone, env) }]
      }
      const last = times[times.length - 1].time
      return [
        ...(first && last ? [/** @type {Section} */ ({ kind: 'rows', rows: [{ label: say('From the first to the last', '第一个到最后一个'), value: lengthOf(last.at - first.at, say, 4) }] })] : []),
        { kind: 'rows', rows: times.map(({ line, time }) => (time ? { label: clip(line, 60), value: /[-:]/.test(line.slice(1)) ? String(Math.floor(time.at / 1000)) : clock(time.at, ZONED && zone ? zone : HERE).text, note: ago(time.at, env) } : { label: clip(line, 60), value: say('not a time', '不是时间'), tone: 'warning' })) },
      ]
    },
  },
  {
    id: 'cron',
    title: { en: 'Cron', zh: 'Cron' },
    inputs: [{ key: 'text', label: { en: 'Schedule: minute, hour, day, month, weekday', zh: '计划：分钟 小时 日 月 星期' } }],
    options: [],
    sample: { text: '30 9 * * mon-fri' },
    run({ text }, env) {
      const { say, now } = env
      const { fields, parts } = readCron(text, say)
      const times = nextTimes(fields, parts, now, 8)
      const either = !parts[2].startsWith('*') && !parts[4].startsWith('*')
      return [
        times.length ? { kind: 'rows', label: say(`Next times (${HERE || offsetName(clock(now, HERE).offset)})`, `接下来的时间（${HERE || offsetName(clock(now, HERE).offset)}）`), rows: times.map((at) => ({ label: dayName(new Date(at).getDay(), say), value: clock(at, HERE).text, note: ago(at, env) })) } : { kind: 'note', tone: 'warning', text: say('There is no such day, so this never runs.', '没有这样的日期，所以它永远不会运行。') },
        { kind: 'rows', label: say('What each field says', '每个字段的含义'), rows: parts.map((part, n) => ({ label: say(CRON[n][0].en, CRON[n][0].zh), value: cronField(part, n, fields[n], say) })) },
        ...(either ? [/** @type {Section} */ ({ kind: 'note', tone: 'info', text: say('With both a day of the month and a weekday, it runs when either fits.', '同时写了日和星期时，满足其中一个就会运行。') })] : []),
      ]
    },
  },
  {
    id: 'regex',
    title: { en: 'Regular expression', zh: '正则表达式' },
    inputs: [
      { key: 'pattern', label: { en: 'Expression', zh: '表达式' }, hint: { en: '(\\w+)@(\\w+)', zh: '(\\w+)@(\\w+)' } },
      { key: 'by', label: { en: 'Replace with (optional)', zh: '替换为（可选）' }, hint: { en: '$1, $<name>, $&', zh: '$1、$<name>、$&' } },
      TEXT,
    ],
    options: [onOff('g', { en: 'All matches', zh: '全部匹配' }, true), onOff('i', { en: 'Ignore case', zh: '忽略大小写' }), onOff('m', { en: '^ and $ on each line', zh: '^ 和 $ 匹配每行' }), onOff('s', { en: '. takes line ends', zh: '. 匹配换行' }), onOff('u', { en: 'Unicode', zh: 'Unicode' })],
    sample: { pattern: '(?<user>[\\w.]+)@(?<host>\\w+\\.\\w+)', by: '$<user> at $<host>', text: 'Ask ann@example.com or bob.lee@example.org.' },
    run({ text, pattern, by, ...flags }, { say }) {
      if (!pattern) return []
      let expression
      const used = ['g', 'i', 'm', 's', 'u'].filter((flag) => flags[flag]).join('')
      try {
        // What came after /…/ is taken as well.
        expression = new RegExp(pattern, used)
      } catch (error) {
        throw new Wrong(String(/** @type {Error} */ (error).message))
      }
      const matches = []
      for (const match of flags.g ? needed(text, say).matchAll(expression) : [expression.exec(text)]) {
        if (!match || matches.push(match) >= 5000) break
      }
      if (matches.length === 0) return [{ kind: 'note', tone: 'info', text: say('No match.', '没有匹配。') }]
      /** @type {Part[]} */
      const parts = []
      let at = 0
      for (const [n, match] of matches.entries()) {
        const start = /** @type {number} */ (match.index)
        parts.push({ text: text.slice(at, start) }, { text: match[0], mark: n % 2 ? 'other' : 'match' })
        at = start + match[0].length
      }
      parts.push({ text: text.slice(at) })
      return [
        { kind: 'marks', label: say(matches.length === 1 ? '1 match' : `${matches.length}${matches.length === 5000 ? '+' : ''} matches`, `${matches.length}${matches.length === 5000 ? '+' : ''} 处匹配`), parts: parts.filter((part) => part.text) },
        ...(by ? [/** @type {Section} */ ({ kind: 'text', label: say('Replaced', '替换后'), value: text.replace(expression, unescapeText(by)) })] : []),
        {
          kind: 'rows',
          label: say('Matches', '匹配内容'),
          rows: matches.slice(0, 200).map((match, n) => {
            const names = Object.keys(match.groups ?? {})
            const groups = match.slice(1).map((group, i) => `${names.length === match.length - 1 ? names[i] : `$${i + 1}`} = ${group === undefined ? say('nothing', '无') : clip(group, 200)}`)
            return { label: `${n + 1}`, value: clip(match[0], 1000), note: [say(`at ${match.index}`, `位置 ${match.index}`), ...groups].join(' · ') }
          }),
        },
      ]
    },
  },
  {
    id: 'diff',
    title: { en: 'Compare', zh: '对比' },
    inputs: [{ ...TEXT, label: { en: 'Before', zh: '修改前' } }, { key: 'other', label: { en: 'After', zh: '修改后' }, lines: true }],
    options: [onOff('blanks', { en: 'Ignore spaces', zh: '忽略空白' }), onOff('json', { en: 'As JSON, keys in any order', zh: '按 JSON 对比，忽略键的顺序' })],
    sample: { text: 'name: shop\nport: 3000\nlog: info', other: 'name: shop\nport: 8080\nlog: info\nretries: 3' },
    run({ text, other, blanks, json }, { say }) {
      if (!text && !other) return []
      /** @param {string} side */
      const lines = (side) => (json ? readJson(side, say).values.map((node) => writeJson(sorted(node), '  ')).join('\n') : needed(side, say).replace(/\r\n/g, '\n').replace(/\n$/, '')).split('\n')
      const changes = compare(lines(text), lines(other), blanks ? (line) => line.replace(/\s+/g, ' ').trim() : (line) => line)
      const [removed, added] = ['remove', 'add'].map((kind) => changes.filter(({ type }) => type === kind).length)
      if (!removed && !added) return [{ kind: 'note', tone: 'success', text: say('Both are the same.', '两边一样。') }]
      /** @type {Part[]} */
      const parts = []
      for (let i = 0; i < changes.length; ) {
        let end = i
        while (end < changes.length && (changes[end].type === 'same') === (changes[i].type === 'same')) end++
        const run = changes.slice(i, end)
        if (run[0].type === 'same') {
          // Three lines around each change are enough to find it.
          const [before, after] = [i > 0 ? 3 : 0, end < changes.length ? 3 : 0]
          const shown = run.length <= before + after + 1 ? run : [...run.slice(0, before), null, ...run.slice(run.length - after)]
          for (const line of shown) parts.push(line ? { text: `  ${line.text}\n` } : { text: `  ⋯ ${say(`${run.length - before - after} lines alike`, `${run.length - before - after} 行相同`)}\n`, mark: 'faint' })
        } else {
          const [gone, came] = [run.filter(({ type }) => type === 'remove'), run.filter(({ type }) => type === 'add')]
          const pairs = gone.length === came.length ? gone.map(({ text: line }, n) => compareLine(line, came[n].text)) : null
          for (const [n, line] of gone.entries()) parts.push({ text: '- ', mark: 'remove' }, ...(pairs ? pairs[n][0] : [{ text: line.text, mark: /** @type {const} */ ('remove') }]), { text: '\n' })
          for (const [n, line] of came.entries()) parts.push({ text: '+ ', mark: 'add' }, ...(pairs ? pairs[n][1] : [{ text: line.text, mark: /** @type {const} */ ('add') }]), { text: '\n' })
        }
        i = end
      }
      return [{ kind: 'marks', label: say(`${removed} ${removed === 1 ? 'line' : 'lines'} removed, ${added} added`, `删除 ${removed} 行，新增 ${added} 行`), parts }]
    },
  },
  {
    id: 'text',
    title: { en: 'Text', zh: '文本' },
    inputs: [TEXT],
    options: [{ key: 'lines', label: { en: 'Lines', zh: '处理行' }, value: '', choices: [['', { en: 'As they are', zh: '保持原样' }], ['sort', { en: 'Sort', zh: '排序' }], ['unique', { en: 'Without repeats', zh: '去除重复' }], ['reverse', { en: 'In reverse', zh: '反转顺序' }], ['trim', { en: 'Without blanks around and empty ones', zh: '去除首尾空白和空行' }], ['join', { en: 'On one line, with commas', zh: '合并成一行，用逗号分隔' }]] }],
    sample: { text: 'user profile image' },
    run({ text, lines: how }, { say }) {
      if (!needed(text, say)) return []
      const lines = text.replace(/\r\n/g, '\n').split('\n')
      const trimmed = lines.map((line) => line.trim()).filter(Boolean)
      /** @type {Record<string, () => string[]>} */
      const ways = { sort: () => [...lines].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), unique: () => [...new Set(lines)], reverse: () => [...lines].reverse(), trim: () => trimmed, join: () => [trimmed.join(', ')] }
      const done = ways[how]?.()
      const words = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0
      const parts = lines.length === 1 && text.length <= 200 ? wordsOf(text) : []
      /** @type {Row[]} */
      const cases = parts.length
        ? [camel(text), camel(text, true), ...['_', '-'].map((by) => parts.join(by).toLowerCase()), parts.join('_').toUpperCase(), parts.map(capital).join(' ')].map((value, n) => ({ label: ['camelCase', 'PascalCase', 'snake_case', 'kebab-case', 'CONSTANT_CASE', 'Title Case'][n], value }))
        : []
      return [
        ...(done ? [/** @type {Section} */ ({ kind: 'text', label: say(done.length === 1 ? '1 line' : `${done.length} lines`, `${done.length} 行`), value: done.join('\n') })] : []),
        ...(cases.length && !done ? [/** @type {Section} */ ({ kind: 'rows', label: say('As a name', '命名格式'), rows: cases })] : []),
        {
          kind: 'rows',
          label: say('Counted', '统计'),
          rows: [
            { label: say('Characters', '字符'), value: String([...text].length), note: say(`${[...text.replace(/\s/g, '')].length} without spaces`, `不含空白 ${[...text.replace(/\s/g, '')].length}`) },
            { label: say('Words', '词数'), value: String(words), note: say('each Chinese or Japanese character is one', '每个汉字算一个') },
            { label: say('Lines', '行数'), value: String(lines.length) },
            { label: say('Bytes in UTF-8', 'UTF-8 字节'), value: String(toBytes(text).length) },
          ],
        },
        ...(cases.length || how ? [] : [/** @type {Section} */ ({ kind: 'text', label: say('In lower case', '全部小写'), value: text.toLowerCase() }), /** @type {Section} */ ({ kind: 'text', label: say('In upper case', '全部大写'), value: text.toUpperCase() })]).filter(() => text.length <= 5000 && text.toLowerCase() !== text.toUpperCase()),
      ]
    },
  },
  {
    id: 'hash',
    title: { en: 'Hash', zh: '哈希' },
    inputs: [TEXT, { key: 'key', label: { en: 'Key, for an HMAC (optional)', zh: '密钥，用于 HMAC（可选）' } }],
    options: [{ key: 'as', label: { en: 'Write as', zh: '输出为' }, value: 'hex', choices: [['hex', { en: 'Hexadecimal', zh: '十六进制' }], ['base64', 'Base64']] }],
    sample: { text: 'The quick brown fox jumps over the lazy dog' },
    run({ text, key, as }, { say }) {
      const bytes = toBytes(needed(text, say))
      const write = as === 'base64' ? toBase64 : hexOf
      return [{ kind: 'rows', label: say(`Of ${sizeOf(bytes.length)} of UTF-8 text`, `${sizeOf(bytes.length)} 的 UTF-8 文本`), rows: HASHES.map(([name, hash, block]) => ({ label: key ? `HMAC-${name}` : name, value: write(key ? hmac(hash, block, toBytes(key), bytes) : hash(bytes)) })) }]
    },
  },
  {
    id: 'id',
    title: { en: 'IDs and passwords', zh: 'ID 和密码' },
    inputs: [{ key: 'one', label: { en: 'A UUID or ULID to read (optional)', zh: '要读取的 UUID 或 ULID（可选）' } }],
    options: [
      { key: 'kind', label: { en: 'Kind', zh: '类型' }, value: 'v4', choices: [['v4', 'UUID v4'], ['v7', { en: 'UUID v7, in order of time', zh: 'UUID v7，按时间排序' }], ['ulid', 'ULID'], ['nano', 'Nano ID'], ['password', { en: 'Password', zh: '密码' }], ['hex', { en: 'Random bytes', zh: '随机字节' }]] },
      { key: 'count', label: { en: 'How many', zh: '数量' }, value: '5', number: [1, 100] },
      { key: 'length', label: { en: 'Length', zh: '长度' }, value: '21', number: [4, 64], when: ['kind', 'nano', 'password', 'hex'] },
    ],
    sample: {},
    again: true,
    run({ one, kind, count, length }, env) {
      const { say, now, random } = env
      if (one) {
        const known = readId(one)
        if (!known) throw new Wrong(say('This is no UUID and no ULID.', '这不是 UUID，也不是 ULID。'))
        return [
          { kind: 'rows', rows: [{ label: say('Kind', '类型'), value: known.version }, ...(known.at === null ? [] : [{ label: say('Made', '生成时间'), value: clock(known.at, HERE).text, note: ago(known.at, env) }])] },
          ...(known.at === null ? [/** @type {Section} */ ({ kind: 'note', tone: 'info', text: say('This kind does not hold a time.', '这种类型不包含时间。') })] : []),
        ]
      }
      const [many, long] = [Math.min(100, Math.max(1, Math.floor(Number(count)) || 1)), Math.min(64, Math.max(4, Math.floor(Number(length)) || 21))]
      /** @param {string} from @param {number} size every character as likely as the others */
      const pick = (from, size) => {
        let text = ''
        while (text.length < size) for (const byte of random(size)) if (byte < 256 - (256 % from.length) && text.length < size) text += from[byte % from.length]
        return text
      }
      const letters = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ'
      const make = {
        v4: () => uuid(random(16), 4),
        v7: () => uuid([5, 4, 3, 2, 1, 0].map((n) => Math.floor(now / 256 ** n) % 256).concat(random(10)), 7),
        ulid: () => Array.from({ length: 10 }, (_none, n) => CROCKFORD[Math.floor(now / 32 ** (9 - n)) % 32]).join('') + pick(CROCKFORD, 16),
        nano: () => pick(`${BASE64.slice(0, 62)}_-`, long),
        // Without characters that look alike, and with one of each kind.
        password: () => {
          for (;;) {
            const text = pick(`${letters}23456789!#$%&*+-=?@^_~`, long)
            if ([/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z\d]/].every((sort) => sort.test(text))) return text
          }
        },
        hex: () => hexOf(random(long)),
      }[kind]
      if (!make) throw new Wrong(say('This kind is not known.', '不认识这种类型。'))
      return [{ kind: 'text', label: say('New ones', '生成结果'), value: Array.from({ length: many }, make).join('\n') }]
    },
  },
  {
    id: 'number',
    title: { en: 'Number', zh: '数字' },
    inputs: [{ key: 'text', label: { en: 'Number, such as 255, 0xff or 0b1010', zh: '数字，例如 255、0xff 或 0b1010' } }],
    options: [],
    sample: { text: '0xdeadbeef' },
    run({ text }, { say }) {
      const number = readNumber(text)
      if (!number) throw new Wrong(say('This is no whole number.', '这不是整数。'))
      const { value } = number
      const [minus, size] = value < 0n ? ['-', -value] : ['', value]
      const bits = size.toString(2).length
      const signed = [8, 16, 32, 64].find((width) => width === bits && value > 0n)
      return [
        {
          kind: 'rows',
          rows: [
            { label: say('Decimal', '十进制'), value: value.toString(), ...(size > 9999n ? { note: grouped(value.toString(), 3, ',') } : {}) },
            { label: say('Hexadecimal', '十六进制'), value: `${minus}0x${size.toString(16)}` },
            { label: say('Octal', '八进制'), value: `${minus}0o${size.toString(8)}` },
            { label: say('Binary', '二进制'), value: `${minus}0b${size.toString(2)}`, note: say(bits === 1 ? '1 bit' : `${bits} bits`, `${bits} 位`) },
            ...(signed ? [{ label: say(`Signed, ${signed} bits`, `有符号 ${signed} 位`), value: BigInt.asIntN(signed, value).toString() }] : []),
            ...(value >= 1000n && value < 1n << 70n ? [{ label: say('As a size', '作为容量'), value: bytesIn(Number(value), 1000), note: bytesIn(Number(value), 1024) }] : []),
            ...(value >= 32n && value <= 0x10ffffn && (value < 0xd800n || value > 0xdfffn) ? [{ label: say('As a character', '作为字符'), value: String.fromCodePoint(Number(value)), note: `U+${size.toString(16).toUpperCase().padStart(4, '0')}` }] : []),
          ],
        },
      ]
    },
  },
  {
    id: 'color',
    title: { en: 'Color', zh: '颜色' },
    inputs: [{ key: 'text', label: { en: 'Color, such as #f97316 or rgb(249 115 22)', zh: '颜色，例如 #f97316 或 rgb(249 115 22)' } }],
    options: [],
    sample: { text: '#f97316' },
    run({ text }, { say }) {
      const color = readColor(text)
      if (!color) throw new Wrong(say('This is no color in hex, rgb(), hsl() or oklch().', '这不是 hex、rgb()、hsl() 或 oklch() 格式的颜色。'))
      return [{ kind: 'color', value: hexColor(color) }, { kind: 'rows', rows: colorRows(color, say) }]
    },
  },
  {
    id: 'url',
    title: { en: 'Address', zh: '网址' },
    inputs: [{ ...TEXT, label: { en: 'Address', zh: '网址' } }],
    options: [],
    sample: { text: 'https://ann@example.com:8443/search/caf%C3%A9?q=red+shoes&page=2#top' },
    run({ text }, { say }) {
      const address = readAddress(text)
      if (!address) throw new Wrong(say('This is no whole address, such as https://example.com/path?a=1.', '这不是完整的网址，例如 https://example.com/path?a=1。'))
      const { scheme, user, host, port, path, query, hash } = address
      /** @type {[string, string | undefined][]} */
      const parts = [[say('Scheme', '协议'), scheme], [say('User', '用户'), user], [say('Host', '主机'), host], [say('Port', '端口'), port], [say('Path', '路径'), path && path !== '/' ? (safely(path) ?? path) : undefined], [say('Fragment', '片段'), hash && (safely(hash) ?? hash)]]
      const values = (query ?? '').split('&').filter(Boolean).map((pair) => {
        const [name, ...rest] = pair.split('=')
        return { label: unescapeUrl(name) ?? name, value: unescapeUrl(rest.join('=')) ?? rest.join('=') }
      })
      return [{ kind: 'rows', rows: parts.flatMap(([label, value]) => (value ? [{ label, value }] : [])) }, ...(values.length ? [/** @type {Section} */ ({ kind: 'rows', label: say('Query', '查询参数'), rows: values })] : [])]
    },
  },
]
/** Percent encoding undone where a plus is a plus. @param {string} text */
const safely = (text) => unescapeUrl(text.replace(/\+/g, '%2B'))
/** @param {number[]} bytes @param {number} version */
function uuid(bytes, version) {
  const marked = bytes.map((byte, n) => (n === 6 ? (byte & 15) | (version << 4) : n === 8 ? (byte & 63) | 128 : byte))
  return hexOf(marked).replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}
/** @param {number} count @param {1000 | 1024} by */
function bytesIn(count, by) {
  const units = by === 1000 ? ['B', 'kB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB'] : ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB', 'ZiB']
  const step = Math.min(units.length - 1, Math.floor(Math.log(count) / Math.log(by) + 1e-9))
  return `${round(count / by ** step, 2)} ${units[step]}`
}
/** @param {string} id */
const toolOf = (id) => TOOLS.find((tool) => tool.id === id)
/** Whether an option is of use with what else is chosen. @param {Option} option @param {Values} values */
const fits = ({ when }, values) => !when || when.slice(1).includes(values[when[0]])
/** @param {Tool} tool @returns {Values} */
const defaults = ({ inputs, options }) => Object.fromEntries([...inputs.map(({ key }) => [key, '']), ...options.map(({ key, value }) => [key, value])])

/**
 * What a text may be, the likeliest first. `sure` says that it is worth an answer in Search.
 * @param {string} text @returns {{ tool: string, values?: Values, sure?: boolean }[]}
 */
function detect(text) {
  const clean = text.trim()
  if (!clean) return []
  /** @type {{ tool: string, values?: Values, sure?: boolean }[]} */
  const found = []
  const short = clean.length <= 200 && !clean.includes('\n')
  const bytes = clean.length >= 8 && clean.length < 100_000 && /^[\w+/=\s-]+$/.test(clean) ? fromBase64(clean) : null
  const plain = bytes && clean.replace(/[\s=]/g, '').length % 4 !== 1 ? fromBytes(bytes) : null
  if (/^(?:bearer\s+)?ey[\w-]+\.ey[\w-]+\.[\w-]*$/i.test(clean) && readToken(clean)) found.push({ tool: 'jwt', sure: true })
  if (/^[{[]/.test(clean) || (/^"/.test(clean) && /"$/.test(clean))) found.push({ tool: 'json' })
  if (readAddress(clean) && !/\s/.test(clean)) found.push({ tool: 'url', sure: true })
  if (/^(?:#[\da-f]{3,8}|(?:rgb|hsl|oklch)a?\(.*\))$/i.test(clean) && readColor(clean)) found.push({ tool: 'color', sure: true })
  if (short && readId(clean)) found.push({ tool: 'id', values: { one: clean }, sure: true })
  const time = short ? readTime(clean) : clean.length < 20_000 && clean.split('\n').every((line) => !line.trim() || readTime(line)) ? readTime(clean.split('\n')[0]) : null
  // From 2001 to 2096: other numbers are rarely a time.
  if (time && (time.unit === 'date' || (/^\d{10}(?:\d{3}){0,3}(?:\.\d+)?(?:\s|$)/.test(clean) && time.at > 978_307_200_000 && time.at < 4_000_000_000_000))) found.push({ tool: 'time', sure: true })
  if (/^(?:@[a-z]+|(?:[\d*][\d*/,-]*)(?:\s+[\da-z*][\da-z*/,-]*){4})$/i.test(clean) && short && isCron(clean)) found.push({ tool: 'cron', sure: true })
  const number = short && clean.length < 40 && readNumber(clean) !== null
  if (number && /^-?(?:0x|0b|0o)|^-?[\d_,]+$/i.test(clean)) found.push({ tool: 'number', sure: true })
  if (/%[\da-f]{2}/i.test(clean) || /\\u[\da-f]{4}|\\x[\da-f]{2}/i.test(clean) || /&(?:#\d+|#x[\da-f]+|[a-z]{2,8});/i.test(clean) || (readable(plain) && !/^\d+$|^[a-z]+$/i.test(clean)) || (clean.length >= 8 && readable(fromBytes(unhex(clean) ?? [255])) && !/^\d+$/.test(clean))) found.push({ tool: 'encode', values: { way: 'decode' }, sure: true })
  if (/^(?=.*\d)(?=.*[a-f])[\da-f]{6}$/i.test(clean)) found.push({ tool: 'color' })
  if (number && /\d/.test(clean)) found.push({ tool: 'number' })
  found.push({ tool: 'text' }, { tool: 'encode', values: { way: 'encode' } })
  return found.filter((one, n) => found.findIndex(({ tool }) => tool === one.tool) === n)
}
/** @param {string} text */
function isCron(text) {
  try {
    return readCron(text, (en) => en).fields.length === 5
  } catch {
    return false
  }
}

// ---- For Kettu: from here on it is the plugin's script

/** @typedef {import('../../../types/index.d.ts').PageBlock} PageBlock */
/** @typedef {{ tool: string, values: Record<string, Values> }} Kept what is on the page: its tool, and what each has in its inputs and options */

/** @param {string} locale @returns {Say} */
const words = (locale) => (en, zh) => (locale === 'zh-CN' ? zh : en)

function start() {
  const PAGE = 'toolbox'
  /** What was typed is only in memory; the options of the tools are stored. @type {Kept | null} */
  let kept = null
  /** What the last search found, for a click on it. @type {Map<string, Kept>} */
  const results = new Map()

  const state = async () => (kept ??= /** @type {Kept | null} */ (await kettu.call('storage.get', 'options')) ?? { tool: 'auto', values: {} })
  /** @param {Kept} next */
  async function keep(next) {
    const all = { ...(await state()).values, ...next.values }
    /** The options alone. @param {Tool} tool */
    const chosen = ({ id, options }) => Object.fromEntries(options.map(({ key, value }) => [key, String(all[id]?.[key] ?? value)]))
    const values = Object.fromEntries(TOOLS.map((tool) => [tool.id, chosen(tool)]))
    kept = { tool: next.tool, values: { ...values, [next.tool]: { ...values[next.tool], ...all[next.tool] } } }
    await kettu.call('storage.set', 'options', { tool: next.tool, values })
  }
  /** Puts something on the page, open or about to open. @param {Kept} next */
  async function hand(next) {
    await keep(next)
    await kettu.call('ui.postMessage', /** @type {any} */ ({ type: 'state', ...kept }), { view: PAGE })
    return { open: { view: PAGE } }
  }

  kettu.on('ui.message', async ({ message, frame }) => {
    const { type, tool, values } = /** @type {{ type?: string } & Partial<Kept>} */ (message ?? {})
    if (type === 'open') await kettu.call('ui.postMessage', /** @type {any} */ ({ type: 'state', ...(await state()) }), { frame })
    if (type === 'keep' && typeof tool === 'string' && values && typeof values === 'object') await keep({ tool, values })
  })
  kettu.on('action.run', () => ({ open: { view: PAGE } }))
  kettu.on('slot.run', async ({ id, text, item, locale }) => {
    if (id === 'find') {
      const found = results.get(String(item))
      return found ? hand(found) : { error: words(locale)('Search again.', '请重新搜索。') }
    }
    return hand({ tool: 'auto', values: { auto: { text: clip(text ?? '', 150_000) } } })
  })

  kettu.on('slot.search', async ({ query, locale }) => {
    const say = words(locale)
    const text = query.trim()
    if (text.length < 2) return []
    /** @type {import('../../../types/index.d.ts').SlotSearchRow[]} */
    const rows = []
    results.clear()
    /** @param {string} title @param {string} subtitle @param {Kept} open */
    const add = (title, subtitle, open) => {
      const id = `r${rows.length}`
      results.set(id, open)
      rows.push({ id, title: clip(title, 200), subtitle: clip(subtitle, 300), icon: 'tool' })
    }
    for (const { tool: id, values, sure } of detect(text)) {
      const tool = toolOf(id)
      // An address is looked for as it is, and a plain number is more often one of an issue.
      if (!sure || !tool || id === 'url' || (id === 'number' && !/^-?0[xbo]/i.test(text))) continue
      try {
        const sections = tool.run({ ...defaults(tool), text, ...values }, { say, now: Date.now(), random: () => [] })
        const shown = sections.flatMap((section) => (section.kind === 'rows' ? section.rows.map(({ value }) => value) : section.kind === 'text' ? [section.value.replace(/\s+/g, ' ')] : []))
        const note = sections.find((section) => section.kind === 'note')
        const title = id === 'cron' ? readCron(text, say).parts.map((part, n) => `${say(CRON[n][0].en, CRON[n][0].zh)}: ${cronField(part, n, readCron(text, say).fields[n], say)}`).join(' · ') : id === 'jwt' ? (shown.find((value) => value.startsWith('{')) ?? '') : shown[0]
        const more = id === 'cron' ? '' : id === 'jwt' ? (note?.kind === 'note' ? note.text : '') : shown.slice(1, 4).join(' · ')
        if (title) add(title, [say(tool.title.en, tool.title.zh), more].filter(Boolean).join(' · '), { tool: id, values: { [id]: { text, ...values } } })
      } catch {
        // It was not what it looked like.
      }
    }
    const wanted = text.toLowerCase()
    for (const { id, title } of TOOLS) {
      const names = [id, title.en, title.zh, ...(KEYWORDS[id] ?? [])].map((name) => name.toLowerCase())
      if (names.some((name) => name.startsWith(wanted))) add(say(title.en, title.zh), say('Open this tool', '打开这个工具'), { tool: id, values: {} })
    }
    return rows.slice(0, 8)
  })

  // Where the page cannot be shown, Kettu draws the same tools itself.
  kettu.on('view.data', async ({ locale }) => {
    const say = words(locale)
    const { tool: id, values } = await state()
    const own = values[id] ?? {}
    const [guess] = id === 'auto' ? detect(own.text ?? '') : []
    const tool = toolOf(guess?.tool ?? id)
    /** @param {Words | string} label */
    const name = (label) => (typeof label === 'string' ? label : say(label.en, label.zh))
    // An expression that never ends would stop the script, and with it the whole plugin.
    const shown = [{ id: 'auto', title: AUTO }, ...TOOLS.filter(({ id }) => id !== 'regex')]
    const asked = id === 'auto' ? null : toolOf(id)
    const now = { ...(asked ? defaults(asked) : {}), ...own }
    /** @type {import('../../../types/index.d.ts').FormBlock['fields']} */
    const fields = [
      ...(asked ? asked.inputs : [{ ...TEXT, label: PASTE }]).map((input) => ({ type: /** @type {const} */ ('text'), key: input.key, label: name(input.label), value: clip(now[input.key] ?? '', 2000), maxLength: 2000, ...(input.lines ? { lines: 5 } : {}) })),
      ...(asked?.options ?? []).filter((option) => fits(option, now) && (ZONED || option.key !== 'zone')).map(({ key, label, choices, number }) =>
        choices ? { type: /** @type {const} */ ('choice'), key, label: name(label), options: choices.map(([value, label]) => ({ value: value || 'none', label: name(label) })), value: now[key] || 'none' }
        : number ? { type: /** @type {const} */ ('number'), key, label: name(label), min: number[0], max: number[1], value: Number(now[key]) }
        : { type: /** @type {const} */ ('switch'), key, label: name(label), value: now[key] === '1' }),
    ]
    /** @type {PageBlock[]} */
    let blocks = []
    if (tool && tool.id !== 'regex' && (tool.again || Object.values(own).some(Boolean) || tool.id === 'time')) {
      const pool = tool.again ? (await Promise.all(Array.from({ length: 32 }, () => kettu.call('random.bytes', 256)))).flatMap((hex) => unhex(hex) ?? []) : []
      try {
        const sections = tool.run({ ...defaults(tool), ...own, ...guess?.values }, { say, now: Date.now(), random: (count) => (pool.length >= count ? pool.splice(0, count) : Array.from({ length: count }, () => { throw new Wrong(say('Ask for fewer at once.', '请减少数量。')) })) })
        blocks = sections.flatMap((section) => drawn(section))
      } catch (error) {
        blocks = [{ type: 'notice', tone: 'warning', text: clip(error instanceof Wrong ? error.message : String(error), 900) }]
      }
    }
    return {
      blocks: [
        // At most twelve buttons stand in one row.
        ...[shown.slice(0, 7), shown.slice(7)].map((some, n) => /** @type {PageBlock} */ ({ type: 'buttons', id: `tools${n}`, actions: some.map(({ id: one, title }) => ({ id: `tool-${one}`, label: name(title), ...(one === id ? { icon: /** @type {const} */ ('check'), primary: true } : {}) })) })),
        { type: 'form', id: `form-${id}`, ...(guess && tool ? { title: `${name(AUTO)}: ${name(tool.title)}` } : {}), fields, submit: { id: 'run', label: say('Show', '显示结果'), primary: true } },
        ...blocks,
      ],
    }
  })
  kettu.on('view.action', async ({ action, values }) => {
    const { tool } = await state()
    if (action.startsWith('tool-')) await keep({ tool: action.slice('tool-'.length), values: {} })
    if (action === 'run') await keep({ tool, values: { [tool]: Object.fromEntries(Object.entries(values ?? {}).map(([key, value]) => [key, value === true ? '1' : value === false || value === null || value === 'none' ? '' : String(value)])) } })
    return {}
  })
}
const AUTO = { en: 'Anything', zh: '自动识别' }
const PASTE = { en: 'Paste anything', zh: '粘贴任何内容' }
/** What else a tool is looked for by. @type {Record<string, string[]>} */
const KEYWORDS = { json: ['yaml', 'csv', 'typescript', 'format json', '格式化'], encode: ['base64', 'decode', 'html entities', 'unescape', '解码'], jwt: ['token', '令牌'], time: ['timestamp', 'unix', '时间戳'], cron: ['schedule', '计划'], regex: ['regexp', '正则'], diff: ['diff', '差异'], text: ['camelcase', 'snake_case', 'word count', 'sort lines', '字数'], hash: ['md5', 'sha', 'hmac'], id: ['uuid', 'ulid', 'nanoid', 'password', '密码', '随机'], number: ['hexadecimal', 'binary', '进制', '十六进制'], color: ['colour', 'contrast', 'oklch', 'hsl', 'rgb'], url: ['url', 'query string'] }
/** @param {Section} section @returns {PageBlock[]} */
function drawn(section) {
  if (section.kind === 'note') return [{ type: 'notice', tone: section.tone, text: clip(section.text, 900) }]
  if (section.kind === 'text') return [{ type: 'code', title: section.label, code: clip(section.value, 45_000) }]
  if (section.kind === 'marks') return [{ type: 'code', title: section.label, language: 'diff', code: clip(section.parts.map(({ text }) => text).join(''), 45_000) }]
  if (section.kind === 'color') return []
  return [{ type: 'fields', ...(section.label ? { title: section.label } : {}), items: section.rows.slice(0, 100).map(({ label, value, note }) => ({ label: clip(label, 60) || '–', value: clip(note ? `${value}  (${note})` : value, 900) || '–', mono: true })) }]
}

// The page has a `kettu` too, without the script's calls.
if (typeof kettu !== 'undefined' && typeof kettu.on === 'function') start()
