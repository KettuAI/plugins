// The board's page. It draws what the script says and tells it what the user did; it keeps nothing.

const COLUMNS = ['backlog', 'todo', 'doing', 'review', 'done']
const TEXT = {
  en: {
    backlog: 'Backlog', todo: 'To do', doing: 'In progress', review: 'In review', done: 'Done',
    filter: 'Filter cards', allProjects: 'All projects', noProject: 'No project', newCard: 'New card', editCard: 'Card',
    title: 'Title', titleHint: 'What is to be done?', body: 'Description', bodyHint: 'What the agent needs to know to do it',
    project: 'Project', column: 'Column', priority: 'Priority', none: 'None', low: 'Low', medium: 'Medium', high: 'High',
    labels: 'Labels', labelsHint: 'Separated by commas', agent: 'Agent', save: 'Save', add: 'Add', cancel: 'Cancel',
    saveStart: 'Save and hand over', addStart: 'Add and hand over', remove: 'Delete', removeAsk: 'Really delete?',
    clear: 'Delete all', clearAsk: 'Really delete all?', addTo: 'Add a card to {column}', empty: 'No cards', session: 'Session',
    running: 'Working', waiting: 'Waits for you', failed: 'Failed', idle: 'Session', byAgent: 'From an agent',
  },
  'zh-CN': {
    backlog: '待规划', todo: '待办', doing: '进行中', review: '审核中', done: '已完成',
    filter: '筛选卡片', allProjects: '全部项目', noProject: '无项目', newCard: '新建卡片', editCard: '卡片',
    title: '标题', titleHint: '要做什么？', body: '描述', bodyHint: '智能体处理它需要知道的信息',
    project: '项目', column: '状态', priority: '优先级', none: '无', low: '低', medium: '中', high: '高',
    labels: '标签', labelsHint: '用逗号分隔', agent: '智能体', save: '保存', add: '添加', cancel: '取消',
    saveStart: '保存并交给智能体', addStart: '添加并交给智能体', remove: '删除', removeAsk: '确认删除？',
    clear: '全部删除', clearAsk: '确认全部删除？', addTo: '添加到{column}', empty: '没有卡片', session: '会话',
    running: '工作中', waiting: '等你处理', failed: '失败', idle: '会话', byAgent: '来自智能体',
  },
}
const t = (key, values = {}) =>
  (TEXT[kettu.locale] ?? TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => values[name] ?? '')

const $ = (id) => document.getElementById(id)
const board = $('board')
const editor = $('editor')
const filter = $('filter')
const projectFilter = $('project')

let state = null
let front = null
let dragged = null

/** Makes an element with its properties and children; text only ever becomes text. */
function make(tag, properties = {}, ...children) {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(properties)) {
    if (name.startsWith('aria-') || name === 'draggable') element.setAttribute(name, value)
    else element[name] = value
  }
  element.append(...children.filter((child) => child !== null && child !== undefined))
  return element
}

function icon(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [name, value] of Object.entries({
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.9', 'stroke-linecap': 'round', 'aria-hidden': 'true',
  })) svg.setAttribute(name, value)
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  line.setAttribute('d', path)
  svg.append(line)
  return svg
}

const say = (type, more = {}) => kettu.postMessage({ type, ...more })

// What is shown

const matches = (card) => {
  const words = filter.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const text = [card.title, card.excerpt, card.projectName, ...card.labels].join(' ').toLowerCase()
  const wanted = projectFilter.value
  return words.every((word) => text.includes(word)) && (wanted === '' || (wanted === '-' ? card.project === null : card.project === wanted))
}

