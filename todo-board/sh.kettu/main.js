// @ts-check

// The board's cards live here, in the plugin's storage: one entry for each card and one for their
// order. The page in `ui/` only shows them and says what the user did; every message of it is
// checked like any input.

/** @typedef {'backlog' | 'todo' | 'doing' | 'review' | 'done'} Column */
/**
 * @typedef {object} Card
 * @property {string} id
 * @property {Column} column
 * @property {string} title
 * @property {string} body
 * @property {'none' | 'low' | 'medium' | 'high'} priority
 * @property {string[]} labels
 * @property {string | null} project
 * @property {string | null} projectName
 * @property {string | null} agent The agent it was handed to last.
 * @property {string | null} session The session that works on it.
 * @property {number} createdAt
 * @property {number} updatedAt
 * @property {boolean} byAgent An agent added it.
 */
/** @typedef {import('../../types/index.d.ts').PageBlock} PageBlock */
/** @typedef {import('../../types/index.d.ts').SessionInfo} SessionInfo */

/** @type {Column[]} */
const COLUMNS = ['backlog', 'todo', 'doing', 'review', 'done']
const PRIORITIES = ['none', 'low', 'medium', 'high']
const LIMITS = { cards: 1000, title: 200, body: 20_000, labels: 10, label: 40 }

/** @type {Record<'en' | 'zh-CN', Record<string, string>>} */
const TEXT = {
  en: {
    backlog: 'Backlog',
    todo: 'To do',
    doing: 'In progress',
    review: 'In review',
    done: 'Done',
    added: 'Added to your to-do board',
    addedSession: 'The session is on your to-do board',
    isThere: 'This session is on your board already',
    newCard: 'New card',
    title: 'What is to be done?',
    column: 'Column',
    add: 'Add',
    move: 'Move to {column}',
    start: 'Hand to an agent',
    open: 'Open the session',
    remove: 'Delete',
    removeAsk: 'Delete “{title}”?',
    empty: 'Nothing on the board',
    emptyNote: 'Add a card above, or select text in a conversation and choose Add to to-do.',
    started: 'Started “{title}”',
  },
  'zh-CN': {
    backlog: '待规划',
    todo: '待办',
    doing: '进行中',
    review: '审核中',
    done: '已完成',
    added: '已加入待办看板',
    addedSession: '会话已加入待办看板',
    isThere: '这个会话已经在看板上了',
    newCard: '新建卡片',
    title: '要做什么？',
    column: '放到',
    add: '添加',
    move: '移到{column}',
    start: '交给智能体',
    open: '打开会话',
    remove: '删除',
    removeAsk: '删除「{title}」？',
    empty: '看板上还没有卡片',
    emptyNote: '在上面添加卡片，或在对话里选中文字后点「加入待办」。',
    started: '已开始处理「{title}」',
  },
}

/** @param {string} locale */
const words = (locale) => {
  const table = locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en
  return (/** @type {string} */ key, /** @type {Record<string, string>} */ values = {}) =>
    table[key].replace(/\{(\w+)\}/g, (_all, name) => values[name] ?? '')
}

/** @param {any} error */
const message = (error) => String(error?.message ?? error)

const NO_CARD = 'There is no such card any more'
const NO_TITLE = 'A card needs a title'
const FULL = `The board holds ${LIMITS.cards} cards at most. Delete some that are done.`
const AT_WORK = 'An agent works on this card already'
const PROJECT_GONE = 'The project of this card is no longer in Kettu. Choose another one for it, or none.'

/** What the board says of an error in Chinese; agents read the English. @type {Record<string, string>} */
const IN_CHINESE = {
  [NO_CARD]: '这张卡片已经不在了',
  [NO_TITLE]: '卡片需要一个标题',
  [FULL]: `看板最多放 ${LIMITS.cards} 张卡片，请先删除一些已完成的。`,
  [AT_WORK]: '已经有智能体在做这张卡片',
  [PROJECT_GONE]: '这张卡片的项目已不在 Kettu 里，请换一个项目，或者不选项目。',
}
/** @param {any} error @param {string} locale */
const said = (error, locale) => (locale === 'zh-CN' && IN_CHINESE[message(error)]) || message(error)
/** @param {string} text @param {number} max */
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
/** @param {unknown} value @param {number} max */
const textOf = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
/** @param {unknown} value @returns {string[]} */
const labelsOf = (value) => {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，]/) : []
  return [...new Set(list.map((item) => textOf(item, LIMITS.label)).filter(Boolean))].slice(0, LIMITS.labels)
}

