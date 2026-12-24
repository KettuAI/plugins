// @ts-check

// The prompts live here, in the plugin's storage, and each with a command is also a slash command of
// Kettu's, which fills it in and sends it as the user's own message. The page in `ui/` only shows
// them and says what the user did; every message of it is checked like any input.

/**
 * @typedef {object} Prompt
 * @property {string} id
 * @property {string} title Empty when the first line stands for it.
 * @property {string} text With a `{{name}}` or `{{name?}}` where something is filled in.
 * @property {string} command What follows the `/`; empty for none.
 * @property {string} refused Why Kettu does not take it as a command; empty when it does.
 * @property {string | null} project Null for a prompt of every project.
 * @property {string | null} projectName
 * @property {boolean} pinned
 * @property {number} createdAt
 * @property {number} updatedAt
 */
/** @typedef {{ project: string | null, projectName: string | null }} Place */

const LIMITS = { prompts: 300, text: 20_000, title: 120, command: 40, all: 900_000 }

const TEXT = {
  en: {
    untitled: 'New prompt', every: 'Every project', here: 'This project', others: 'Other projects', saved: 'Saved', add: 'Add', open: 'Open', back: 'All prompts', remove: 'Delete', removeAsk: 'Delete “{title}”?', pin: 'Keep at the top', unpin: 'No longer keep at the top', pinned: 'Pinned',
    text: 'New prompt', name: 'Name', command: 'Command', commandHint: 'Letters, digits and hyphens. You then call it with / and this name.', type: 'Type this in a message',
    empty: 'No prompts yet', emptyNote: 'Add one above, or choose Save as a prompt in the menu of a message.',
    gone: 'This prompt is no longer there', blank: 'There is no text to save.', full: 'There is room for {count} prompts. Delete some first.', room: 'Your prompts take up all the room there is. Delete some first.', long: 'A prompt holds {count} characters at most.',
    badCommand: 'A command is made of the letters a to z, digits and hyphens, and is at most {count} characters long.', taken: '“{title}” already has this command.', nothing: 'There are no prompts in this text.',
  },
  'zh-CN': {
    untitled: '新提示词', every: '所有项目', here: '当前项目', others: '其他项目', saved: '已保存', add: '添加', open: '打开', back: '全部提示词', remove: '删除', removeAsk: '删除「{title}」？', pin: '置顶', unpin: '取消置顶', pinned: '已置顶',
    text: '新提示词', name: '名称', command: '命令', commandHint: '用英文字母、数字和连字符。之后输入 / 加这个名字就能取用。', type: '在消息里输入',
    empty: '还没有提示词', emptyNote: '在上面添加一条，或在消息的菜单里选择「存为常用提示词」。',
    gone: '这条提示词已经不在了', blank: '没有可以保存的文字。', full: '最多保存 {count} 条提示词，请先删除一些。', room: '提示词已经占满了可用的空间，请先删除一些。', long: '一条提示词最多 {count} 个字符。',
    badCommand: '命令只能用英文字母、数字和连字符，最多 {count} 个字符。', taken: '「{title}」已经在用这个命令。', nothing: '这段文字里没有提示词。',
  },
}
/** @typedef {keyof typeof TEXT.en} Word */
/** @typedef {Record<string, string | number>} Values */
/** @param {string} locale @returns {(key: Word, values?: Values) => string} */
const words =
  (locale) =>
  (key, values = {}) =>
    (locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))

/** What goes wrong in a way that can be said in the user's language. */
class Problem extends Error {
  /** @param {Word} key @param {Values} [values] */
  constructor(key, values = {}) {
    super(words('en')(key, values))
    this.key = key
    this.values = values
  }
}
/** @param {unknown} error @param {string} locale */
const said = (error, locale) => clip(error instanceof Problem ? words(locale)(error.key, error.values) : String(/** @type {any} */ (error)?.message ?? error), 280)
/** @param {string} text @param {number} max */
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

// ---- What a prompt says

const HOLE = /\{\{\s*([A-Za-z][A-Za-z0-9_-]{0,31})(\?)?\s*\}\}/g
/** The name for everything that was typed after the command. */
const REST = 'arguments'

