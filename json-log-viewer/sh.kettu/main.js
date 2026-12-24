// @ts-check
// Shows JSON and logs in the Files panel. The page reads and draws them; the script only hands it
// the file, which it never writes to, and remembers for a while what the user was looking at.

/** @typedef {NonNullable<import('../../types/index.d.ts').ViewSubject['file']>} File */
/** @typedef {import('../../types/index.d.ts').PluginFilePart} Part */
/** @typedef {import('../../types/index.d.ts').PageBlock} Block */
/** @typedef {{ type: string, [field: string]: unknown }} Message */
/** @typedef {{ text: string } | { base64: string }} Piece */

const TEXT = {
  en: {
    large: 'A file over 1 MB can be opened from Kettu 0.1.103 on, in a folder that is one of your projects.',
    tooLarge: 'The file is larger than {size} MB. JSON has to be read as a whole, so it cannot be shown.',
    moving: 'The file is being written. Open it again in a moment.',
    notText: 'This file is not text.',
    empty: 'This file is empty',
    broken: 'This is not complete JSON, so it is shown as it is written.',
    start: 'The first {count} of {all} characters',
    end: 'The last {count} of {all} lines',
    problems: 'Lines with errors',
  },
  'zh-CN': {
    large: '超过 1 MB 的文件需要 Kettu 0.1.103 或更新的版本，而且要放在你的某个项目里才能打开。',
    tooLarge: '这个文件超过了 {size} MB。JSON 需要整个读取，所以无法显示。',
    moving: '这个文件正在写入，请稍后重新打开。',
    notText: '这个文件不是文本。',
    empty: '这个文件是空的',
    broken: '这不是完整的 JSON，下面按原文显示。',
    start: '共 {all} 个字符，显示前 {count} 个',
    end: '共 {all} 行，显示最后 {count} 行',
    problems: '有错误的行',
  },
}
/** @typedef {keyof typeof TEXT.en} Word */
const words =
  (/** @type {string} */ locale) =>
  (/** @type {Word} */ key, /** @type {Record<string, string | number>} */ values = {}) =>
    (locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))

class Problem extends Error {
  /** @param {Word} key @param {Record<string, string | number>} [values] */
  constructor(key, values = {}) {
    super(key)
    this.key = key
    this.values = values
  }
}
/** @param {unknown} error @param {string} locale */
const reason = (error, locale) => (error instanceof Problem ? words(locale)(error.key, error.values) : error instanceof Error ? error.message : String(error))

const MB = 1024 * 1024
/** JSON is read as a whole. */
const MOST = 64 * MB
/** Of what has a line for each entry the end is read first, and more of it when the user asks. */
const WINDOW = 8 * MB
const MORE = 16 * MB
const MOST_LINES = 64 * MB
/** Where an app draws no page of ours, the script has to take the file in itself. */
const MOST_HERE = 2 * MB
/** Written as JSON inside JSON, a part may take twice the room, and a message holds 1 MB. */
const PART = 384 * 1024

const wait = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(() => resolve(null), ms))

/** @param {string} name @returns {'json' | 'lines' | 'log'} */
const kindOf = (name) => (/\.(?:jsonl|ndjson)$/i.test(name) ? 'lines' : /\.(?:log(?:\.\d+)?|out|err)$/i.test(name) ? 'log' : 'json')

/**
 * The part of a file from `start` up to `end`, piece by piece. A file that is not UTF-8 comes as bytes.
 * @param {NonNullable<File['at']>} at @param {number} start @param {number} end
 * @param {(piece: Piece, first: boolean, last: boolean) => Promise<boolean>} each answers whether to go on
 * @param {'text' | 'base64'} [as]
 */
async function readFrom(at, start, end, each, as = 'text') {
  let tries = 0
  /** @type {string | null} */
  let version = null
  for (let offset = start; ; ) {
    /** @type {Part} */
    let part
    try {
      part = await kettu.call('files.read', { ...at, as, offset, length: Math.min(PART, end - offset) })
    } catch (error) {
      if (as === 'base64') throw error
      as = 'base64'
      offset = start
      version = null
      continue
    }
    // A log only grows, so the part that was asked for stays what it is. Other files are saved anew.
    if (version !== null && part.version !== version && end === Infinity) {
      if ((tries += 1) > 5) throw new Problem('moving')
      version = null
      offset = start
      continue
    }
    version = part.version
    const last = part.nextOffset === null || part.nextOffset >= end
    if (!(await each(part.base64 === undefined ? { text: part.text ?? '' } : { base64: part.base64 }, offset === start, last)) || last) return
    offset = /** @type {number} */ (part.nextOffset)
  }
}