// The cards, in their order. This script is the only one that writes them, so once read they are
// kept here, and what is stored follows.
/** @type {Promise<Card[]> | null} */
let loading = null
function load() {
  loading ??= (async () => {
    const order = /** @type {string[]} */ (/** @type {any} */ (await kettu.call('storage.get', 'order')) ?? [])
    const cards = []
    for (let index = 0; index < order.length; index += 50) {
      const part = await Promise.all(order.slice(index, index + 50).map((id) => kettu.call('storage.get', `card:${id}`)))
      for (const card of part) if (card) cards.push(/** @type {Card} */ (/** @type {any} */ (card)))
    }
    return cards
  })().catch((error) => {
    loading = null
    throw error
  })
  return loading
}

/** Stores the order and the card that changed, and shows it wherever the board is open. @param {Card[]} cards @param {Card} [changed] */
async function save(cards, changed) {
  if (changed) await kettu.call('storage.set', `card:${changed.id}`, changed)
  await kettu.call(
    'storage.set',
    'order',
    cards.map(({ id }) => id),
  )
  await show()
}

/** Tells the open boards how the cards stand now, and the sidebar how many wait for a review. */
async function show() {
  const cards = await load()
  const waiting = cards.filter(({ column }) => column === 'review').length
  await kettu.call('ui.setBadge', 'board', waiting || null)
  // Nothing else is read while no board is open to show it.
  const open = await kettu.call('ui.postMessage', { type: 'ping' }, { view: 'board' })
  if (open > 0) await kettu.call('ui.postMessage', await state(), { view: 'board' })
  await kettu.call('views.refresh', { view: 'cards' })
}

/** @param {Card[]} cards @param {string} id */
function find(cards, id) {
  const card = cards.find((entry) => entry.id === id)
  if (!card) throw new Error(NO_CARD)
  return card
}

/** @param {Partial<Card>} fields @returns {Promise<Card>} */
async function addCard(fields) {
  const cards = await load()
  const title = textOf(fields.title, LIMITS.title)
  if (!title) throw new Error(NO_TITLE)
  if (cards.length >= LIMITS.cards) throw new Error(FULL)
  const now = Date.now()
  /** @type {Card} */
  const card = {
    id: await kettu.call('random.bytes', 6),
    column: fields.column && COLUMNS.includes(fields.column) ? fields.column : 'todo',
    title,
    body: textOf(fields.body, LIMITS.body),
    priority: fields.priority && PRIORITIES.includes(fields.priority) ? fields.priority : 'none',
    labels: labelsOf(fields.labels),
    project: fields.project ?? null,
    projectName: fields.projectName ?? null,
    agent: fields.agent ?? null,
    session: fields.session ?? null,
    createdAt: now,
    updatedAt: now,
    byAgent: fields.byAgent === true,
  }
  cards.push(card)
  await save(cards, card)
  return card
}

/** @param {string} id @param {Record<string, unknown>} fields */
async function changeCard(id, fields) {
  const cards = await load()
  const card = find(cards, id)
  if (fields.title !== undefined) card.title = textOf(fields.title, LIMITS.title) || card.title
  if (fields.body !== undefined) card.body = textOf(fields.body, LIMITS.body)
  if (fields.labels !== undefined) card.labels = labelsOf(fields.labels)
  if (PRIORITIES.includes(String(fields.priority))) card.priority = /** @type {Card['priority']} */ (fields.priority)
  if (fields.agent !== undefined) card.agent = textOf(fields.agent, 100) || null
  if (fields.project !== undefined) {
    const project = (await projects()).find(({ key }) => key === fields.project)
    card.project = project?.key ?? null
    card.projectName = project?.name ?? null
  }
  card.updatedAt = Date.now()
  const { column } = fields
  if (COLUMNS.includes(/** @type {Column} */ (column)) && column !== card.column) {
    return moveCard(id, /** @type {Column} */ (column), null)
  }
  await save(cards, card)
  return card
}

