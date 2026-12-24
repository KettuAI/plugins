// @ts-check

// Reads and writes the drawing its page shows. A drawing is saved only over the version it was read
// from, so what an agent or another window wrote in the meantime is never lost.

/** @typedef {({ project: string } | { session: string }) & { path: string }} Place */
/** @typedef {{ frame: string, place: Place, version: string, watch: string | null, busy: boolean, locale: string }} Open */

/** @type {Record<'en' | 'zh-CN', Record<string, string>>} */
const TEXT = {
  en: {
    noPlace: 'To edit this file, open Drawings from the + of the side panel.',
    noProject: 'Open a project or a session to see its drawings',
    none: 'No drawings yet',
    noneNote: 'Make one here, or ask your agent for an .excalidraw file.',
    open: 'Open',
    name: 'New drawing',
    nameHint: 'Such as docs/architecture',
    create: 'Create',
    badName: 'Give the drawing a name, with folders of the project before it if you like',
    exists: 'There is already a file named {name}',
    tooLarge: 'The drawing is too large to be shown here ({size} MB).',
    failed: 'Could not save: {why}',
    exported: 'Saved as {name}',
    notDrawing: 'This is not a drawing: {why}',
    elements: 'Elements',
    pictures: 'Pictures',
    words: 'What it says',
    empty: 'An empty drawing',
    noWords: 'The drawing has no text',
  },
  'zh-CN': {
    noPlace: '要编辑这个文件，请点侧边面板的 + 打开「白板」。',
    noProject: '打开一个项目或会话，就能看到它的白板',
    none: '还没有白板',
    noneNote: '可以在这里新建，也可以让智能体写一个 .excalidraw 文件。',
    open: '打开',
    name: '新建白板',
    nameHint: '例如 docs/architecture',
    create: '新建',
    badName: '请给白板起个名字，前面可以带上项目里的文件夹',
    exists: '已经有名为 {name} 的文件',
    tooLarge: '这幅图太大，无法在这里显示（{size} MB）。',
    failed: '保存失败：{why}',
    exported: '已保存为 {name}',
    notDrawing: '这不是一幅图：{why}',
    elements: '元素',
    pictures: '图片',
    words: '图里的文字',
    empty: '空白的图',
    noWords: '图里没有文字',
  },
}
const MOST_BYTES = 30 * 1024 * 1024
/** What is read for the list of a drawing's words, which needs all of it at once. */
const MOST_FOR_WORDS = 4 * 1024 * 1024
/** One message or call holds 1 MB as JSON, and a script 64 MB in all: a drawing goes through it in parts. */
const PART = 262_144
const WRITE_BYTES = 900_000
/** Past this many parts at once a page is told more slowly, which Kettu asks for. */
const PARTS_AT_ONCE = 24

/** @param {string} locale */
const words = (locale) => {
  const table = locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en
  return (/** @type {string} */ key, /** @type {Record<string, string | number>} */ values = {}) =>
    table[key].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))
}
/** @param {any} error */
const reason = (error) => String(error?.message ?? error)

/** How many bytes a text takes as JSON. @param {string} text */
function bytesOf(text) {
  let bytes = 2
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at)
    bytes += code < 0x20 || code === 0x22 || code === 0x5c ? (code === 0x22 || code === 0x5c || code === 0x0a ? 2 : 6) : code < 0x80 ? 1 : code < 0x800 ? 2 : 3
  }
  return bytes
}

// ---- The file

/** Hands on the file as text, part by part; `start` comes first, and again when it was written while it was read. Answers the version it has. @param {Place} place @param {number} most @param {() => void} start @param {(text: string, last: boolean) => void | Promise<unknown>} each */
async function readParts(place, most, start, each) {
  for (let turn = 0; ; turn += 1) {
    let version = ''
    let whole = true
    start()
    for (let offset = /** @type {number | null} */ (0); offset !== null; ) {
      const part = await kettu.call('files.read', { ...place, as: 'text', offset, length: PART })
      if (part.size > most) throw new TooLarge(part.size)
      if (version && part.version !== version && turn < 3) {
        whole = false
        break
      }
      version = part.version
      offset = part.nextOffset
      await each(part.text ?? '', offset === null)
    }
    if (whole) return version
  }
}
class TooLarge extends Error {
  /** @param {number} size */
  constructor(size) {
    super(`${size} bytes`)
    this.size = size
  }
}
/** @param {unknown} error @param {ReturnType<typeof words>} say */
const why = (error, say) => (error instanceof TooLarge ? say('tooLarge', { size: (error.size / 1024 ** 2).toFixed(1) }) : reason(error))
/** @param {Place} place */
const versionOf = async (place) => (await kettu.call('files.read', { ...place, as: 'base64', offset: 0, length: 1 })).version

