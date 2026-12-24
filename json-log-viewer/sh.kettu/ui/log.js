// Reads a log: which lines belong together, how serious each entry is, and which entries match.

import { plain, settled } from './terminal.js'

export const LEVELS = ['error', 'warn', 'info', 'debug', 'other']

const ESCAPE = /\x1b/
/** The words programs write for how serious a line is. */
const WORDS = {
  error: /^(?:error|err|err!|fatal|critical|crit|severe|panic|emerg|emergency|alert|failure|e|f)$/,
  warn: /^(?:warn|warning|wrn|w)$/,
  info: /^(?:info|information|inf|notice|log|success|i|n)$/,
  debug: /^(?:debug|dbg|debu|trace|trc|verbose|vrb|fine|finer|finest|silly|d|t|v)$/,
}
/** @param {unknown} word */
export function levelOf(word) {
  if (typeof word === 'number') return word >= 50 ? 'error' : word >= 40 ? 'warn' : word >= 30 ? 'info' : word > 0 ? 'debug' : 'other'
  const small = String(word ?? '').trim().toLowerCase()
  if (/^\d+$/.test(small)) return levelOf(Number(small))
  return ['error', 'warn', 'info', 'debug'].find((level) => WORDS[level].test(small)) ?? 'other'
}

const DATE = String.raw`\d{4}[-/.]\d{2}[-/.]\d{2}`
const CLOCK = String.raw`\d{1,2}:\d{2}:\d{2}(?:[.,:]\d+)?`
const ZONE = String.raw`(?:\s?(?:Z|UTC|GMT|[+-]\d{2}:?\d{2})\b)?`
/** A time at the start of a line, as nearly every logger writes one. */
const TIME = new RegExp(
  String.raw`^[\s[(<]*(?:${DATE}(?:[T_, ]\s?${CLOCK}${ZONE})?|${CLOCK}(?:\s?[AP]M)?|\d{1,2}[-/]\d{1,2}(?:[-/]\d{2,4})?[ T]${CLOCK}|(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+)?(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}|\d{1,2}[-/ ](?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[-/ ]\d{2,4})[ :]${CLOCK}(?:\s\d{4})?${ZONE}|1\d{9}(?:\.\d+|\d{3})?(?=[\s\]:|]))[\])>]?`,
)
/** glog and klog: the level, the day and the time in one. */
const GLOG = /^([IWEF])(\d{4} \d{2}:\d{2}:\d{2}\.\d+)/
/** logcat, after its time: `1234 5678 E Tag:` or `E/Tag(123):`. */
const LOGCAT = /^\s*(?:\d+\s+\d+\s+([VDIWEF])\s|([VDIWEF])\/[^\s:]+)/
/** What a web server says of a request: its answer tells how it went. */
const REQUEST = /"[A-Z]{3,10} [^"]{1,4000}" (\d{3})(?:\s|$)/
const LOUD = /(?:^|[^\w-])(TRACE|VERBOSE|DEBUG|DBG|INFO|INF|NOTICE|WARN|WARNING|WRN|ERROR|ERR|SEVERE|FATAL|CRITICAL|CRIT|PANIC|EMERG|ALERT|ERR!)(?![\w-])/
const NAMED = /\b(?:level|lvl|severity|loglevel)["']?\s*[=:]\s*["']?([A-Za-z]+|\d{2})\b/
const BRACED = /[[(<|]\s*(trace|debug|info|notice|warn|warning|error|err|fatal|critical|Trace|Debug|Info|Notice|Warn|Warning|Error|Fatal|Critical)\s*[\])>|]/
const LEADING = /^\s*(?:[\w.$/-]+(?:\(\d+,\d+\))?:\s*)?(trace|debug|info|notice|warn|warning|error|err|fatal|critical|Debug|Info|Warning|Error|Fatal)(?:\[\w+\]|\s+[A-Z]+\d+)?\s*[:!]/
/** npm writes its level after its own name. */
const NPM = /^\s*(?:npm|yarn|pnpm) (error|warn|notice|info|verbose)\b/i
const THROWN = /^(?:Traceback \(most recent call last\)|Exception in thread |Unhandled |Uncaught |panic: |(?:[\w$]+\.)*[A-Z]\w*(?:Error|Exception)(?::|$))/

/** @param {string} line without colours @returns {{ time: number, level: string, json: boolean } | null} how long the time at its start is, or null for a line that starts nothing */
export function headOf(line) {
  if (line.charCodeAt(0) === 123) {
    const fields = fieldsOf(line)
    if (fields) return { time: 0, level: fields.level, json: true }
  }
  const glog = GLOG.exec(line)
  if (glog) return { time: glog[0].length, level: levelOf(glog[1]), json: false }
  const time = TIME.exec(line)?.[0].length ?? 0
  // Only the start of a line says how serious it is: further on the words are what it is about.
  const start = line.slice(time, time + 160)
  if (time) {
    const cat = LOGCAT.exec(start)
    if (cat) return { time, level: levelOf(cat[1] ?? cat[2]), json: false }
  } else {
    const cat = /^([VDIWEF])\/[^\s:]+(?:\(\s*\d+\))?:/.exec(line)
    if (cat) return { time, level: levelOf(cat[1]), json: false }
  }
  const request = REQUEST.exec(line.length > 5000 ? line.slice(0, 5000) : line)
  if (request) return { time, level: request[1] >= '500' ? 'error' : request[1] >= '400' ? 'warn' : 'info', json: false }
  const word = LOUD.exec(start)?.[1] ?? NAMED.exec(start)?.[1] ?? BRACED.exec(start)?.[1] ?? LEADING.exec(start)?.[1] ?? NPM.exec(start)?.[1]
  if (word) return { time, level: levelOf(word), json: false }
  if (THROWN.test(line.slice(time).trimStart())) return { time, level: 'error', json: false }
  return time ? { time, level: 'other', json: false } : null
}

const pick = (value, names) => {
  for (const name of names) {
    let found = value[name]
    if (found === undefined && name.includes('.')) found = name.split('.').reduce((held, part) => held?.[part], value)
    if (found !== undefined && found !== null && found !== '') return [name, found]
  }
  return [null, undefined]
}
const TIMES = ['time', 'timestamp', '@timestamp', 'ts', 'datetime', 'date', 't', '@t']
const SAYS = ['msg', 'message', '@message', '@m', '@mt', 'event', 'text', 'body']
const HOW = ['level', 'severity', 'lvl', 'levelname', 'log.level', 'loglevel', '@l', 'status']

/** A time a program wrote as a number or a text, for people. @param {unknown} value */
export function timeOf(value) {
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^\d{10}(?:\d{3}|\d{6}|\d{9})?(?:\.\d+)?$/.test(value) ? Number(value) : NaN
  // From 2001 to 2065, in seconds, milliseconds, microseconds or nanoseconds.
  const scale = [1, 1e3, 1e6, 1e9].find((times) => number / times >= 1e9 && number / times < 3e9)
  const date = scale ? new Date((number / scale) * 1000) : typeof value === 'string' && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value) ? new Date(value.replace(' ', 'T')) : null
  return date && !Number.isNaN(date.getTime()) ? date : null
}
const two = (number, length = 2) => String(number).padStart(length, '0')
/** @param {Date} date */
export const clock = (date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${two(date.getMilliseconds(), 3)}`

/** A line that is an object, as many services write them: its time, level and message, and the rest of it. @param {string} line */
export function fieldsOf(line) {
  let value
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const [timeName, time] = pick(value, TIMES)
  const [levelName, level] = pick(value, HOW)
  const [saysName, says] = pick(value, SAYS)
  const known = levelOf(level)
  const used = new Set([timeName, saysName, known === 'other' ? null : levelName])
  const date = timeOf(time)
  const rest = Object.entries(value).filter(([name]) => !used.has(name))
  const written = (/** @type {unknown} */ held) => (typeof held === 'string' ? held : JSON.stringify(held))
  return {
    time: date ? clock(date) : time === undefined ? '' : written(time),
    level: known !== 'other' ? known : value.err || value.error || value.exception ? 'error' : 'other',
    says: says === undefined ? '' : written(says),
    rest: rest.map(([name, held]) => [name, written(held)]),
  }
}

/** Whether a line goes on with the one before it, where most lines tell nothing of themselves. */
const goesOn = (line) => /^(?:\s+\S|Caused by: |\.\.\. \d+ (?:more|common)|[}\])]+[;,]?\s*$)/.test(line)

export class Log {
  /** @param {string} text */
  constructor(text) {
    this.text = text
    /** Where each line starts. */
    this.lines = new Uint32Array(1024)
    this.size = 0
    /** The first line of each entry, and the entry of each line. */
    this.firsts = new Uint32Array(1024)
    this.entries = 0
    this.levels = new Uint8Array(1024)
    this.times = new Uint8Array(1024)
    this.of = new Uint32Array(0)
    this.counts = LEVELS.map(() => 0)
    this.longest = 0
    /** Whether the lines say themselves when an entry starts. */
    this.headed = false
  }
  /** A line as it was written, without the end of it. @param {number} line */
  raw(line) {
    const end = line + 1 < this.size ? this.lines[line + 1] - 1 : this.text.endsWith('\n') ? this.text.length - 1 : this.text.length
    const written = this.text.slice(this.lines[line], end)
    return written.includes('\r') ? settled(written) : written
  }
  /** Without its colours. @param {number} line */
  line(line) {
    const raw = this.raw(line)
    return ESCAPE.test(raw) ? plain(raw) : raw
  }
  /** @param {number} entry */
  last(entry) {
    return (entry + 1 < this.entries ? this.firsts[entry + 1] : this.size) - 1
  }
  /** @param {number} entry @param {number} [most] */
  whole(entry, most = 1_000_000) {
    const all = []
    let length = 0
    for (let line = this.firsts[entry]; line <= this.last(entry) && length < most; line += 1) {
      all.push(this.line(line))
      length += all[all.length - 1].length + 1
    }
    return all.join('\n')
  }
}
const grown = (/** @type {any} */ array) => {
  const larger = new array.constructor(array.length * 2)
  larger.set(array)
  return larger
}

/** Reads the log and stops now and then, for the page to stay alive. @param {string} text @returns {Generator<number, Log>} */
export function* reading(text) {
  const log = new Log(text)
  for (let at = 0; at < text.length; ) {
    if (log.size === log.lines.length) log.lines = grown(log.lines)
    log.lines[log.size] = at
    log.size += 1
    const end = text.indexOf('\n', at)
    at = end < 0 ? text.length : end + 1
  }
  // From the start of the log: whether its lines tell their time or level, so that others belong to one that does.
  let told = 0
  let seen = 0
  for (let line = 0; line < log.size && seen < 400; line += 1) {
    const written = log.line(line)
    if (!written.trim()) continue
    seen += 1
    const head = headOf(written)
    if (head && (head.time || head.json)) told += 1
  }
  log.headed = told >= 2 && told * 5 >= seen

  log.of = new Uint32Array(log.size)
  let thrown = false
  for (let line = 0; line < log.size; line += 1) {
    if (line % 4096 === 4095) yield line / log.size
    const written = log.line(line)
    if (written.length > log.longest) log.longest = written.length
    const head = headOf(written)
    let goes = log.entries > 0 && (log.headed ? !(head && (head.time || head.json)) : !written.trim() || goesOn(written))
    // The last line of a Python traceback says what went wrong and stands at the very start.
    if (!goes && !log.headed && thrown && !head?.time) {
      goes = true
      thrown = false
    } else if (!goes) thrown = false
    if (goes && /^Traceback \(most recent call last\)/.test(written)) thrown = true
    if (!goes) {
      if (log.entries === log.firsts.length) {
        log.firsts = grown(log.firsts)
        log.levels = grown(log.levels)
        log.times = grown(log.times)
      }
      const level = LEVELS.indexOf(head?.level ?? 'other')
      log.firsts[log.entries] = line
      log.levels[log.entries] = level
      log.times[log.entries] = Math.min(255, head?.time ?? 0)
      log.counts[level] += 1
      log.entries += 1
      if (/^Traceback \(most recent call last\)/.test(written)) thrown = true
    }
    log.of[line] = log.entries - 1
  }
  return log
}
/** @param {string} text */
export function readLog(text) {
  const steps = reading(text)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/** The lines of the entries that match, and how many entries those are. No level chosen is all of them. @param {Log} log @param {boolean[]} levels @param {import('./search.js').Search} search @param {boolean} any no words asked for */
export function matching(log, levels, search, any) {
  const every = !levels.some(Boolean)
  if (any && every) return { lines: null, size: log.size, entries: log.entries }
  let lines = new Uint32Array(1024)
  let size = 0
  let entries = 0
  for (let entry = 0; entry < log.entries; entry += 1) {
    if ((!every && !levels[log.levels[entry]]) || (!any && !search.test(log.whole(entry)))) continue
    entries += 1
    for (let line = log.firsts[entry]; line <= log.last(entry); line += 1) {
      if (size === lines.length) lines = grown(lines)
      lines[size] = line
      size += 1
    }
  }
  return { lines, size, entries }
}