/** Kettu takes 8 MB at once from a plugin and then 4 MB a second. What is left of it, and since when. */
const ROOM = 7 * MB
const EACH_SECOND = 3.8 * MB
let room = ROOM
let since = Date.now()
/** @param {number} length */
async function takeRoom(length) {
  for (;;) {
    const now = Date.now()
    room = Math.min(ROOM, room + ((now - since) / 1000) * EACH_SECOND)
    since = now
    if (room >= length) break
    await wait(Math.ceil(((length - room) / EACH_SECOND) * 1000))
  }
  room -= length
}

/** Says something to one page, no faster than Kettu takes it. Whether it is still open. @param {string} frame @param {Message} message */
async function say(frame, message) {
  await takeRoom(JSON.stringify(message).length)
  for (let tries = 0; ; tries += 1) {
    try {
      return (await kettu.call('ui.postMessage', /** @type {any} */ (message), { frame })) > 0
    } catch (error) {
      if (tries === 40) throw error
      await wait(250)
    }
  }
}

/** Hands the page a piece of the file, in two when its signs take too much room in a message. @param {string} frame @param {Piece} piece @param {boolean} first @param {boolean} last @param {object} more @returns {Promise<boolean>} */
async function hand(frame, piece, first, last, more) {
  if ('text' in piece && piece.text.length > 1000 && JSON.stringify(piece.text).length > 900_000) {
    let middle = piece.text.length >> 1
    if (/[\uDC00-\uDFFF]/.test(piece.text[middle])) middle += 1
    return (await hand(frame, { text: piece.text.slice(0, middle) }, first, false, more)) && hand(frame, { text: piece.text.slice(middle) }, false, last, {})
  }
  return say(frame, { type: 'part', ...piece, first, last, ...(first ? more : {}) })
}

/** What the user was looking at in the last files: a page starts over whenever its file is saved. @type {Map<string, object>} */
const places = new Map()
/** @param {File} file */
const keyOf = (file) => JSON.stringify([file.at ?? null, file.path])

/** @param {string} frame @param {File} file @param {number} [before] Where what the page has already begins. */
async function open(frame, file, before) {
  const kind = kindOf(file.name)
  const about = { kind, name: file.name, size: file.size, place: places.get(keyOf(file)) ?? null }
  // Kettu reads every text as UTF-8. One that is not has lost its letters, so the page gets its bytes.
  if (file.at && file.text?.includes('\uFFFD')) return readFrom(file.at, 0, Infinity, (piece, first, last) => hand(frame, piece, first, last, { ...about, start: 0 }), 'base64')
  if (file.text !== undefined && !file.cut) {
    for (let from = 0; from === 0 || from < file.text.length; from += PART) {
      if (!(await hand(frame, { text: file.text.slice(from, from + PART) }, from === 0, from + PART >= file.text.length, { ...about, start: 0 }))) return
    }
    return
  }
  if (file.base64 !== undefined) return void (await hand(frame, { base64: file.base64 }, true, true, { ...about, start: 0 }))
  if (!file.at) throw new Problem('large')
  if (kind === 'json') {
    if (file.size > MOST) throw new Problem('tooLarge', { size: MOST / MB })
    return readFrom(file.at, 0, Infinity, (piece, first, last) => hand(frame, piece, first, last, { ...about, start: 0 }))
  }
  // It may have grown since the panel opened it.
  const size = before ?? (await kettu.call('files.stat', file.at))?.size ?? file.size
  const start = Math.max(0, size - (before === undefined ? WINDOW : MORE))
  await readFrom(file.at, start, size, (piece, first, last) => hand(frame, piece, first, last, { ...about, size: before === undefined ? size : undefined, start, earlier: before !== undefined, more: start > 0 && file.size - start < MOST_LINES }))
}