/** Writes content of any size; a large one beside the file first, so the file is always a whole drawing. @param {Place} place @param {'text' | 'base64'} as @param {string[]} parts @param {string} [version] */
async function write(place, as, parts, version) {
  const body = (/** @type {string} */ part) => (as === 'text' ? { text: part } : { base64: part })
  if (parts.reduce((sum, part) => sum + bytesOf(part), 0) <= WRITE_BYTES) {
    return (await kettu.call('files.write', { ...place, ...body(parts.join('')), ...(version ? { version } : {}) })).version
  }
  const beside = { ...place, path: `${place.path}.saving` }
  try {
    let last = ''
    for (const part of parts) {
      last = (await kettu.call('files.write', { ...beside, ...body(part), ...(last ? { mode: /** @type {const} */ ('append'), version: last } : {}) })).version
    }
    if (version && (await versionOf(place)) !== version) throw new Error('changed')
    await kettu.call('files.move', { from: beside, to: place, replace: true })
  } catch (error) {
    await kettu.call('files.delete', { ...beside }).catch(() => {})
    throw error
  }
  return versionOf(place)
}

// ---- The pages

/** @type {Map<string, Open>} */
const opened = new Map()
/** Texts that come in parts, by their page and number. @type {Map<string, string[]>} */
const arriving = new Map()

/** @param {string} frame @param {object} message */
const tell = (frame, message) => kettu.call('ui.postMessage', message, { frame })

let sent = 0
/** Sends a page a drawing, a part at a time. @param {string} frame @param {object} more */
function fileTo(frame, more) {
  let part = 0
  let id = 0
  const start = () => {
    sent += 1
    id = sent
    part = 0
  }
  start()
  return {
    start,
    each: async (/** @type {string} */ text, /** @type {boolean} */ last) => {
      if (part >= PARTS_AT_ONCE) await new Promise((resolve) => setTimeout(() => resolve(null), 90))
      await tell(frame, { type: 'file', id, part, last, text, ...more })
      part += 1
    },
  }
}

/** @param {Open} page */
async function forget(page) {
  opened.delete(page.frame)
  for (const key of arriving.keys()) if (key.startsWith(`${page.frame} `)) arriving.delete(key)
  if (page.watch && ![...opened.values()].some(({ watch }) => watch === page.watch)) await kettu.call('files.unwatch', { watch: page.watch }).catch(() => {})
}

/** The file an editor was opened for. @param {Record<string, string>} params @returns {Place | null} */
function placeOf({ project, session, path }) {
  if (!path) return null
  return session ? { session, path } : project ? { project, path } : null
}
/** The same as the parameters of an editor. @param {Place} place @returns {Record<string, string>} */
const paramsOf = (place) => ({ ...place })
/** @param {Place} a @param {Place} b */
const same = (a, b) => JSON.stringify(paramsOf(a)) === JSON.stringify(paramsOf(b))

/** @param {import('../../types/index.d.ts').UiMessage} asked */
async function open({ view, frame, params, subject, context, locale }) {
  if (view === 'picture') {
    const file = subject?.file
    if (!file) return
    const project = context?.project?.projectKey
    // Kettu names no place for a file in a session's worktree, and starts this page over whenever
    // the file changes: so it shows the drawing, and drawing is done in a tab of its own.
    const { start, each } = fileTo(frame, { readOnly: true, edit: Boolean(project), note: project ? null : words(locale)('noPlace') })
    const { text } = file
    if (text === undefined || file.cut) {
      if (!project) throw new TooLarge(file.size)
      await readParts({ project, path: file.path }, MOST_BYTES, start, each)
      return
    }
    for (let at = 0; at === 0 || at < text.length; at += PART) await each(text.slice(at, at + PART), at + PART >= text.length)
    return
  }
  const place = placeOf(params)
  if (!place) return
  const { start, each } = fileTo(frame, { readOnly: false })
  const version = await readParts(place, MOST_BYTES, start, each)
  const known = opened.get(frame)
  const other = [...opened.values()].find((page) => page.watch && same(page.place, place))
  const watch = known?.watch ?? other?.watch ?? (await kettu.call('files.watch', place).catch(() => null))?.watch ?? null
  opened.set(frame, { frame, place, version, watch, busy: false, locale })
}

