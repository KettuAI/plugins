// @ts-check
// Shows Jupyter notebooks in the Files panel. The page reads the notebook and draws it; the script
// only hands it the file, which it never writes to, and opens the links the reader clicks.

/** @typedef {NonNullable<import('../../types/index.d.ts').ViewSubject['file']>} File */
/** @typedef {{ type: string, [field: string]: unknown }} Message */

const TEXT = {
  en: {
    large: 'A notebook over 1 MB can be opened from Kettu 0.1.103 on, in a folder that is one of your projects.',
    tooLarge: 'The notebook is larger than {size} MB.',
    notText: 'The file is no text, so it is not a notebook.',
    moving: 'The notebook is being written. Open it again in a moment.',
    broken: 'The file is not a complete notebook.',
    none: 'This notebook is empty',
    rest: '{count} more cells are not shown here. Open the notebook in the desktop app to see all of it.',
    error: 'Error',
    plot: 'A picture of cell {cell}',
  },
  'zh-CN': {
    large: '超过 1 MB 的 Notebook 需要 Kettu 0.1.103 或更新的版本，而且要放在你的某个项目里才能打开。',
    tooLarge: '这个 Notebook 超过了 {size} MB。',
    notText: '这个文件不是文本，所以不是 Notebook。',
    moving: '这个 Notebook 正在写入，请稍后重新打开。',
    broken: '这个文件不是完整的 Notebook。',
    none: '这个 Notebook 还是空的',
    rest: '还有 {count} 个单元格没有显示。在桌面端打开可以查看全部内容。',
    error: '报错',
    plot: '单元格 {cell} 的图',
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
const MOST = 100 * MB
/** Where an app draws no page of ours, the script has to take the notebook in itself. */
const MOST_HERE = 4 * MB
/** Written as JSON inside JSON, a part may take twice the room, and a message holds 1 MB. */
const PART = 384 * 1024

const wait = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(() => resolve(null), ms))

/**
 * The text of a notebook in parts, from what Kettu gave or else from the disk.
 * @param {File} file @param {number} most
 * @param {(text: string, first: boolean, last: boolean) => Promise<boolean>} each answers whether to go on
 */
async function through(file, most, each) {
  if (file.text !== undefined && !file.cut) {
    let from = 0
    do {
      const text = file.text.slice(from, from + PART)
      from += PART
      if (!(await each(text, from === PART, from >= file.text.length))) return
    } while (from < file.text.length)
    return
  }
  if (file.base64 !== undefined) throw file.size === 0 ? new Problem('none') : new Problem('notText')
  if (!file.at) throw new Problem('large')
  if (file.size > most) throw new Problem('tooLarge', { size: most / MB })
  /** @type {string | null} */
  let version = null
  let tries = 0
  /** @type {number | null} */
  let offset = 0
  while (offset !== null) {
    /** @type {import('../../types/index.d.ts').PluginFilePart} */
    const part = await kettu.call('files.read', { ...file.at, offset, length: PART })
    if (version !== null && part.version !== version) {
      // An agent or Jupyter saved it in between.
      if ((tries += 1) > 5) throw new Problem('moving')
      version = null
      offset = 0
      continue
    }
    version = part.version
    if (!(await each(part.text ?? '', offset === 0, part.nextOffset === null))) return
    offset = part.nextOffset
  }
}

/** Says something to one page, more slowly once Kettu has had enough for the moment. Whether it is still open. @param {string} frame @param {Message} message */
async function say(frame, message) {
  for (let tries = 0; ; tries += 1) {
    try {
      return (await kettu.call('ui.postMessage', /** @type {any} */ (message), { frame })) > 0
    } catch (error) {
      if (tries === 40) throw error
      await wait(250)
    }
  }
}

// ---- Pictures beside the notebook

/** @type {Record<string, string>} */
const PICTURES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif' }
const MOST_PICTURE = 10 * MB

/** The path a picture has in the project, or null when it leads out of it. @param {string} notebook @param {string} picture */
function besides(notebook, picture) {
  const names = notebook.split('/').slice(0, -1)
  for (const name of picture.replace(/\\/g, '/').split('/')) {
    if (name === '' || name === '.') continue
    if (name !== '..') names.push(name)
    else if (names.pop() === undefined) return null
  }
  return names.join('/')
}

/** @param {string} frame @param {File} file @param {unknown} wanted */
async function sendPicture(frame, file, wanted) {
  if (typeof wanted !== 'string') return
  const none = { type: 'image', path: wanted, last: true }
  const mime = PICTURES[/\.(\w+)$/.exec(wanted)?.[1].toLowerCase() ?? '']
  const path = file.at?.path === undefined || wanted.startsWith('/') ? null : besides(file.at.path, wanted)
  if (!mime || !file.at || !path) return void (await say(frame, none))
  try {
    const place = { ...file.at, path }
    const found = await kettu.call('files.stat', place)
    if (found?.kind !== 'file' || (found.size ?? 0) > MOST_PICTURE) return void (await say(frame, none))
    /** @type {number | null} */
    let offset = 0
    while (offset !== null) {
      /** @type {import('../../types/index.d.ts').PluginFilePart} */
      const part = await kettu.call('files.read', { ...place, as: 'base64', offset, length: PART })
      offset = part.nextOffset
      if (!(await say(frame, { type: 'image', path: wanted, mime, base64: part.base64 ?? '', last: offset === null }))) return
    }
  } catch {
    await say(frame, none)
  }
}

// ---- The page

/** Where the reader was in the last notebooks: a page starts over whenever its file is saved. @type {Map<string, object>} */
const places = new Map()
/** @param {File} file */
const keyOf = (file) => JSON.stringify([file.at ?? null, file.path])

kettu.on('ui.message', async ({ view, frame, message, locale, subject }) => {
  const file = subject?.file
  if (view !== 'notebook' || !file || typeof message !== 'object' || message === null) return
  const asked = /** @type {Message} */ (message)
  if (asked.type === 'place') {
    const { cell, code, outline } = /** @type {Record<string, unknown>} */ (asked.place ?? {})
    places.delete(keyOf(file))
    places.set(keyOf(file), { cell: Number.isSafeInteger(cell) ? Math.max(0, Number(cell)) : 0, code: code !== false, outline: typeof outline === 'boolean' ? outline : null })
    if (places.size > 50) places.delete(/** @type {string} */ (places.keys().next().value))
  } else if (asked.type === 'link') {
    if (typeof asked.url !== 'string' || !/^(?:https?|mailto):/i.test(asked.url)) return
    // On a server, or for a reader at another device, nothing can open: the page shows the address.
    await kettu.call('system.open', asked.url).catch(() => say(frame, { type: 'link', url: asked.url }))
  } else if (asked.type === 'image') {
    await sendPicture(frame, file, asked.path)
  } else if (asked.type === 'open') {
    try {
      await through(file, MOST, (text, first, last) => say(frame, { type: 'part', text, first, last, ...(first ? { place: places.get(keyOf(file)) ?? null } : {}) }))
    } catch (error) {
      if (error instanceof Problem && error.key === 'none') await say(frame, { type: 'part', text: '', first: true, last: true })
      else await say(frame, { type: 'error', text: reason(error, locale) })
    }
  }
})

// ---- The same in blocks, where an app draws no pages of a plugin's own

/** @param {unknown} value */
const joined = (value) => (Array.isArray(value) ? value.join('') : typeof value === 'string' ? value : '')
/** What a terminal shows, without its colours. @param {string} text */
const plain = (text) =>
  text
    .replace(/\x1b(?:\[[\d;:]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\^_])/g, '')
    .replace(/\r+\n/g, '\n')
    .replace(/[^\n]*\r(?=[^\n])/g, '')
    .trimEnd()

/** @typedef {import('../../types/index.d.ts').PageBlock} Block */

/** @param {any} notebook @param {ReturnType<typeof words>} say_ @returns {Block[]} */
function blocksOf(notebook, say_) {
  const old = Array.isArray(notebook?.worksheets)
  const cells = old ? notebook.worksheets.flatMap((/** @type {any} */ sheet) => sheet?.cells ?? []) : notebook?.cells
  if (!Array.isArray(cells)) throw new Problem('broken')
  const language = String(notebook.metadata?.language_info?.name ?? notebook.metadata?.kernelspec?.language ?? 'python').toLowerCase()
  /** @type {Block[]} */
  const blocks = []
  let characters = 0
  let pictures = 0
  /** @param {string} code @param {string} as @param {string} [title] */
  const code = (code, as, title) => {
    if (!code.trim()) return
    characters += Math.min(code.length, 10_000)
    blocks.push({ type: 'code', language: as, code: code.slice(0, 10_000), ...(title ? { title } : {}) })
  }
  for (const [index, cell] of cells.entries()) {
    if (blocks.length > 280 || characters > 180_000) {
      blocks.push({ type: 'text', muted: true, text: say_('rest', { count: cells.length - index }) })
      break
    }
    if (cell?.cell_type !== 'code') {
      const text = joined(cell?.source).trim()
      characters += text.length
      if (text) blocks.push({ type: 'text', text: text.slice(0, 20_000) })
      continue
    }
    const count = old ? cell.prompt_number : cell.execution_count
    code(joined(old ? cell.input : cell.source), language, typeof count === 'number' ? `[${count}]` : undefined)
    for (const output of (Array.isArray(cell.outputs) ? cell.outputs : []).slice(0, 20)) {
      const data = output?.data ?? output ?? {}
      const kind = ['png', 'jpeg'].find((name) => data[`image/${name}`] ?? (old && data[name]))
      const picture = kind ? joined(data[`image/${kind}`] ?? data[kind]).replace(/\s/g, '') : ''
      if (picture && picture.length < 250_000 && pictures < 24) {
        pictures += 1
        blocks.push({ type: 'image', src: `data:image/${kind};base64,${picture}`, alt: say_('plot', { cell: index + 1 }) })
      } else if (output?.output_type === 'error' || output?.output_type === 'pyerr') {
        blocks.push({ type: 'notice', tone: 'danger', title: String(output.ename || say_('error')).slice(0, 100), text: plain(joined(output.evalue)).slice(0, 1000) || say_('error') })
      } else code(plain(joined(output?.text ?? data['text/plain'])), 'text')
    }
  }
  return blocks
}

kettu.on('view.data', async ({ view, subject, locale }) => {
  if (view !== 'cells' || !subject?.file) return
  const say_ = words(locale)
  /** @type {Block[]} */
  const empty = [{ type: 'text', muted: true, text: say_('none') }]
  try {
    let whole = ''
    await through(subject.file, MOST_HERE, async (text, first) => {
      whole = first ? text : whole + text
      return true
    })
    if (whole.trim() === '') return { blocks: empty }
    let notebook
    try {
      notebook = JSON.parse(whole.replace(/^\uFEFF/, ''))
    } catch {
      throw new Problem('broken')
    }
    const blocks = blocksOf(notebook, say_)
    return { blocks: blocks.length ? blocks : empty }
  } catch (error) {
    if (error instanceof Problem && error.key === 'none') return { blocks: empty }
    throw new Error(reason(error, locale))
  }
})
