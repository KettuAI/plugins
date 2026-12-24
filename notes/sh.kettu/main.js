// @ts-check

// The notes live here, in the plugin's storage: the text of each by itself, and one list of what is
// known of all. The page in `ui/` only shows them and says what the user did; every message of it
// is checked like any input.

/**
 * @typedef {object} Note What is known of a note without reading its text.
 * @property {string} id
 * @property {string} title
 * @property {string} excerpt
 * @property {string | null} project Null for a note of every project.
 * @property {string | null} projectName
 * @property {boolean} pinned
 * @property {[number, number]} tasks Those done, and all.
 * @property {number} rev Counts its changes, so that nobody writes over one they have not seen.
 * @property {number} createdAt
 * @property {number} updatedAt
 * @property {boolean} byAgent An agent wrote to it last.
 * @property {boolean} earlier There is the text from before an agent replaced it.
 */
/** @typedef {import('../../types/index.d.ts').PageBlock} PageBlock */

const LIMITS = { notes: 1000, text: 100_000, title: 120, excerpt: 160 }

const TEXT = {
  en: {
    untitled: 'New note', every: 'Every project', saved: 'Saved to your notes', add: 'Add', newNote: 'New note', hint: 'Markdown. The first line is the title.',
    more: 'Add to this note', back: 'All notes', open: 'Open', remove: 'Delete', removeAsk: 'Delete “{title}”?', pin: 'Pin', unpin: 'Unpin', pinned: 'Pinned',
    empty: 'No notes yet', emptyNote: 'Write one above, or select text in a conversation and choose Save to notes.', tasks: '{done} of {count} done',
    gone: 'This note is no longer there', full: 'There is room for {count} notes. Delete some first.', long: 'A note holds {count} characters at most.', blank: 'There is no text to save.',
  },
  'zh-CN': {
    untitled: '新笔记', every: '所有项目', saved: '已存为笔记', add: '添加', newNote: '新建笔记', hint: '支持 Markdown，第一行是标题。',
    more: '补充到这条笔记', back: '全部笔记', open: '打开', remove: '删除', removeAsk: '删除「{title}」？', pin: '置顶', unpin: '取消置顶', pinned: '已置顶',
    empty: '还没有笔记', emptyNote: '在上面写一条，或在对话里选中文字后点「存为笔记」。', tasks: '已完成 {done} / {count}',
    gone: '这条笔记已经不在了', full: '最多保存 {count} 条笔记，请先删除一些。', long: '一条笔记最多 {count} 个字符。', blank: '没有可以保存的文字。',
  },
}
/** @typedef {keyof typeof TEXT.en} Word */
/** @typedef {(key: Word, values?: Record<string, string | number>) => string} Say */
/** @param {string} locale @returns {Say} */
const words =
  (locale) =>
  (key, values = {}) =>
    (locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))

/** What goes wrong in a way that can be said in the user's language. */
class Problem extends Error {
  /** @param {Word} key @param {number} [count] */
  constructor(key, count = 0) {
    super(words('en')(key, { count: count.toLocaleString('en') }))
    this.key = key
    this.count = count
  }
}
/** @param {unknown} error @param {string} locale */
const said = (error, locale) => (error instanceof Problem ? words(locale)(error.key, { count: error.count.toLocaleString('en') }) : clip(String(/** @type {any} */ (error)?.message ?? error), 280))
/** @param {string} text @param {number} max */
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

// ---- What a text says about itself

const FENCE = /^ {0,3}(?:`{3,}|~{3,})/
const TASK = /^\s*(?:[-*+]|\d{1,9}[.)])\s+\[([ xX])\](?:\s|$)/
/** A line as it reads, without the marks of Markdown. @param {string} line */
const plain = (line) =>
  line
    .replace(/^\s*(?:#{1,6}\s+|>\s?|(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s*)?)+/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`|\*\*|__|~~/g, '')
    .trim()

/** @param {string} text @returns {Pick<Note, 'title' | 'excerpt' | 'tasks'>} */
function about(text) {
  /** @type {string[]} */
  const read = []
  /** @type {[number, number]} */
  const tasks = [0, 0]
  let code = false
  for (const line of text.split('\n')) {
    if (FENCE.test(line)) {
      code = !code
      continue
    }
    const task = code ? null : TASK.exec(line)
    if (task) {
      tasks[1] += 1
      if (task[1] !== ' ') tasks[0] += 1
    }
    const words = read.length < 12 ? plain(line) : ''
    if (words && !/^[-*_=|:\s]+$/.test(words)) read.push(words)
  }
  const [title = '', ...rest] = read
  return { title: clip(title, LIMITS.title), excerpt: clip(rest.join(' · '), LIMITS.excerpt), tasks }
}