/** Says that somebody else wrote the file, when it is not the version the page has. @param {Open} page @param {number | null} [id] */
async function compare(page, id = null) {
  const version = await versionOf(page.place).catch(() => null)
  if (version === null || version === page.version || page.busy) return false
  // A page that is no longer there hears nothing.
  if ((await tell(page.frame, { type: 'changed', id })) === 0) await forget(page)
  return true
}

/** @param {Open} page @param {number} id @param {string[]} parts @param {boolean} force */
async function save(page, id, parts, force) {
  if (page.busy) return
  try {
    page.busy = true
    page.version = await write(page.place, 'text', parts, force ? undefined : page.version)
    page.busy = false
  } catch (error) {
    page.busy = false
    if (await compare(page, id)) return
    await tell(page.frame, { type: 'problem', id, text: words(page.locale)('failed', { why: reason(error) }) })
    return
  }
  await tell(page.frame, { type: 'saved', id })
  for (const other of opened.values()) {
    if (other !== page && same(other.place, page.place)) await compare(other)
  }
}

/** @param {Open} page @param {unknown} kind @param {string[]} parts */
async function picture(page, kind, parts) {
  if (kind !== 'png' && kind !== 'svg') return
  // Named after the drawing, so only an earlier picture of the same drawing is written over.
  const path = `${page.place.path}.${kind}`
  const say = words(page.locale)
  try {
    await write({ ...page.place, path }, kind === 'svg' ? 'text' : 'base64', parts)
    await tell(page.frame, { type: 'exported', text: say('exported', { name: path.split('/').pop() ?? path }) })
  } catch (error) {
    await tell(page.frame, { type: 'exported', text: say('failed', { why: reason(error) }) })
  }
}

/** The parts of a text once the last one came; null before. @param {string} frame @param {any} message */
function whole(frame, { id, part, parts, text }) {
  if (typeof text !== 'string' || !Number.isInteger(part) || !Number.isInteger(parts) || part < 0 || part >= parts || parts * PART > 2 * MOST_BYTES) return null
  const key = `${frame} ${id}`
  const got = arriving.get(key) ?? []
  got[part] = text
  arriving.set(key, got)
  for (let at = 0; at < parts; at += 1) if (got[at] === undefined) return null
  arriving.delete(key)
  return got
}
/** Whether it is a whole drawing, as the page writes one. @param {string[]} parts */
const isDrawing = (parts) => /^\{\s*"type":\s*"excalidraw"/.test(parts[0]) && /\]?\s*\}\s*$/.test(parts[parts.length - 1]) && parts.some((part) => part.includes('"elements"'))

kettu.on('ui.message', async (asked) => {
  const { view, frame, params, locale } = asked
  if (typeof asked.message !== 'object' || asked.message === null) return
  const message = /** @type {any} */ (asked.message)
  if (message.type === 'open') {
    try {
      await open(asked)
    } catch (error) {
      await tell(frame, { type: 'problem', text: why(error, words(locale)) })
    }
    return
  }
  if (message.type === 'edit') {
    const project = asked.context?.project?.projectKey
    const path = asked.subject?.file?.path
    if (project && path) await kettu.call('ui.openView', 'editor', { project, path })
    return
  }
  if (view !== 'editor' || (message.type !== 'save' && message.type !== 'export')) return
  const parts = whole(frame, message)
  if (parts === null) return
  if (message.type === 'save' && !isDrawing(parts)) return void (await tell(frame, { type: 'problem', id: message.id, text: words(locale)('failed', { why: 'JSON' }) }))
  const page = opened.get(frame)
  if (!page) {
    // The script started anew since the page was opened, and no longer knows which version it has.
    const place = placeOf(params)
    if (!place) return
    const fresh = { frame, place, version: '', watch: null, busy: false, locale }
    opened.set(frame, fresh)
    if (message.type === 'save' && !message.force) return void (await tell(frame, { type: 'changed', id: message.id }))
    return message.type === 'save' ? save(fresh, message.id, parts, true) : picture(fresh, message.kind, parts)
  }
  page.locale = locale
  if (message.type === 'export') return picture(page, message.kind, parts)
  await save(page, message.id, parts, message.force === true)
})

kettu.on('files.changed', async ({ watch }) => {
  for (const page of [...opened.values()]) if (page.watch === watch) await compare(page)
})

// ---- The project's drawings

/** Where the drawings beside a session are: in its own folder, which may be a worktree. @param {import('../../types/index.d.ts').ViewContext} [context] */
function rootOf(context) {
  const session = context?.session?.id
  const project = context?.project?.projectKey
  return session ? { session } : project ? { project } : null
}