/** Puts a card into a column, before another one or at its end. @param {string} id @param {Column} column @param {string | null} before */
async function moveCard(id, column, before) {
  const cards = await load()
  const card = find(cards, id)
  if (before === id) return card
  cards.splice(cards.indexOf(card), 1)
  const place = before === null ? -1 : cards.findIndex((entry) => entry.id === before && entry.column === column)
  if (place < 0) cards.push(card)
  else cards.splice(place, 0, card)
  if (card.column !== column) card.updatedAt = Date.now()
  card.column = column
  await save(cards, card)
  return card
}

/** @param {string[]} ids */
async function removeCards(ids) {
  const cards = await load()
  for (const id of ids) {
    const index = cards.findIndex((card) => card.id === id)
    if (index < 0) continue
    cards.splice(index, 1)
    await kettu.call('storage.delete', `card:${id}`)
  }
  await save(cards)
}

/** Where a project is on this computer, which starting a session in it asks for. @param {string} key */
async function folderOf(key) {
  const { projects: all } = await kettu.call('workspace.projects')
  const project = all.find(({ projectKey, missing }) => projectKey === key && !missing)
  if (!project?.projectPath) throw new Error(PROJECT_GONE)
  return project.projectPath
}

/** Starts a session with the card's text. @param {string} id @param {string} [agent] */
async function startCard(id, agent) {
  const cards = await load()
  const card = find(cards, id)
  const running = card.session ? await sessionOf(card.session) : null
  if (running && ['starting', 'running', 'awaiting_permission'].includes(running.state)) {
    throw new Error(AT_WORK)
  }
  const folder = card.project ? await folderOf(card.project) : null
  const session = await kettu.call('sessions.start', {
    prompt: card.body ? `${card.title}\n\n${card.body}` : card.title,
    title: clip(card.title, 100),
    ...(folder ? { project: folder } : {}),
    ...(agent ? { agent } : {}),
  })
  card.session = session.id
  card.agent = session.agent
  card.updatedAt = Date.now()
  if (await follows()) await moveCard(id, 'doing', null)
  else await save(cards, card)
  return card
}

/** A session, or null for one that is gone. @param {string} id */
async function sessionOf(id) {
  try {
    return await kettu.call('sessions.get', id)
  } catch {
    return null
  }
}

const follows = async () => (await kettu.call('settings.get', 'follow')) !== false

// What the page is told

const projects = async () =>
  (await kettu.call('workspace.projects')).projects
    .filter((project) => project.projectKey !== null && !project.missing && !project.archived)
    .map((project) => ({ key: String(project.projectKey), name: project.projectName ?? String(project.projectKey) }))

const agents = async () =>
  (await kettu.call('workspace.agents')).agents
    .filter((agent) => agent.state === 'ready')
    .map((agent) => ({ id: agent.id, name: agent.name, default: agent.default }))

/** How the sessions of the cards stand, by their ids. @param {Card[]} cards */
async function sessionsOf(cards) {
  const wanted = new Set(cards.map((card) => card.session).filter((id) => id !== null))
  /** @type {Record<string, { state: string, title: string | null, pulls: { number: number, state: string | null }[] }>} */
  const found = {}
  if (wanted.size === 0) return found
  const { sessions } = await kettu.call('sessions.list', { limit: 200, includeArchived: true })
  const known = new Map(sessions.map((session) => [session.id, session]))
  for (const id of wanted) {
    const session = known.get(id) ?? (await sessionOf(id))
    if (session) found[id] = standing(session)
  }
  return found
}

/** @param {SessionInfo} session */
function standing(session) {
  const state =
    session.attention === 'permission' || session.state === 'awaiting_permission'
      ? 'waiting'
      : session.state === 'running' || session.state === 'starting'
        ? 'running'
        : session.attention === 'error' || session.state === 'failed' || ['failed', 'limit'].includes(session.lastTurn?.outcome ?? '')
          ? 'failed'
          : 'idle'
  return {
    state,
    title: session.title,
    pulls: session.pullRequests.slice(0, 3).map(({ number, state: pull }) => ({ number, state: pull })),
  }
}

/** All the page shows. A long text stays here until its card is opened. */
async function state() {
  const cards = await load()
  const [projectList, agentList, sessions] = await Promise.all([projects(), agents(), sessionsOf(cards)])
  return {
    type: 'state',
    cards: cards.map(({ body, ...card }) => ({ ...card, excerpt: clip(body.replace(/\s+/g, ' '), 160) })),
    projects: projectList,
    agents: agentList,
    sessions,
  }
}