function drawCard(card) {
  const session = card.session ? state.sessions[card.session] : null
  const facts = [
    card.priority === 'none' ? null : make('span', { className: `chip ${card.priority}` }, `${t('priority')}: ${t(card.priority)}`),
    session
      ? make('button', { type: 'button', className: `chip ${session.state}`, title: session.title ?? '', onclick: () => say('session', { id: card.id }) }, t(session.state))
      : null,
    ...(session?.pulls ?? []).map(({ number }) => make('span', { className: 'chip' }, `#${number}`)),
    card.projectName ? make('span', { className: 'chip', title: card.projectName }, card.projectName) : null,
    ...card.labels.map((label) => make('span', { className: 'chip' }, label)),
    card.byAgent ? make('span', { className: 'chip' }, t('byAgent')) : null,
  ].filter(Boolean)
  const element = make(
    'li',
    { className: 'card', draggable: 'true' },
    make('button', { type: 'button', className: 'title', onclick: () => say('read', { id: card.id }) }, card.title),
    card.excerpt ? make('p', { className: 'excerpt' }, card.excerpt) : null,
    facts.length > 0 ? make('div', { className: 'facts' }, ...facts) : null,
  )
  element.dataset.id = card.id
  element.addEventListener('dragstart', (event) => {
    dragged = card.id
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', card.title)
    // The picture under the pointer is taken first, then the card in the column turns pale.
    setTimeout(() => element.classList.add('dragged'))
  })
  element.addEventListener('dragend', () => {
    dragged = null
    // Draws what the script said in the meantime too.
    draw()
  })
  return element
}

function unmark() {
  for (const element of board.querySelectorAll('.over, .before, .end')) element.classList.remove('over', 'before', 'end')
}

/** The card the pointer is over the upper half of, or null for the end of the column. */
function cardBelow(list, y) {
  for (const element of list.querySelectorAll('.card')) {
    if (element.dataset.id === dragged) continue
    const box = element.getBoundingClientRect()
    if (y < box.top + box.height / 2) return element
  }
  return null
}

function drawColumn(column) {
  const cards = state.cards.filter((card) => card.column === column && matches(card))
  const list = make('ul', { className: 'cards' }, ...cards.map(drawCard))
  if (cards.length === 0) list.append(make('li', { className: 'empty' }, t('empty')))
  const element = make(
    'section',
    { className: 'column', 'aria-label': t(column) },
    make(
      'header',
      {},
      make('h2', {}, t(column)),
      make('span', { className: 'count' }, String(cards.length)),
      make('span', { className: 'space' }),
      column === 'done' && cards.length > 0 ? twice('clear', 'button quiet', () => say('clear')) : null,
      make(
        'button',
        { type: 'button', className: 'button quiet icon', title: t('addTo', { column: t(column) }), 'aria-label': t('addTo', { column: t(column) }), onclick: () => edit({ column }) },
        icon('M12 5v14M5 12h14'),
      ),
    ),
    list,
  )
  element.addEventListener('dragover', (event) => {
    if (dragged === null) return
    event.preventDefault()
    unmark()
    element.classList.add('over')
    const below = cardBelow(list, event.clientY)
    if (below) below.classList.add('before')
    else list.classList.add('end')
  })
  element.addEventListener('dragleave', (event) => {
    if (!element.contains(event.relatedTarget)) unmark()
  })
  element.addEventListener('drop', (event) => {
    if (dragged === null) return
    event.preventDefault()
    const before = cardBelow(list, event.clientY)?.dataset.id ?? null
    move(dragged, column, before)
  })
  return element
}

/** Shows the move at once; the script answers with how the board stands after it. */
function move(id, column, before) {
  const card = state.cards.find((entry) => entry.id === id)
  if (!card || before === id) return
  state.cards = state.cards.filter((entry) => entry !== card)
  const place = before === null ? -1 : state.cards.findIndex((entry) => entry.id === before)
  card.column = column
  state.cards.splice(place < 0 ? state.cards.length : place, 0, card)
  draw()
  say('move', { id, column, before })
}

/** A button that asks once more before it does something that cannot be undone. */
function twice(key, className, act) {
  const button = make('button', { type: 'button', className }, t(key))
  let timer
  button.onclick = () => {
    if (timer) return act()
    button.textContent = t(`${key}Ask`)
    button.classList.add('danger')
    timer = setTimeout(() => {
      timer = undefined
      button.textContent = t(key)
      button.classList.toggle('danger', className.includes('danger'))
    }, 4000)
  }
  return button
}

function draw() {
  if (!state) return
  const at = [...board.querySelectorAll('.cards')].map((list) => list.scrollTop)
  const across = board.scrollLeft
  const held = board.contains(document.activeElement) ? document.activeElement.closest('.card')?.dataset.id : undefined
  board.replaceChildren(...COLUMNS.map(drawColumn))
  board.scrollLeft = across
  board.querySelectorAll('.cards').forEach((list, index) => (list.scrollTop = at[index] ?? 0))
  if (held) board.querySelector(`[data-id="${CSS.escape(held)}"] .title`)?.focus()
}