/** @param {import('../../types/index.d.ts').ViewContext | undefined} context @param {string} locale @returns {Promise<import('../../types/index.d.ts').PageViewData>} */
async function drawings(context, locale) {
  const say = words(locale)
  const root = rootOf(context)
  if (!root) return { blocks: [{ type: 'empty', title: say('noProject') }] }
  const { matches } = await kettu.call('files.search', { ...root, query: '.excalidraw', in: 'names', limit: 1000 })
  const paths = [...new Set(matches.map(({ path }) => path))].filter((path) => /\.excalidraw$/i.test(path)).sort((a, b) => a.localeCompare(b))
  return {
    scope: context?.project ? [context.project.projectName.slice(0, 80)] : undefined,
    blocks: [
      {
        type: 'list',
        id: 'drawings',
        rows: paths.slice(0, 500).map((path) => {
          const at = path.lastIndexOf('/')
          return {
            id: path.slice(-128),
            title: path.slice(at + 1).replace(/\.excalidraw$/i, '').slice(0, 200),
            ...(at > 0 ? { subtitle: path.slice(0, at).slice(-300) } : {}),
            icon: 'file',
            actions: [{ id: 'open', label: say('open'), open: { view: 'editor', params: paramsOf({ ...root, path }) } }],
          }
        }),
        empty: { title: say('none'), description: say('noneNote') },
      },
      {
        type: 'form',
        id: 'new',
        fields: [{ key: 'name', type: 'text', label: say('name'), placeholder: say('nameHint'), required: true, maxLength: 200 }],
        submit: { id: 'create', label: say('create'), primary: true },
      },
    ],
  }
}

kettu.on('view.action', async ({ view, action, values, context, locale }) => {
  if (view !== 'drawings' || action !== 'create') return {}
  const say = words(locale)
  const root = rootOf(context)
  const parts = String(values?.name ?? '').trim().replace(/\.excalidraw$/i, '').split(/[\\/]+/).filter(Boolean)
  if (!root || parts.length === 0 || parts.some((part) => /^\.+$/.test(part))) return { error: say('badName') }
  const path = `${parts.join('/')}.excalidraw`
  if (await kettu.call('files.stat', { ...root, path })) return { error: say('exists', { name: path }) }
  try {
    const text = `${JSON.stringify({ type: 'excalidraw', version: 2, source: 'https://excalidraw.com', elements: [], appState: { viewBackgroundColor: '#ffffff' }, files: {} }, null, 2)}\n`
    await kettu.call('files.write', { ...root, path, text, mode: 'create' })
  } catch (error) {
    return { error: reason(error).slice(0, 280) }
  }
  return { open: { view: 'editor', params: paramsOf({ ...root, path }) } }
})

// ---- What a drawing says, where an app draws no pages of a plugin's own

kettu.on('view.data', async ({ view, params, subject, context, locale }) => {
  if (view === 'drawings') return drawings(context, locale)
  if (view !== 'words') return
  const say = words(locale)
  const place = placeOf(params)
  let text = subject?.file?.text ?? ''
  if (place) {
    /** @type {string[]} */
    let parts = []
    try {
      await readParts(place, MOST_FOR_WORDS, () => (parts = []), (part) => void parts.push(part))
    } catch (error) {
      throw new Error(why(error, say))
    }
    text = parts.join('')
  }
  /** @type {any} */
  let data = {}
  try {
    data = JSON.parse(text.trim() || '{}')
  } catch (error) {
    throw new Error(say('notDrawing', { why: reason(error) }))
  }
  /** @type {any[]} */
  const elements = (Array.isArray(data.elements) ? data.elements : []).filter((/** @type {any} */ element) => element && !element.isDeleted)
  if (elements.length === 0) return { blocks: [{ type: 'empty', title: say('empty') }] }
  const said = elements
    .filter((element) => element.type === 'text' && String(element.text ?? '').trim())
    // As it is read: from the top down, and from the left within a line.
    .sort((a, b) => Math.round(a.y / 40) - Math.round(b.y / 40) || a.x - b.x)
  return {
    blocks: [
      {
        type: 'stats',
        items: [
          { label: say('elements'), value: elements.length },
          { label: say('pictures'), value: elements.filter(({ type }) => type === 'image').length },
        ],
      },
      {
        type: 'list',
        id: 'words',
        title: say('words'),
        rows: said.slice(0, 500).map((element, index) => ({ id: String(index), title: String(element.text).replace(/\s+/g, ' ').trim().slice(0, 200) })),
        empty: { title: say('noWords') },
      },
    ],
  }
})
