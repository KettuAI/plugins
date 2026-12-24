// Reads JSON without making values of it: it notes where each one stands in the text. Numbers stay
// as they are written, whatever their length, a key that is there twice shows twice, and what comes
// before a mistake can still be shown. Comments, trailing commas and the rest of JSON5 are taken too.

export const OBJECT = 1
export const ARRAY = 2
export const STRING = 3
export const NUMBER = 4
export const WORD = 5
/** A line that is no JSON, in a file with one value on each line. */
export const BROKEN = 6

export class Mistake extends Error {
  /** @param {'end' | 'comma' | 'colon' | 'key' | 'value' | 'string'} what @param {number} at */
  constructor(what, at) {
    super(what)
    this.what = what
    this.at = at
  }
}

const FIELDS = ['from', 'to', 'keyFrom', 'keyTo', 'parent', 'next', 'count']

/** The values in the order they stand in the text: the first thing in a list or an object is the one after it, and `next` is the one after all of it. */
export class Tree {
  constructor(text) {
    this.text = text
    this.size = 0
    this.room = 1024
    this.kind = new Uint8Array(this.room)
    for (const field of FIELDS) this[field] = new Int32Array(this.room)
    /** @type {Mistake | null} Where the text stops being JSON. */
    this.mistake = null
    /** Several values one after another, held together by a list that is not in the text. */
    this.several = false
    this.broken = 0
  }
  add(kind, parent, from, to, keyFrom, keyTo) {
    if (this.size === this.room) {
      this.room *= 2
      for (const field of ['kind', ...FIELDS]) {
        const old = this[field]
        this[field] = new old.constructor(this.room)
        this[field].set(old)
      }
    }
    const node = this.size
    this.size += 1
    this.kind[node] = kind
    this.from[node] = from
    this.to[node] = to
    this.keyFrom[node] = keyFrom
    this.keyTo[node] = keyTo
    this.parent[node] = parent
    this.next[node] = node + 1
    this.count[node] = 0
    if (parent >= 0) this.count[parent] += 1
    return node
  }
  holds(node) {
    return this.kind[node] === OBJECT || this.kind[node] === ARRAY
  }
  raw(node) {
    return this.text.slice(this.from[node], this.to[node])
  }
  /** What a string says, or any other value as it is written. */
  value(node) {
    return this.kind[node] === STRING ? unquoted(this.raw(node)) : this.raw(node)
  }
  /** Null for what is in a list. */
  key(node) {
    return this.keyFrom[node] < 0 ? null : unquoted(this.text.slice(this.keyFrom[node], this.keyTo[node]))
  }
  child(node, key) {
    let found = -1
    for (let at = node + 1; at < this.next[node]; at = this.next[at]) if (this.key(at) === key) found = at
    return found
  }
  /** Its place in the list it is in. */
  place(node) {
    let place = 0
    for (let at = this.parent[node] + 1; at < node; at = this.next[at]) place += 1
    return place
  }
  /** The keys and places that lead to it. */
  steps(node) {
    const steps = []
    for (let at = node; this.parent[at] >= 0; at = this.parent[at]) steps.unshift(this.key(at) ?? this.place(at))
    return steps
  }
  /** What the steps lead to, or -1. */
  find(steps) {
    let node = 0
    for (const step of steps) {
      if (node >= this.size || !this.holds(node)) return -1
      let at = node + 1
      if (typeof step === 'string') at = this.child(node, step)
      else for (let left = step; left > 0 && at < this.next[node]; left -= 1) at = this.next[at]
      if (at < 0 || at >= this.next[node]) return -1
      node = at
    }
    return node < this.size ? node : -1
  }
}

const ESCAPES = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', 0: '\0' }
export function unquoted(raw) {
  const quote = raw[0]
  const inside = quote === '"' || quote === "'" ? raw.slice(1, -1) : raw
  if (!inside.includes('\\')) return inside
  return inside.replace(/\\(?:u([\da-fA-F]{4})|x([\da-fA-F]{2})|\r\n|([\s\S]))/g, (_all, four, two, one) =>
    four || two ? String.fromCharCode(parseInt(four ?? two, 16)) : one === undefined || one === '\n' || one === '\u2028' || one === '\u2029' ? '' : (ESCAPES[one] ?? one),
  )
}