// ---- Keeping them

/** This script alone writes them, so once read the list is kept here. @type {Promise<Note[]> | null} */
let loading = null
function load() {
  loading ??= kettu.call('storage.get', 'notes').then(
    (list) => /** @type {Note[]} */ (/** @type {unknown} */ (list ?? [])),
    (error) => {
      loading = null
      throw error
    },
  )
  return loading
}
/** Changes happen one after another: each sees what the one before it left. @type {Promise<unknown>} */
let last = Promise.resolve()
/** @template T @param {(notes: Note[]) => Promise<T>} change @returns {Promise<T>} */
function inTurn(change) {
  const done = last.then(load).then(change)
  last = done.catch(() => {})
  return done
}
/** @param {Note[]} notes */
async function keep(notes) {
  await kettu.call('storage.set', 'notes', notes)
  // Not waited for: pages that show it are none of the change.
  show().catch(() => {})
}
/** @param {Note[]} notes @param {unknown} id */
function find(notes, id) {
  const note = notes.find((one) => one.id === id)
  if (!note) throw new Problem('gone')
  return note
}
/** @param {string} id */
const textOf = async (id) => String((await kettu.call('storage.get', `note:${id}`)) ?? '')
/** @param {unknown} text */
function checked(text) {
  const given = String(text ?? '').replace(/\r\n?/g, '\n')
  if (given.length > LIMITS.text) throw new Problem('long', LIMITS.text)
  return given
}

/** @typedef {{ project: string | null, projectName: string | null }} Place */

/** @param {unknown} text @param {Place} place @param {boolean} [byAgent] */
const addNote = (text, { project, projectName }, byAgent = false) =>
  inTurn(async (notes) => {
    const given = checked(text)
    if (notes.length >= LIMITS.notes) throw new Problem('full', LIMITS.notes)
    const now = Date.now()
    /** @type {Note} */
    const note = { id: await kettu.call('random.bytes', 6), ...about(given), project, projectName, pinned: false, rev: 1, createdAt: now, updatedAt: now, byAgent, earlier: false }
    await kettu.call('storage.set', `note:${note.id}`, given)
    notes.push(note)
    await keep(notes)
    return note
  })

/**
 * Writes what `change` makes of a note's text. With `rev`, only while nobody else has changed it:
 * otherwise it answers with the text as it is.
 * @param {unknown} id @param {(text: string) => string} change @param {{ rev?: number, byAgent?: boolean, replaces?: boolean }} [options]
 * @returns {Promise<{ note: Note, other?: string }>}
 */
const writeNote = (id, change, { rev, byAgent = false, replaces = false } = {}) =>
  inTurn(async (notes) => {
    const note = find(notes, id)
    const before = await textOf(note.id)
    if (rev !== undefined && rev !== note.rev) return { note, other: before }
    const after = checked(change(before))
    if (after === before) return { note }
    if (replaces && before.trim()) {
      await kettu.call('storage.set', `earlier:${note.id}`, before)
      note.earlier = true
    }
    await kettu.call('storage.set', `note:${note.id}`, after)
    Object.assign(note, about(after), { rev: note.rev + 1, updatedAt: Date.now(), byAgent })
    await keep(notes)
    return { note }
  })

/** Forgets the text from before an agent replaced it, or puts it back. @param {unknown} id @param {boolean} back */
async function settle(id, back) {
  const note = find(await load(), id)
  const earlier = await kettu.call('storage.get', `earlier:${note.id}`)
  if (back && typeof earlier === 'string') await writeNote(note.id, () => earlier)
  await inTurn(async (notes) => {
    find(notes, id).earlier = false
    await kettu.call('storage.delete', `earlier:${note.id}`)
    await keep(notes)
  })
}