kettu.on('ui.message', async ({ view, frame, message, locale, subject }) => {
  const file = subject?.file
  if (view !== 'file' || !file || typeof message !== 'object' || message === null) return
  const asked = /** @type {Message} */ (message)
  if (asked.type === 'place') {
    if (typeof asked.place !== 'object' || asked.place === null || JSON.stringify(asked.place).length > 100_000) return
    places.delete(keyOf(file))
    places.set(keyOf(file), asked.place)
    if (places.size > 50) places.delete(/** @type {string} */ (places.keys().next().value))
  } else if (asked.type === 'open' || asked.type === 'earlier') {
    try {
      const before = asked.type === 'earlier' && Number.isSafeInteger(asked.start) && Number(asked.start) > 0 ? Number(asked.start) : undefined
      if (asked.type === 'earlier' && before === undefined) return
      await open(frame, file, before)
    } catch (error) {
      await say(frame, { type: 'error', text: reason(error, locale) })
    }
  }
})

// ---- The same in blocks, where an app draws no pages of a plugin's own

const ESCAPES = /\x1b(?:\[[\d;:]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\^_])/g
const FAILED = /(?:^|[^\w-])(?:ERROR|SEVERE|FATAL|CRITICAL|PANIC)(?![\w-])|\[error\]|level["']?\s*[=:]\s*["']?(?:error|fatal|50|60)\b|^(?:error|\w+(?:Error|Exception))\b.*:/

/** @param {string} text @param {ReturnType<typeof words>} say_ @returns {Block[]} */
function logBlocks(text, say_) {
  const lines = text.replace(ESCAPES, '').replace(/\r+\n/g, '\n').trimEnd().split('\n')
  const failed = lines.filter((line) => FAILED.test(line.slice(0, 300))).slice(-20)
  let shown = lines.slice(-400).map((line) => line.slice(0, 2000))
  while (shown.join('\n').length > 45_000) shown = shown.slice(Math.ceil(shown.length / 4))
  return [
    ...(failed.length ? [/** @type {Block} */ ({ type: 'code', language: 'text', title: say_('problems'), code: failed.map((line) => line.slice(0, 1000)).join('\n') })] : []),
    { type: 'code', language: 'text', code: shown.join('\n'), ...(shown.length < lines.length ? { title: say_('end', { count: shown.length, all: lines.length }) } : {}) },
  ]
}
/** @param {string} text @param {ReturnType<typeof words>} say_ @returns {Block[]} */
function jsonBlocks(text, say_) {
  /** @type {Block[]} */
  const blocks = []
  let written = text
  try {
    // Writing it anew would change a number that is too long for JavaScript.
    if (!/\d{16}/.test(text)) written = JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    blocks.push({ type: 'text', muted: true, text: say_('broken') })
  }
  const code = written.slice(0, 45_000)
  blocks.push({ type: 'code', language: 'json', code, ...(code.length < written.length ? { title: say_('start', { count: code.length, all: written.length }) } : {}) })
  return blocks
}

kettu.on('view.data', async ({ view, subject, locale }) => {
  const file = subject?.file
  if (view !== 'text' || !file) return
  const say_ = words(locale)
  const kind = kindOf(file.name)
  try {
    let text = file.cut ? undefined : file.text
    if (text === undefined && file.base64 !== undefined) throw new Problem(file.size ? 'notText' : 'empty')
    if (text === undefined) {
      if (!file.at) throw new Problem('large')
      if (kind === 'json' && file.size > MOST_HERE) throw new Problem('tooLarge', { size: MOST_HERE / MB })
      const size = kind === 'json' ? Infinity : file.size
      let whole = ''
      await readFrom(file.at, kind === 'json' ? 0 : Math.max(0, file.size - PART), size, async (piece, first) => {
        if (!('text' in piece)) throw new Problem('notText')
        whole = first ? piece.text : whole + piece.text
        return true
      })
      text = whole
    }
    if (!text.trim()) throw new Problem('empty')
    return { blocks: kind === 'json' ? jsonBlocks(text.replace(/^\uFEFF/, ''), say_) : logBlocks(text, say_) }
  } catch (error) {
    if (error instanceof Problem && error.key === 'empty') return { blocks: [{ type: 'text', muted: true, text: say_('empty') }] }
    throw new Error(reason(error, locale))
  }
})