/** What a path is written like in most languages and tools: `$.users[3]["full name"]`. */
export const pathOf = (steps) => `$${steps.map((step) => (typeof step === 'number' ? `[${step}]` : /^[A-Za-z_$][\w$]*$/.test(step) ? `.${step}` : `[${JSON.stringify(step)}]`)).join('')}`

/** Where a sign comes next, for a reader that only goes forward: each part of the text is searched once. */
class Ahead {
  constructor(text) {
    this.text = text
    this.known = new Map()
  }
  next(sign, at) {
    let place = this.known.get(sign) ?? -1
    if (place < at) {
      const found = this.text.indexOf(sign, at)
      place = found < 0 ? Infinity : found
      this.known.set(sign, place)
    }
    return place
  }
}

/** The place after white space and comments. */
function skip(text, at, end, ahead) {
  while (at < end) {
    const code = text.charCodeAt(at)
    if (code === 32 || code === 10 || code === 13 || code === 9 || code === 0xfeff || code === 0xa0 || code === 0x0b || code === 0x0c) at += 1
    else if (code === 47 && text.charCodeAt(at + 1) === 47) {
      at = Math.min(end, ahead.next('\n', at))
    } else if (code === 47 && text.charCodeAt(at + 1) === 42) {
      at = Math.min(end, ahead.next('*/', at + 2) + 2)
    } else break
  }
  return Math.min(at, end)
}