kettu.on('ui.message', async ({ view, frame, message: asked, context, locale }) => {
  if (view !== 'board' || typeof asked !== 'object' || asked === null) return
  const ask = /** @type {Record<string, any>} */ (asked)
  const answer = (/** @type {unknown} */ value) => kettu.call('ui.postMessage', value, { frame })
  const id = String(ask.id ?? '')
  try {
    switch (ask.type) {
      case 'open':
        await answer({ ...(await state()), front: context?.project?.projectKey ?? null })
        break
      case 'read':
        await answer({ type: 'card', card: find(await load(), id) })
        break
      case 'add': {
        const project = (await projects()).find(({ key }) => key === ask.fields?.project)
        const card = await addCard({ ...ask.fields, project: project?.key, projectName: project?.name, session: null, byAgent: false })
        if (ask.start) await startCard(card.id, textOf(ask.fields?.agent, 100))
        break
      }
      case 'change':
        await changeCard(id, ask.fields ?? {})
        if (ask.start) await startCard(id, textOf(ask.fields?.agent, 100))
        break
      case 'move':
        if (COLUMNS.includes(ask.column)) await moveCard(id, ask.column, typeof ask.before === 'string' ? ask.before : null)
        break
      case 'remove':
        await removeCards([id])
        break
      case 'clear':
        await removeCards((await load()).filter(({ column }) => column === 'done').map((card) => card.id))
        break
      case 'session': {
        const { session } = find(await load(), id)
        if (session) await kettu.call('ui.focusSession', session)
        break
      }
    }
  } catch (error) {
    await answer({ type: 'error', text: clip(said(error, locale), 300) })
    // The page may have shown a change that did not happen.
    await answer(await state())
  }
})

// What happens in the sessions

/** @param {SessionInfo} session */
async function cardOf(session) {
  return (await load()).find((card) => card.session === session.id)
}

kettu.on('session.turnEnded', async ({ session, outcome }) => {
  const card = await cardOf(session)
  if (!card) return
  if (outcome === 'end_turn' && card.column === 'doing' && (await follows())) await moveCard(card.id, 'review', null)
  else await show()
})
for (const event of /** @type {const} */ (['session.started', 'session.needsUser', 'session.pullRequestChanged'])) {
  kettu.on(event, async ({ session }) => {
    if (await cardOf(session)) await show()
  })
}

// From a conversation

kettu.on('slot.run', async ({ id, in: menu, text = '', session, locale }) => {
  const t = words(locale)
  const place = { project: session?.projectKey ?? null, projectName: session?.projectName ?? null }
  try {
    if (id === 'menu' && menu === 'session' && session) {
      if (await cardOf(session)) return { notice: t('isThere') }
      const state = standing(session).state
      await addCard({
        title: session.title || t('newCard'),
        column: state === 'idle' ? 'review' : 'doing',
        session: session.id,
        agent: session.agent,
        ...place,
      })
      return { notice: t('addedSession') }
    }
    const whole = text.trim()
    const first = whole.split('\n').find((line) => !/^\s*(```|$)/.test(line)) ?? ''
    // A title is plain words: without the marks of Markdown, and with a link's text alone.
    const title = clip(first.replace(/^[#>*\-\s]+/, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/`|\*\*/g, '').trim(), 120)
    await addCard({ title, body: whole === title ? '' : whole, ...place })
    return { notice: t('added') }
  } catch (error) {
    return { error: clip(said(error, locale), 200) }
  }
})

kettu.on('action.run', ({ action }) => ({ open: { view: 'board', ...(action === 'new' ? { params: { new: 'yes' } } : {}) } }))

// The list, where the board's page cannot be shown