/** What a prompt asks for: those it needs first, since what is typed is filled in in this order. @param {string} text */
function holes(text) {
  /** @type {Map<string, boolean>} */
  const found = new Map()
  for (const [, name = '', optional] of text.matchAll(HOLE)) if (name !== REST) found.set(name, (found.get(name) ?? false) || !optional)
  const all = [...found].map(([name, required]) => ({ name, required }))
  return [...all.filter(({ required }) => required), ...all.filter(({ required }) => !required)]
}
/** @param {Pick<Prompt, 'title' | 'text'>} prompt */
const titleOf = ({ title, text }) => title || clip((text.split('\n').find((line) => line.trim()) ?? '').replace(/^[\s#>*-]+/, '').trim(), LIMITS.title)
/** @param {Prompt} prompt */
const lineOf = ({ title, text }) => clip((title ? text : text.trim().split('\n').slice(1).join('\n')).replace(/\s+/g, ' ').trim(), 160)
/** How it is called: `/review <file> [focus]`. @param {Prompt} prompt */
const usage = ({ command, refused, text }) => (command && !refused ? [`/${command}`, ...holes(text).map(({ name, required }) => (required ? `<${name}>` : `[${name}]`))].join(' ') : '')

/** The file of a prompt's command, as Kettu reads one. @param {Prompt} prompt */
function fileOf(prompt) {
  const asked = holes(prompt.text)
  const about = [prompt.projectName, titleOf(prompt)].filter(Boolean).join(' · ')
  return [
    '---',
    // Some characters end a line for one reader and not for another.
    `description: ${JSON.stringify(about.replace(/[\p{Cc}\u2028\u2029]+/gu, ' '))}`,
    ...(asked.length ? ['arguments:', ...asked.flatMap(({ name, required }) => [`  - name: ${name}`, ...(required ? [] : ['    required: false'])])] : []),
    '---',
    prompt.text.replace(HOLE, (_all, name) => `{{${name}}}`).trim(),
    // Kettu drops what is typed after a command that asks for nothing.
    ...(prompt.text.match(HOLE) ? [] : ['', `{{${REST}}}`]),
    '',
  ].join('\n')
}

/** Takes what was typed apart as Kettu does: words or quoted parts, and the last takes the rest. @param {string} typed @param {number} count */
function split(typed, count) {
  const parts = []
  let rest = typed.trim()
  while (parts.length < count - 1 && rest) {
    const [whole = '', double, single, word] = /^(?:"([^"]*)"|'([^']*)'|(\S+))\s*/.exec(rest) ?? []
    parts.push(double ?? single ?? word ?? '')
    rest = rest.slice(whole.length)
  }
  return rest ? [...parts, rest] : parts
}
/** The text with what was typed in it. A part that is needed and was not given stays to be seen. @param {Prompt} prompt @param {string} typed */
function filled({ text }, typed) {
  const asked = holes(text)
  const given = split(typed, asked.length)
  const values = new Map([[REST, typed.trim()], ...asked.map(({ name }, index) => /** @type {[string, string]} */ ([name, given[index] ?? '']))])
  const out = text.replace(HOLE, (_all, name, optional) => values.get(name) || (optional || name === REST ? '' : `{{${name}}}`)).trim()
  return typed.trim() && !text.match(HOLE) ? `${out}\n\n${typed.trim()}` : out
}

// ---- Keeping them

/** This script alone writes them, so once read the list is kept here. @type {Promise<Prompt[]> | null} */
let loading = null
function load() {
  loading ??= kettu.call('storage.get', 'prompts').then(
    (list) => /** @type {Prompt[]} */ (/** @type {unknown} */ (list ?? [])),
    (error) => {
      loading = null
      throw error
    },
  )
  return loading
}
/** Changes happen one after another: each sees what the one before it left. @type {Promise<unknown>} */
let last = Promise.resolve()
/** @template T @param {(prompts: Prompt[]) => Promise<T>} change @returns {Promise<T>} */
function inTurn(change) {
  const done = last.then(load).then(change)
  last = done.catch(() => {})
  return done
}
/** @param {Prompt[]} next */
function fits(next) {
  if (JSON.stringify(next).length > LIMITS.all) throw new Problem('room')
  return next
}
/** @param {Prompt[]} next */
async function keep(next) {
  await kettu.call('storage.set', 'prompts', next)
  loading = Promise.resolve(next)
  // Not waited for: pages that show it are none of the change.
  show().catch(() => {})
}
/** @param {readonly Prompt[]} prompts @param {unknown} id */
function find(prompts, id) {
  const prompt = prompts.find((one) => one.id === id)
  if (!prompt) throw new Problem('gone')
  return prompt
}

/** @param {string} name */
const forget = (name) => kettu.call('extensions.remove', { kind: 'command', name })
/** Has Kettu offer the prompt under its command, in place of what it offered `before`. @param {Prompt | null} before @param {Prompt} next */
async function offer(before, next) {
  const had = before?.command && !before.refused ? before.command : ''
  if (had && had !== next.command) await forget(had)
  const file = next.command && next.text.trim() ? fileOf(next) : ''
  if (before && file && had === next.command && file === fileOf(before)) return
  next.refused = ''
  if (!file) {
    if (had && had === next.command) await forget(had)
    return
  }
  try {
    await kettu.call('extensions.addCommand', { name: next.command, text: file })
  } catch (error) {
    // Such as a text that has a command run for its output, which an agent would do without asking.
    const why = String(/** @type {any} */ (error)?.message ?? error)
    next.refused = clip(why.replace(/^Kettu does not take [^:]*: /, '').replace(/\. The user can add it themselves$/, ''), 280)
    if (had && had === next.command) await forget(had)
  }
}

/** @param {unknown} given */
function commandOf(given) {
  const command = String(given ?? '').trim().replace(/^\/+/, '').toLowerCase().replace(/[\s_]+/g, '-')
  if (command && !(command.length <= LIMITS.command && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(command))) throw new Problem('badCommand', { count: LIMITS.command })
  return command
}
/** @typedef {{ title?: unknown, text?: unknown, command?: unknown, pinned?: unknown, place?: Place }} Fields */
/** The prompt with the fields that are given. @param {readonly Prompt[]} prompts @param {Prompt} prompt @param {Fields} fields @returns {Prompt} */
function changed(prompts, prompt, { title, text, command, pinned, place }) {
  const next = { ...prompt, ...place }
  if (title !== undefined) next.title = clip(String(title).replace(/\s+/g, ' ').trim(), LIMITS.title)
  if (text !== undefined) next.text = String(text).replace(/\r\n?/g, '\n')
  if (typeof pinned === 'boolean') next.pinned = pinned
  if (command !== undefined) next.command = commandOf(command)
  if (next.text.length > LIMITS.text) throw new Problem('long', { count: LIMITS.text.toLocaleString('en') })
  const other = next.command ? prompts.find((one) => one.id !== next.id && one.command === next.command) : undefined
  if (other) throw new Problem('taken', { title: clip(titleOf(other), 60) })
  return next
}
/** @param {Fields} fields */
const addPrompt = (fields) =>
  inTurn(async (prompts) => {
    if (prompts.length >= LIMITS.prompts) throw new Problem('full', { count: LIMITS.prompts })
    const now = Date.now()
    const id = await kettu.call('random.bytes', 6)
    const next = changed(prompts, { id, title: '', text: '', command: '', refused: '', project: null, projectName: null, pinned: false, createdAt: now, updatedAt: now }, fields)
    if (!next.text.trim()) throw new Problem('blank')
    const all = fits([...prompts, next])
    await offer(null, next)
    await keep(all)
    return next
  })
/** @param {unknown} id @param {Fields} fields */
const setPrompt = (id, fields) =>
  inTurn(async (prompts) => {
    const before = find(prompts, id)
    const next = changed(prompts, before, fields)
    if (next.text !== before.text || next.title !== before.title) next.updatedAt = Date.now()
    const all = fits(prompts.map((one) => (one === before ? next : one)))
    await offer(before, next)
    await keep(all)
    return next
  })

/** What was deleted while the plugin runs, to be brought back. @type {Map<string, Prompt>} */
const removed = new Map()
/** @param {unknown} id */
const removePrompt = (id) =>
  inTurn(async (prompts) => {
    const prompt = find(prompts, id)
    removed.set(prompt.id, prompt)
    if (removed.size > 20) removed.delete(/** @type {string} */ (removed.keys().next().value))
    if (prompt.command && !prompt.refused) await forget(prompt.command)
    await keep(prompts.filter((one) => one !== prompt))
    return prompt
  })
/** @param {string} id */
const restore = (id) =>
  inTurn(async (prompts) => {
    const gone = removed.get(id)
    if (!gone) throw new Problem('gone')
    const back = prompts.some(({ command }) => command && command === gone.command) ? { ...gone, command: '', refused: '' } : { ...gone }
    await offer(null, back)
    await keep([...prompts, back])
    removed.delete(id)
  })

/** Adds what was taken from another computer or a colleague, and says how much of it was new. @param {unknown} given */
async function bring(given) {
  const list = (Array.isArray(given) ? given : []).filter((one) => typeof one?.text === 'string' && one.text.trim()).slice(0, LIMITS.prompts)
  if (list.length === 0) throw new Problem('nothing')
  const known = await projects()
  let added = 0
  for (const { title = '', text, command = '', project } of list) {
    const place = known.find(({ name }) => name === project)
    if ((await load()).some((one) => one.text.trim() === text.trim() && one.project === (place?.key ?? null))) continue
    const fields = { title, text, place: { project: place?.key ?? null, projectName: place?.name ?? null } }
    // One whose command another prompt has, or that is none, comes without it rather than not at all.
    await addPrompt({ ...fields, command }).catch((error) => {
      if (error instanceof Problem && (error.key === 'taken' || error.key === 'badCommand')) return addPrompt(fields)
      throw error
    })
    added += 1
  }
  return { added, same: list.length - added }
}

/** Pinned ones first, then by name. @param {readonly Prompt[]} prompts */
const sorted = (prompts) => [...prompts].sort((a, b) => Number(b.pinned) - Number(a.pinned) || titleOf(a).localeCompare(titleOf(b)))
/** Those with all of the words, the ones with them in the name first. @param {string} query @param {readonly Prompt[]} prompts */
function search(query, prompts) {
  const wanted = query.toLowerCase().split(/\s+/).filter(Boolean)
  const has = (/** @type {string} */ text) => wanted.every((word) => text.toLowerCase().includes(word))
  const inName = (/** @type {Prompt} */ prompt) => has(`${titleOf(prompt)} ${prompt.command}`)
  const found = sorted(prompts).filter((prompt) => inName(prompt) || has(`${prompt.title} ${prompt.command} ${prompt.text} ${prompt.projectName ?? ''}`))
  return [...found.filter(inName), ...found.filter((prompt) => !inName(prompt))]
}

/** What Kettu offers is what is kept here, also when one of the two was lost in between. */
async function settle() {
  await inTurn(async (prompts) => {
    const offered = new Set((await kettu.call('extensions.list', { kind: 'command' })).map(({ name }) => name))
    const wanted = prompts.filter(({ command, refused, text }) => command && !refused && text.trim())
    for (const name of offered) if (!wanted.some(({ command }) => command === name)) await forget(name)
    for (const prompt of wanted) if (!offered.has(prompt.command)) await kettu.call('extensions.addCommand', { name: prompt.command, text: fileOf(prompt) })
  })
}
settle().catch((error) => console.warn(`The commands could not be compared: ${error?.message ?? error}`))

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
async function state() {
  const known = await projects()
  // Read last: a page that was told of a new prompt must not hear of a list without it after that.
  const prompts = sorted(await load())
  return { type: 'state', prompts: prompts.map((prompt) => ({ ...prompt, name: titleOf(prompt), line: lineOf(prompt), holes: holes(prompt.text) })), projects: known }
}
/** Tells every page how the prompts stand now. */
async function show() {
  // Nothing more is read while no page is open.
  if ((await kettu.call('ui.postMessage', { type: 'ping' }, { view: 'prompts' })) > 0) await kettu.call('ui.postMessage', await state(), { view: 'prompts' })
  await kettu.call('views.refresh', { view: 'list' })
  await kettu.call('views.refresh', { view: 'prompt' })
}

kettu.on('ui.message', async ({ view, frame, message, context, locale }) => {
  if (view !== 'prompts' || typeof message !== 'object' || message === null) return
  const ask = /** @type {Record<string, any>} */ (message)
  const answer = (/** @type {unknown} */ value) => kettu.call('ui.postMessage', value, { frame })
  /** @returns {Promise<Fields>} */
  const fields = async () => {
    const { title, text, command, pinned, project } = ask.fields ?? {}
    return { title, text, command, pinned, ...(project === undefined ? {} : { place: await placeOf(project) }) }
  }
  try {
    switch (ask.type) {
      case 'open':
        await answer({ ...(await state()), front: context?.project?.projectKey ?? null })
        break
      case 'add': {
        const { id, command } = await addPrompt(await fields())
        await answer({ type: 'added', key: ask.key, id, command })
        break
      }
      case 'save': {
        const { command } = await setPrompt(ask.id, await fields())
        await answer({ type: 'saved', key: ask.key, command })
        break
      }
      case 'remove': {
        const prompt = await removePrompt(ask.id)
        await answer({ type: 'removed', id: prompt.id, title: titleOf(prompt) })
        break
      }
      case 'restore':
        await restore(String(ask.id))
        break
      case 'bring':
        await answer({ type: 'brought', ...(await bring(ask.prompts)) })
        break
    }
  } catch (error) {
    const about = error instanceof Problem ? error.key : ''
    await answer({ type: 'error', key: ask.key ?? null, text: said(error, locale), about: about === 'taken' || about === 'badCommand' ? 'command' : about })
  }
})

// ---- From the composer, a message and Search

/** The prompt a draft names, with what else it says for it: a command and what follows, or only its name. @param {string} draft @param {readonly Prompt[]} prompts */
function named(draft, prompts) {
  const [, command, rest = ''] = /^\/(?:prompts:)?([a-z0-9-]+)(?:#\S+)?(?:\s+([\s\S]*))?$/i.exec(draft) ?? []
  const called = command ? prompts.find((one) => one.command === command.toLowerCase()) : undefined
  if (called) return { prompt: called, rest }
  const name = draft.toLowerCase()
  const same = prompts.filter((one) => one.command === name || titleOf(one).toLowerCase() === name)
  return same.length === 1 && same[0] ? { prompt: same[0], rest: '' } : null
}

/** @param {Record<string, string>} [params] */
const page = (params) => ({ open: { view: 'prompts', ...(params ? { params } : {}) } })

kettu.on('slot.run', async ({ slot, id, item, text = '', session, locale }) => {
  if (slot === 'search.source') return page({ prompt: String(item) })
  const place = { project: session?.projectKey ?? null, projectName: session?.projectName ?? null }
  try {
    if (id === 'save') {
      const prompt = await addPrompt({ text: text.trim(), place })
      return page({ prompt: prompt.id })
    }
    if (id !== 'insert') return
    const all = await load()
    const draft = text.trim()
    // Of two with one name, the one of this project is meant.
    const found = draft && (named(draft, all.filter(({ project }) => project === place.project)) ?? named(draft, all))
    if (found) return { replace: filled(found.prompt, found.rest) }
    const query = draft.length <= 60 && !draft.includes('\n') ? draft.replace(/^\//, '') : ''
    return page(query && search(query, all).length ? { query } : undefined)
  } catch (error) {
    return { error: said(error, locale) }
  }
})
kettu.on('slot.search', async ({ query, locale }) =>
  (query.trim().length < 2 ? [] : search(query, await load())).slice(0, 20).map((prompt) => ({
    id: prompt.id,
    title: titleOf(prompt) || words(locale)('untitled'),
    subtitle: [usage(prompt), prompt.projectName, lineOf(prompt)].filter(Boolean).join(' · '),
    icon: /** @type {const} */ ('sparkles'),
    ...page({ prompt: prompt.id }),
  })),
)
kettu.on('action.run', ({ action }) => page(action === 'new' ? { new: 'yes' } : undefined))

// ---- `@` in a message

kettu.on('mention.search', async ({ query, locale }) => {
  const found = search(query, await load()).slice(0, 20)
  // The word in the message is the command, or the title with a part of the id where two have the same.
  const word = (/** @type {Prompt} */ prompt) => prompt.command || titleOf(prompt).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 34).replace(/-$/, '')
  return {
    items: found.map((prompt) => {
      const same = found.some((other) => other !== prompt && word(other) === word(prompt))
      const own = word(prompt)
      return {
        id: prompt.id,
        ...(own ? { word: same ? `${own}-${prompt.id.slice(0, 4)}` : own } : {}),
        title: titleOf(prompt) || words(locale)('untitled'),
        subtitle: lineOf(prompt),
        end: clip(prompt.projectName ?? words(locale)('every'), 40),
        icon: /** @type {const} */ ('sparkles'),
      }
    }),
  }
})
kettu.on('mention.content', async ({ item, locale }) => {
  const prompt = find(await load(), item)
  const most = 15_000
  const cut = prompt.text.length > most ? `, its first ${most} of ${prompt.text.length} characters` : ''
  const open = prompt.text.match(HOLE) ? ' What stands in {{ }} is for you to take from the rest of the message; leave out what it does not say.' : ''
  return {
    title: titleOf(prompt) || words(locale)('untitled'),
    text: `A prompt the user keeps and has chosen for this message${cut}. Do what it says, together with the rest of the message.${open}\n\n${prompt.text.slice(0, most)}`,
  }
})

// ---- The list, where the prompts' page cannot be shown

kettu.on('view.data', async ({ view, params, context, locale }) => {
  const t = words(locale)
  const prompts = sorted(await load())
  if (view === 'prompt') {
    const prompt = prompts.find(({ id }) => id === params.id)
    if (!prompt) return { blocks: [{ type: 'empty', icon: /** @type {const} */ ('sparkles'), title: t('gone'), actions: [{ id: 'back', label: t('back'), open: { view: 'list' } }] }] }
    const call = usage(prompt)
    return {
      scope: [prompt.projectName ?? t('every')],
      blocks: [
        { type: 'heading', level: 1, text: titleOf(prompt) || t('untitled') },
        ...(call ? [/** @type {const} */ ({ type: 'fields', items: [{ label: t('type'), value: call, mono: true }] })] : []),
        { type: 'code', language: 'markdown', code: prompt.text },
      ],
    }
  }
  if (view !== 'list') return
  const front = context?.project?.projectKey ?? null
  const groups = [...(front ? [{ id: 'here', title: t('here') }] : []), { id: 'every', title: t('every') }, { id: 'others', title: t('others') }]
  return {
    blocks: [
      {
        type: 'form',
        id: 'write',
        fields: [
          { key: 'text', type: 'text', label: t('text'), required: true, maxLength: 2000, lines: 4 },
          { key: 'title', type: 'text', label: t('name'), maxLength: LIMITS.title },
          { key: 'command', type: 'text', label: t('command'), description: t('commandHint'), maxLength: LIMITS.command },
        ],
        submit: { id: 'write', label: t('add'), primary: true },
      },
      {
        type: 'list',
        id: 'prompts',
        groups,
        rows: prompts.map((prompt) => ({
          id: prompt.id,
          group: prompt.project === null ? 'every' : prompt.project === front ? 'here' : 'others',
          title: titleOf(prompt) || t('untitled'),
          subtitle: [usage(prompt), prompt.project === front ? null : prompt.projectName, lineOf(prompt)].filter(Boolean).join(' · '),
          badges: prompt.pinned ? [{ text: t('pinned') }] : [],
          actions: [
            { id: 'open', label: t('open'), icon: /** @type {const} */ ('sparkles'), open: { view: 'prompt', params: { id: prompt.id } } },
            { id: prompt.pinned ? 'unpin' : 'pin', label: t(prompt.pinned ? 'unpin' : 'pin') },
            { id: 'remove', label: t('remove'), icon: /** @type {const} */ ('trash'), destructive: true, confirm: t('removeAsk', { title: clip(titleOf(prompt) || t('untitled'), 100) }) },
          ],
        })),
        empty: { title: t('empty'), description: t('emptyNote') },
      },
    ],
  }
})
kettu.on('view.action', async ({ action, row, values, context, locale }) => {
  try {
    if (action === 'write') {
      await addPrompt({ text: values?.text, title: values?.title, command: values?.command, place: { project: context?.project?.projectKey ?? null, projectName: context?.project?.projectName ?? null } })
      return { notice: words(locale)('saved') }
    }
    if (action === 'pin' || action === 'unpin') await setPrompt(row, { pinned: action === 'pin' })
    else if (action === 'remove') await removePrompt(row)
    return {}
  } catch (error) {
    return { error: said(error, locale) }
  }
})