/** What was deleted while the plugin runs, to be brought back. @type {Map<string, { note: Note, text: string }>} */
const removed = new Map()
/** @param {unknown} id */
const removeNote = (id) =>
  inTurn(async (notes) => {
    const note = find(notes, id)
    removed.set(note.id, { note, text: await textOf(note.id) })
    if (removed.size > 20) removed.delete(/** @type {string} */ (removed.keys().next().value))
    notes.splice(notes.indexOf(note), 1)
    await kettu.call('storage.delete', `note:${note.id}`)
    await kettu.call('storage.delete', `earlier:${note.id}`)
    await keep(notes)
    return note
  })
/** @param {string} id */
const restore = (id) =>
  inTurn(async (notes) => {
    const gone = removed.get(id)
    if (!gone) throw new Problem('gone')
    removed.delete(id)
    await kettu.call('storage.set', `note:${id}`, gone.text)
    notes.push({ ...gone.note, earlier: false })
    await keep(notes)
  })

/** @param {unknown} id @param {{ pinned?: unknown, place?: Place }} fields */
const setNote = (id, { pinned, place }) =>
  inTurn(async (notes) => {
    const note = find(notes, id)
    if (typeof pinned === 'boolean') note.pinned = pinned
    if (place) Object.assign(note, place)
    await keep(notes)
  })

/** Pinned ones first, then the latest changed. @param {Note[]} notes */
const sorted = (notes) => [...notes].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
/** Those of a project and those of every one; all without a project. @param {Note[]} notes @param {string | null | undefined} project */
const near = (notes, project) => (project ? notes.filter((note) => note.project === project || note.project === null) : notes)

/** The notes with all of the words in their text or their project's name. @param {string} query @param {Note[]} notes */
async function search(query, notes) {
  const wanted = query.toLowerCase().split(/\s+/).filter(Boolean)
  /** @type {Note[]} */
  const found = []
  const list = sorted(notes)
  for (let index = 0; index < list.length && wanted.length > 0; index += 40) {
    const part = list.slice(index, index + 40)
    const texts = await Promise.all(part.map(({ id }) => textOf(id)))
    part.forEach((note, place) => {
      const text = `${texts[place]} ${note.projectName ?? ''}`.toLowerCase()
      if (wanted.every((word) => text.includes(word))) found.push(note)
    })
  }
  return found
}

// ---- What the pages are told

const projects = async () =>
  (await kettu.call('workspace.projects')).projects
    .filter((project) => project.projectKey !== null && !project.missing && !project.archived)
    .map((project) => ({ key: String(project.projectKey), name: project.projectName ?? String(project.projectKey) }))
/** @param {unknown} key @returns {Promise<Place>} */
async function placeOf(key) {
  const project = typeof key === 'string' && key ? (await projects()).find((one) => one.key === key) : undefined
  return { project: project?.key ?? null, projectName: project?.name ?? null }
}
const state = async () => ({ type: 'state', notes: sorted(await load()), projects: await projects() })
/** Tells every page how the notes stand now. */
async function show() {
  // Nothing more is read while no page is open.
  if ((await kettu.call('ui.postMessage', { type: 'ping' }, { view: 'notes' })) > 0) await kettu.call('ui.postMessage', await state(), { view: 'notes' })
  await kettu.call('views.refresh', { view: 'list' })
  await kettu.call('views.refresh', { view: 'note' })
}

kettu.on('ui.message', async ({ view, frame, message, context, locale }) => {
  if (view !== 'notes' || typeof message !== 'object' || message === null) return
  const ask = /** @type {Record<string, any>} */ (message)
  const answer = (/** @type {unknown} */ value) => kettu.call('ui.postMessage', value, { frame })
  try {
    switch (ask.type) {
      case 'open':
        await answer({ ...(await state()), front: context?.project?.projectKey ?? null })
        break
      case 'read': {
        const note = find(await load(), ask.id)
        await answer({ type: 'note', id: note.id, rev: note.rev, text: await textOf(note.id) })
        break
      }
      case 'add': {
        const note = await addNote(ask.text, await placeOf(ask.project))
        await answer({ type: 'added', key: ask.key, id: note.id, rev: note.rev })
        break
      }
      case 'save': {
        const { note, other } = await writeNote(ask.id, () => String(ask.text), { rev: Number(ask.rev) })
        await answer(other === undefined ? { type: 'saved', id: note.id, rev: note.rev } : { type: 'changed', id: note.id, rev: note.rev, text: other })
        break
      }
      case 'set':
        await setNote(ask.id, { pinned: ask.pinned, ...(ask.project === undefined ? {} : { place: await placeOf(ask.project) }) })
        break
      case 'settle':
        await settle(ask.id, ask.back === true)
        break
      case 'remove': {
        const { id, title } = await removeNote(ask.id)
        await answer({ type: 'removed', id, title })
        break
      }
      case 'restore':
        await restore(String(ask.id))
        break
      case 'search':
        await answer({ type: 'found', query: ask.query, ids: (await search(String(ask.query).slice(0, 200), await load())).map(({ id }) => id) })
        break
      case 'link':
        // On a server, or for a reader at another device, nothing can open: the page shows the address.
        if (typeof ask.url === 'string' && /^(?:https?|mailto):/i.test(ask.url)) await kettu.call('system.open', ask.url).catch(() => answer({ type: 'link', url: ask.url }))
        break
    }
  } catch (error) {
    await answer({ type: 'error', id: ask.id ?? null, key: ask.key ?? null, text: said(error, locale), gone: error instanceof Problem && error.key === 'gone' })
  }
})