kettu.on('view.data', async ({ locale }) => {
  const t = words(locale)
  const cards = await load()
  const sessions = await sessionsOf(cards)
  /** @type {PageBlock[]} */
  const blocks = [
    {
      type: 'form',
      id: 'new',
      fields: [
        { key: 'title', type: 'text', label: t('newCard'), placeholder: t('title'), required: true, maxLength: LIMITS.title },
        {
          key: 'column',
          type: 'choice',
          label: t('column'),
          options: COLUMNS.slice(0, 2).map((column) => ({ value: column, label: t(column) })),
          value: 'todo',
        },
      ],
      submit: { id: 'add', label: t('add'), primary: true },
    },
    {
      type: 'list',
      id: 'cards',
      groups: COLUMNS.map((column) => ({
        id: column,
        title: t(column),
        end: String(cards.filter((card) => card.column === column).length),
      })).filter(({ end }) => end !== '0'),
      rows: cards.map((card) => {
        const next = COLUMNS[COLUMNS.indexOf(card.column) + 1]
        const running = card.session !== null && ['running', 'waiting'].includes(sessions[card.session]?.state)
        return {
          id: card.id,
          group: card.column,
          title: card.title,
          subtitle: clip([card.projectName, card.body.replace(/\s+/g, ' ')].filter(Boolean).join(' · '), 200),
          badges: card.labels.slice(0, 4).map((label) => ({ text: label })),
          actions: [
            ...(next ? [{ id: `to-${next}`, label: t('move', { column: t(next) }) }] : []),
            ...(running || card.column === 'done' ? [] : [{ id: 'start', label: t('start'), icon: /** @type {const} */ ('play') }]),
            ...(card.session ? [{ id: 'session', label: t('open'), icon: /** @type {const} */ ('comment') }] : []),
            {
              id: 'remove',
              label: t('remove'),
              icon: /** @type {const} */ ('trash'),
              destructive: true,
              confirm: t('removeAsk', { title: clip(card.title, 100) }),
            },
          ].slice(0, 4),
        }
      }),
      empty: { title: t('empty'), description: t('emptyNote') },
    },
  ]
  return { blocks }
})

kettu.on('view.action', async ({ action, row = '', values, context, locale }) => {
  const t = words(locale)
  try {
    if (action === 'add') {
      await addCard({
        title: String(values?.title ?? ''),
        column: /** @type {Column} */ (values?.column),
        project: context?.project?.projectKey,
        projectName: context?.project?.projectName,
      })
      return { notice: t('added') }
    }
    if (action.startsWith('to-')) await moveCard(row, /** @type {Column} */ (action.slice(3)), null)
    else if (action === 'start') return { notice: t('started', { title: clip((await startCard(row)).title, 80) }) }
    else if (action === 'remove') await removeCards([row])
    else if (action === 'session') await kettu.call('ui.focusSession', String(find(await load(), row).session))
    return {}
  } catch (error) {
    return { error: clip(said(error, locale), 280) }
  }
})

// The badge in the sidebar lasts as long as the script does, so it is set again with each start.
show().catch((error) => console.warn(message(error)))

// For agents

/** @typedef {{ session?: string | null }} Caller */

/** @param {Caller} caller */
async function placeOf({ session }) {
  const info = session ? await sessionOf(session) : null
  return { project: info?.projectKey ?? null, projectName: info?.projectName ?? null }
}

/** @param {Card} card */
const line = (card) =>
  [
    `${card.id} [${card.column}] ${card.title}`,
    ...(card.priority === 'none' ? [] : [`priority ${card.priority}`]),
    ...(card.labels.length > 0 ? [`labels ${card.labels.join(', ')}`] : []),
    ...(card.projectName ? [`project ${card.projectName}`] : []),
  ].join('; ') + (card.body ? `\n  ${clip(card.body.replace(/\s+/g, ' '), 500)}` : '')

exports.list_cards = async (
  /** @type {{ column?: Column, all_projects?: boolean }} */ { column, all_projects: all } = {},
  /** @type {Caller} */ caller = {},
) => {
  const { project } = await placeOf(caller)
  const cards = (await load()).filter(
    (card) => (column ? card.column === column : card.column !== 'done') && (all || project === null || card.project === project),
  )
  if (cards.length === 0) return 'There are no such cards on the board.'
  return clip(cards.map(line).join('\n'), 40_000)
}

exports.add_card = async (
  /** @type {{ title: string, body?: string, column?: Column, priority?: Card['priority'], labels?: string }} */ { labels, ...fields },
  /** @type {Caller} */ caller = {},
) => {
  const card = await addCard({ ...fields, labels: labelsOf(labels), ...(await placeOf(caller)), byAgent: true })
  return `Added card ${card.id} to ${card.column}.`
}

exports.update_card = async (/** @type {{ id: string } & Record<string, unknown>} */ { id, ...fields }) => {
  const card = await changeCard(id, fields)
  return `Changed card ${line(card)}`
}