function drawBar() {
  filter.placeholder = t('filter')
  filter.setAttribute('aria-label', t('filter'))
  projectFilter.setAttribute('aria-label', t('project'))
  $('new').textContent = t('newCard')
  const chosen = projectFilter.value
  projectFilter.replaceChildren(
    ...options([['', t('allProjects')], ...(state?.projects ?? []).map(({ key, name }) => [key, name]), ['-', t('noProject')]], chosen),
  )
}

const options = (list, chosen) => list.map(([value, label]) => make('option', { value, selected: value === chosen }, label))

// One card

function edit(card) {
  const fresh = card.id === undefined
  const select = (name, list, chosen) => make('select', { className: 'field', name }, ...options(list, chosen))
  const field = (label, control, wide = false) => make('label', { className: wide ? 'wide' : '' }, t(label), control)
  const project = fresh ? (projectFilter.value && projectFilter.value !== '-' ? projectFilter.value : front) : card.project
  const known = state.projects.some(({ key }) => key === project)
  const preferred = state.agents.find(({ id }) => id === card.agent) ?? state.agents.find((agent) => agent.default)
  const form = make(
    'form',
    {},
    make('h2', {}, t(fresh ? 'newCard' : 'editCard')),
    field('title', make('input', { className: 'field', name: 'title', value: card.title ?? '', placeholder: t('titleHint'), maxLength: 200, required: true }), true),
    field('body', make('textarea', { className: 'field', name: 'body', value: card.body ?? '', placeholder: t('bodyHint'), maxLength: 20000 }), true),
    field('project', select('project', [
      ['', t('noProject')],
      ...state.projects.map(({ key, name }) => [key, name]),
      ...(project && !known ? [[project, card.projectName ?? project]] : []),
    ], project ?? '')),
    field('column', select('column', COLUMNS.map((column) => [column, t(column)]), card.column ?? 'todo')),
    field('priority', select('priority', ['none', 'low', 'medium', 'high'].map((value) => [value, t(value)]), card.priority ?? 'none')),
    field('labels', make('input', { className: 'field', name: 'labels', value: (card.labels ?? []).join(', '), placeholder: t('labelsHint') })),
    state.agents.length > 0 ? field('agent', select('agent', state.agents.map(({ id, name }) => [id, name]), preferred?.id), true) : null,
    make(
      'footer',
      {},
      fresh ? null : twice('remove', 'button danger', () => {
        say('remove', { id: card.id })
        editor.close()
      }),
      make('span', { className: 'space' }),
      make('button', { type: 'button', className: 'button', onclick: () => editor.close() }, t('cancel')),
      state.agents.length > 0
        ? make('button', { type: 'submit', className: 'button', name: 'start', value: 'yes' }, t(fresh ? 'addStart' : 'saveStart'))
        : null,
      make('button', { type: 'submit', className: 'button primary' }, t(fresh ? 'add' : 'save')),
    ),
  )
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(form))
    const fields = { ...values, project: values.project || null }
    // A project that is closed now stays with its card as long as nobody picks another.
    if (!fresh && fields.project === card.project) delete fields.project
    say(fresh ? 'add' : 'change', { id: card.id, fields, start: event.submitter?.name === 'start' })
    editor.close()
  })
  editor.replaceChildren(form)
  if (!editor.open) editor.showModal()
}

// Return in a line of the form saves the card; it never hands it to an agent.
editor.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing || event.target.tagName !== 'INPUT') return
  event.preventDefault()
  editor.querySelector('form').requestSubmit(editor.querySelector('.primary'))
})
editor.addEventListener('click', (event) => {
  if (event.target === editor) editor.close()
})

// What the script says

let timer
function complain(text) {
  $('error').textContent = text
  $('error').hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => ($('error').hidden = true), 8000)
}

let first = true
kettu.onMessage((message) => {
  if (message.type === 'error') complain(message.text)
  if (message.type === 'card') edit(message.card)
  if (message.type !== 'state') return
  state = message
  if (message.front) front = message.front
  drawBar()
  // A card on its way under the pointer would be lost with the list it came from.
  if (dragged === null) draw()
  if (first && kettu.params.new) edit({})
  first = false
})
kettu.onLocale(() => {
  drawBar()
  draw()
})
filter.oninput = draw
projectFilter.onchange = draw
$('new').onclick = () => state && edit({})
drawBar()
say('open')