// ---- From a conversation, and from Search

kettu.on('slot.run', async ({ slot, id, item, text = '', session, locale }) => {
  if (slot === 'search.source') return { open: { view: 'notes', params: { note: String(item) } } }
  if (id !== 'clip' && id !== 'menu') return
  try {
    if (!text.trim()) throw new Problem('blank')
    await addNote(text.trim().slice(0, LIMITS.text), { project: session?.projectKey ?? null, projectName: session?.projectName ?? null })
    return { notice: words(locale)('saved') }
  } catch (error) {
    return { error: said(error, locale) }
  }
})
kettu.on('slot.search', async ({ query, locale }) =>
  (query.trim().length < 2 ? [] : await search(query, await load())).slice(0, 20).map(({ id, title, excerpt, projectName }) => ({
    id,
    title: title || words(locale)('untitled'),
    subtitle: [projectName, excerpt].filter(Boolean).join(' · '),
    icon: /** @type {const} */ ('file'),
    open: { view: 'notes', params: { note: id } },
  })),
)
kettu.on('action.run', ({ action }) => ({ open: { view: 'notes', ...(action === 'new' ? { params: { new: 'yes' } } : {}) } }))

// ---- `@` in a message

kettu.on('mention.search', async ({ query, locale }) => {
  const all = await load()
  const found = (query.trim() ? await search(query, all) : sorted(all)).slice(0, 20)
  // The word in the message is the title, with a part of the id where two have the same.
  const word = (/** @type {Note} */ { title }) => title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 34).replace(/-$/, '')
  return {
    items: found.map((note) => ({ ...note, word: found.some((other) => other !== note && word(other) === word(note)) ? `${word(note)}-${note.id.slice(0, 4)}` : word(note) })).map(({ id, title, excerpt, projectName, word }) => ({
      id,
      ...(word ? { word } : {}),
      title: title || words(locale)('untitled'),
      subtitle: excerpt,
      end: clip(projectName ?? words(locale)('every'), 40),
      icon: /** @type {const} */ ('file'),
    })),
  }
})
kettu.on('mention.content', async ({ item, locale }) => {
  const note = find(await load(), item)
  const text = await textOf(note.id)
  const most = 15_500
  return {
    title: note.title || words(locale)('untitled'),
    text: `A note of the user's (id ${note.id})${text.length > most ? `, its first ${most} of ${text.length} characters` : ''}:\n\n${text.slice(0, most)}`,
  }
})

// ---- The list, where the notes' page cannot be shown