/** Reads one value from `at` and what is in it. The place after it. */
function read(tree, at, end, parent, ahead) {
  const { text } = tree
  const quoted = (from) => {
    const quote = text[from]
    let to = from
    for (;;) {
      to = ahead.next(quote, to + 1)
      if (to >= end) throw new Mistake('string', from)
      let slashes = 0
      while (text.charCodeAt(to - 1 - slashes) === 92) slashes += 1
      if (slashes % 2 === 0) break
    }
    // A string ends on its own line, so the mistake is where it began and not where the next one does.
    const line = ahead.next('\n', from)
    if (line < to && !/\\\r?$/.test(text.slice(Math.max(from, line - 2), line))) throw new Mistake('string', from)
    return to + 1
  }
  const bare = (from) => {
    let to = from
    for (; to < end; to += 1) {
      const code = text.charCodeAt(to)
      if (!((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36 || code === 46 || code === 43 || code === 45 || code > 160)) break
    }
    return to
  }
  let holder = parent
  at = skip(text, at, end, ahead)
  let keyFrom = -1
  let keyTo = -1
  for (;;) {
    if (at >= end) throw new Mistake('end', at)
    const first = text.charCodeAt(at)
    let fresh = false
    if (first === 123 || first === 91) {
      holder = tree.add(first === 123 ? OBJECT : ARRAY, holder, at, at + 1, keyFrom, keyTo)
      at += 1
      fresh = true
    } else if (first === 34 || first === 39) {
      const to = quoted(at)
      tree.add(STRING, holder, at, to, keyFrom, keyTo)
      at = to
    } else {
      const to = bare(at)
      const word = text.slice(at, to)
      const kind = /^[+-]?(?:\d|\.\d|Infinity$|NaN$)/.test(word) ? NUMBER : /^(?:true|false|null)$/.test(word) ? WORD : 0
      if (!kind) throw new Mistake('value', at)
      tree.add(kind, holder, at, to, keyFrom, keyTo)
      at = to
    }
    for (;;) {
      if (holder === parent) return at
      const object = tree.kind[holder] === OBJECT
      at = skip(text, at, end, ahead)
      if (at >= end) throw new Mistake('end', at)
      const code = text.charCodeAt(at)
      if (code === (object ? 125 : 93)) {
        at += 1
        tree.to[holder] = at
        tree.next[holder] = tree.size
        holder = tree.parent[holder]
        fresh = false
        continue
      }
      if (!fresh) {
        if (code !== 44) throw new Mistake('comma', at)
        at += 1
        fresh = true
        continue
      }
      keyFrom = -1
      if (object) {
        keyFrom = at
        keyTo = code === 34 || code === 39 ? quoted(at) : bare(at)
        if (keyTo === keyFrom) throw new Mistake('key', at)
        at = skip(text, keyTo, end, ahead)
        if (text.charCodeAt(at) !== 58 || at >= end) throw new Mistake('colon', at)
        at = skip(text, at + 1, end, ahead)
      }
      break
    }
  }
}

/** Ends what a mistake left open, so that what was read can be shown. */
function close(tree, at, from) {
  for (let node = tree.size - 1; node >= from; node = tree.parent[node]) {
    if (tree.holds(node) && tree.to[node] === tree.from[node] + 1) {
      tree.to[node] = at
      tree.next[node] = tree.size
    }
  }
}

/** Takes the values from `size` on out again. */
function drop(tree, size, parent, count) {
  tree.size = size
  tree.count[parent] = count
}

/** @param {string} text @param {boolean} [lines] One value on each line, as in JSON Lines. */
export function parse(text, lines = false) {
  const tree = new Tree(text)
  if (lines) {
    tree.several = true
    tree.add(ARRAY, -1, 0, text.length, -1, -1)
    const ahead = new Ahead(text)
    for (let at = 0; at < text.length; ) {
      const line = text.indexOf('\n', at)
      const end = line < 0 ? text.length : line
      const from = skip(text, at, end, ahead)
      if (from < end) {
        const size = tree.size
        const count = tree.count[0]
        try {
          const to = read(tree, from, end, 0, ahead)
          if (skip(text, to, end, ahead) < end) throw new Mistake('comma', to)
        } catch {
          drop(tree, size, 0, count)
          tree.add(BROKEN, 0, from, from + text.slice(from, end).trimEnd().length, -1, -1)
          tree.broken += 1
        }
      }
      at = end + 1
    }
    tree.next[0] = tree.size
    return tree
  }

  const { length } = text
  const first = new Ahead(text)
  let at = skip(text, 0, length, first)
  if (at >= length) return tree
  try {
    at = skip(text, read(tree, at, length, -1, first), length, first)
  } catch (error) {
    if (!(error instanceof Mistake)) throw error
    tree.mistake = error
    close(tree, error.at, 0)
    return tree
  }
  if (at >= length) return tree

  // More after the first value: a stream of them, unless the very next thing is none.
  const stream = new Tree(text)
  stream.several = true
  stream.add(ARRAY, -1, 0, length, -1, -1)
  const ahead = new Ahead(text)
  for (at = skip(text, 0, length, ahead); at < length; at = skip(text, at, length, ahead)) {
    const size = stream.size
    try {
      at = read(stream, at, length, 0, ahead)
    } catch (error) {
      if (!(error instanceof Mistake)) throw error
      if (stream.count[0] <= 1 && stream.size === size) {
        tree.mistake = new Mistake('end', at)
        tree.mistake.what = 'after'
        return tree
      }
      stream.mistake = error
      close(stream, error.at, size)
      break
    }
  }
  stream.next[0] = stream.size
  return stream
}

/** Line and column, from 1, as an editor counts them. */
export function position(text, at) {
  let line = 1
  let from = 0
  for (let next = text.indexOf('\n'); next >= 0 && next < at; next = text.indexOf('\n', next + 1)) {
    line += 1
    from = next + 1
  }
  return { line, column: at - from + 1 }
}

// ---- What of it is on screen

class Numbers {
  constructor() {
    this.size = 0
    this.all = new Int32Array(1024)
  }
  push(value) {
    if (this.size === this.all.length) {
      const all = new Int32Array(this.size * 2)
      all.set(this.all)
      this.all = all
    }
    this.all[this.size] = value
    this.size += 1
  }
}

/**
 * The rows of what is open. `marks` leaves only what matches (2) and what leads there (1), which is
 * open unless it was `closed`; what is in a match shows as usual.
 * @param {Tree} tree @param {Uint8Array} open 1 for what is open @param {Uint8Array | null} [marks] @param {Uint8Array | null} [closed]
 */
export function rows(tree, open, marks = null, closed = null) {
  const nodes = new Numbers()
  const places = new Numbers()
  const depths = new Numbers()
  const levels = [{ end: tree.size, place: 0, all: marks === null }]
  let node = tree.size > 0 && tree.holds(0) ? 1 : 0
  while (node < tree.size) {
    while (node >= levels[levels.length - 1].end) levels.pop()
    const level = levels[levels.length - 1]
    const { place } = level
    level.place += 1
    const mark = level.all || marks === null ? 2 : marks[node]
    if (!mark) {
      node = tree.next[node]
      continue
    }
    nodes.push(node)
    places.push(place)
    depths.push(levels.length - 1)
    if (tree.holds(node) && tree.count[node] > 0 && (mark & 1 ? !closed?.[node] : open[node])) {
      levels.push({ end: tree.next[node], place: 0, all: !(mark & 1) })
      node += 1
    } else node = tree.next[node]
  }
  return { size: nodes.size, nodes: nodes.all, places: places.all, depths: depths.all }
}

/** Whether a value matches, or its key. @param {Tree} tree @param {number} node @param {(text: string) => boolean} test @param {boolean} [keys] */
export function matches(tree, node, test, keys = true) {
  if (keys && tree.keyFrom[node] >= 0 && test(tree.key(node))) return true
  return !tree.holds(node) && test(tree.value(node))
}

/** What is to be open at first: as much as fits on a screen, the outer things before the inner. @param {Tree} tree */
export function opening(tree, room = 40) {
  const open = new Uint8Array(tree.size)
  if (tree.size === 0 || tree.several) return open
  let level = [0]
  let left = room - tree.count[0]
  while (level.length) {
    const below = []
    for (const node of level) {
      let seen = 0
      for (let at = node + 1; at < tree.next[node] && seen < room; at = tree.next[at], seen += 1) {
        if (!tree.holds(at) || tree.count[at] === 0 || tree.count[at] > left) continue
        open[at] = 1
        left -= tree.count[at]
        below.push(at)
      }
    }
    level = below
  }
  return open
}

/** The start of what is in a list or an object, in one line. @param {Tree} tree @param {number} node */
export function preview(tree, node, most = 120) {
  let line = ''
  const first = node + 1
  // A list of objects is known by what its first one has.
  if (tree.kind[node] === ARRAY && tree.count[node] > 0 && tree.holds(first) && tree.count[first] > 0) {
    const [open, close] = tree.kind[first] === OBJECT ? '{}' : '[]'
    return `${open}${preview(tree, first, most - 10)}${close}${tree.count[node] > 1 ? ', …' : ''}`
  }
  for (let at = first; at < tree.next[node]; at = tree.next[at]) {
    const key = tree.keyFrom[at] < 0 ? '' : `${tree.key(at)}: `
    const value = tree.holds(at) ? (tree.kind[at] === OBJECT ? (tree.count[at] ? '{…}' : '{}') : tree.count[at] ? '[…]' : '[]') : tree.text.slice(tree.from[at], Math.min(tree.to[at], tree.from[at] + 60)) + (tree.to[at] - tree.from[at] > 60 ? '…' : '')
    line += `${line ? ', ' : ''}${key}${value}`
    if (line.length > most) return `${line.slice(0, most)}…`
  }
  return line
}

// ---- Lists of objects, which can be read as a table

/** @param {Tree} tree @param {number} node */
export function tabular(tree, node) {
  if (tree.kind[node] !== ARRAY || tree.count[node] === 0) return false
  let seen = 0
  let objects = 0
  for (let at = node + 1; at < tree.next[node] && seen < 50; at = tree.next[at]) {
    seen += 1
    if (tree.kind[at] === OBJECT) objects += 1
  }
  return objects * 2 > seen
}

/** The tables in it, the nearest first. @param {Tree} tree @returns {number[]} */
export function tables(tree) {
  const found = []
  let level = tree.size > 0 ? [0] : []
  for (let depth = 0; depth < 5 && level.length && found.length < 30; depth += 1) {
    const below = []
    for (const node of level) {
      if (tabular(tree, node)) {
        found.push(node)
        continue
      }
      let seen = 0
      for (let at = node + 1; tree.holds(node) && at < tree.next[node] && seen < 200 && below.length < 2000; at = tree.next[at], seen += 1) {
        if (tree.holds(at)) below.push(at)
      }
    }
    level = below
  }
  return found
}

/** The keys of the objects in a list, in the order they first come, of those that stand at its start. @param {Tree} tree @param {number} node */
export function columns(tree, node, most = 80) {
  const names = new Set()
  let seen = 0
  for (let at = node + 1; at < tree.next[node] && seen < 500; at = tree.next[at], seen += 1) {
    if (tree.kind[at] !== OBJECT) continue
    for (let cell = at + 1; cell < tree.next[at] && names.size < most; cell = tree.next[cell]) names.add(tree.key(cell))
  }
  return [...names]
}

/** Values in order: numbers by size, then texts, then what a row does not have. */
export function compare(tree, one, other) {
  const rank = (node) => (node < 0 || tree.raw(node) === 'null' ? 3 : tree.kind[node] === NUMBER ? 0 : tree.holds(node) ? 2 : 1)
  const ranks = rank(one) - rank(other)
  if (ranks !== 0 || rank(one) === 3) return ranks
  if (rank(one) === 0) return Number(tree.raw(one)) - Number(tree.raw(other))
  if (rank(one) === 2) return tree.count[one] - tree.count[other]
  const a = tree.value(one)
  const b = tree.value(other)
  return a < b ? -1 : a > b ? 1 : 0
}

/** Written out again with two spaces, for copying. Everything keeps the way it is written, without comments. @param {Tree} tree @param {number} node */
export function pretty(tree, node, most = 2_000_000) {
  const out = []
  let length = 0
  const ends = []
  const add = (text) => {
    out.push(text)
    length += text.length
  }
  const end = tree.next[node]
  let at = node
  while (at < end && length < most) {
    if (at !== node) {
      add(at === tree.parent[at] + 1 ? '\n' : ',\n')
      add('  '.repeat(ends.length))
      if (tree.keyFrom[at] >= 0) add(`${JSON.stringify(tree.key(at))}: `)
    }
    if (tree.holds(at) && tree.count[at] > 0) {
      add(tree.kind[at] === OBJECT ? '{' : '[')
      ends.push(at)
      at += 1
    } else {
      add(tree.holds(at) ? (tree.kind[at] === OBJECT ? '{}' : '[]') : tree.kind[at] === STRING ? JSON.stringify(tree.value(at)) : tree.raw(at))
      at += 1
    }
    while (ends.length && at >= tree.next[ends[ends.length - 1]]) {
      const done = ends.pop()
      add(`\n${'  '.repeat(ends.length)}${tree.kind[done] === OBJECT ? '}' : ']'}`)
    }
  }
  return { text: out.join(''), whole: at >= end }
}

/** The JSON a text holds, as many programs put an answer into one line of a log or into a text of another JSON. Null when there is none. @param {string} text */
export function within(text) {
  if (text.length > 20_000_000) return null
  const whole = /^\s*"/.test(text) ? '' : text
  let tries = 0
  for (const { index } of whole.matchAll(/[{[]/g)) {
    if ((tries += 1) > 8) return null
    const part = whole.slice(index)
    const tree = parse(part)
    if (tree.mistake && tree.mistake.what !== 'after') continue
    if (tree.several) return part
    if (tree.count[0] > 0 && (tree.kind[0] === OBJECT || tree.holds(1))) return part.slice(0, tree.to[0])
  }
  return null
}