kettu.on('view.data', async ({ view, params, locale }) => {
  const t = words(locale)
  const notes = sorted(await load())
  /** @param {string} label @returns {PageBlock} */
  const form = (label) => ({
    type: 'form',
    id: 'write',
    fields: [{ key: 'text', type: 'text', label, placeholder: t('hint'), required: true, maxLength: 2000, lines: 4 }],
    submit: { id: 'write', label: t('add'), primary: true },
  })
  if (view === 'note') {
    const note = notes.find(({ id }) => id === params.id)
    if (!note) return { blocks: [{ type: 'empty', icon: /** @type {const} */ ('file'), title: t('gone'), actions: [{ id: 'back', label: t('back'), open: { view: 'list' } }] }] }
    return {
      scope: [note.projectName ?? t('every')],
      blocks: [
        { type: 'heading', level: 1, text: note.title || t('untitled') },
        { type: 'code', language: 'markdown', code: clip(await textOf(note.id), 50_000) },
        form(t('more')),
      ],
    }
  }
  if (view !== 'list') return
  return {
    blocks: [
      form(t('newNote')),
      {
        type: 'list',
        id: 'notes',
        rows: notes.map((note) => ({
          id: note.id,
          title: note.title || t('untitled'),
          subtitle: [note.projectName ?? t('every'), note.excerpt].filter(Boolean).join(' · '),
          badges: [...(note.pinned ? [{ text: t('pinned') }] : []), ...(note.tasks[1] ? [{ text: t('tasks', { done: note.tasks[0], count: note.tasks[1] }) }] : [])],
          time: note.updatedAt,
          actions: [
            { id: 'open', label: t('open'), icon: /** @type {const} */ ('file'), open: { view: 'note', params: { id: note.id } } },
            { id: note.pinned ? 'unpin' : 'pin', label: t(note.pinned ? 'unpin' : 'pin') },
            { id: 'remove', label: t('remove'), icon: /** @type {const} */ ('trash'), destructive: true, confirm: t('removeAsk', { title: clip(note.title || t('untitled'), 100) }) },
          ],
        })),
        empty: { title: t('empty'), description: t('emptyNote') },
      },
    ],
  }
})
kettu.on('view.action', async ({ view, action, row, params, values, context, locale }) => {
  try {
    if (action === 'write') {
      const text = String(values?.text ?? '').trim()
      if (!text) throw new Problem('blank')
      if (view === 'note') await writeNote(params?.id, (before) => below(before, text))
      else await addNote(text, { project: context?.project?.projectKey ?? null, projectName: context?.project?.projectName ?? null })
      return { notice: words(locale)('saved') }
    }
    if (action === 'pin' || action === 'unpin') await setNote(row, { pinned: action === 'pin' })
    else if (action === 'remove') await removeNote(row)
    return {}
  } catch (error) {
    return { error: said(error, locale) }
  }
})

/** Adds to a text: right below a list when it goes on with one, else after an empty line. @param {string} before @param {string} more */
function below(before, more) {
  const start = before.trimEnd()
  if (!start) return more
  const item = /^\s*(?:[-*+]|\d{1,9}[.)])\s/
  return `${start}${item.test(start.slice(start.lastIndexOf('\n') + 1)) && item.test(more) ? '\n' : '\n\n'}${more}`
}

// ---- For agents

/** @typedef {{ session?: string | null }} Caller */
/** @param {Caller} caller @returns {Promise<Place>} */
async function placeOfCaller({ session }) {
  const info = session ? await kettu.call('sessions.get', session).catch(() => null) : null
  return { project: info?.projectKey ?? null, projectName: info?.projectName ?? null }
}

exports.list_notes = async (/** @type {{ query?: string, all_projects?: boolean }} */ { query = '', all_projects: all = false } = {}, /** @type {Caller} */ caller = {}) => {
  const { project } = await placeOfCaller(caller)
  const mine = near(await load(), all ? null : project)
  const found = query.trim() ? await search(query, mine) : sorted(mine)
  if (found.length === 0) return 'There are no such notes.'
  const lines = found.map(({ id, title, excerpt, tasks, projectName, updatedAt }) =>
    [`${id}: ${title || 'Untitled'}`, projectName ? `project ${projectName}` : 'every project', ...(tasks[1] ? [`${tasks[1] - tasks[0]} of ${tasks[1]} tasks open`] : []), `changed ${new Date(updatedAt).toISOString().slice(0, 10)}`].join('; ') + (excerpt ? `\n  ${excerpt}` : ''),
  )
  return clip(lines.join('\n'), 40_000)
}
exports.read_note = async (/** @type {{ id: string }} */ { id }) => (await textOf(find(await load(), id).id)) || '(The note is empty.)'
exports.write_note = async (/** @type {{ text: string, id?: string, replace?: boolean }} */ { text, id, replace = false }, /** @type {Caller} */ caller = {}) => {
  const given = String(text ?? '').trim()
  if (!given) throw new Problem('blank')
  if (!id) return `Wrote note ${(await addNote(given, await placeOfCaller(caller), true)).id}.`
  const { note } = await writeNote(id, (before) => (replace ? given : below(before, given)), { byAgent: true, replaces: replace })
  return `Changed note ${note.id}.`
}
