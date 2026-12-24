// The page: what was done on the left, the report on the right. The script puts both together and
// keeps them; this only draws them and says what the user did.

const TEXT = {
  en: {
    previous: 'Earlier', next: 'Later', today: { day: 'Today', week: 'This week', month: 'This month' }, kinds: { day: 'Day', week: 'Week', month: 'Month' }, again: 'Read again', did: 'What you did', report: 'Report',
    sessions: ['1 session', '{n} sessions'], commits: ['1 commit', '{n} commits'], worked: 'agents worked {time}', reading: ['reading 1 more repository…', 'reading {n} more repositories…'], cut: '{n} more not shown', loading: 'Putting it together…',
    whose: 'Which commits are yours?', whoseText: 'Several people committed to your projects. Your report has only the commits of the ones you choose here.', save: 'Save', yours: 'Commits by {names}', change: 'Change',
    unread: 'The history of {names} could not be read in full, so commits may be missing.', empty: 'Nothing happened in this time', emptyText: 'Your sessions and commits show here, and what you add below.',
    elsewhere: 'Other', untitled: 'Untitled session', turns: ['1 turn', '{n} turns'], files: ['1 file changed', '{n} files changed'], routine: 'by a Routine', bot: 'by a Bot', task: 'finished task', artifact: 'made', commit: 'commit', open: 'Open this session', remove: 'Delete', by: 'by {name}',
    more: 'Something else you did, such as a meeting', add: 'Add', write: 'Write it up', writing: 'Writing…', copy: 'Copy', copied: 'Copied', reset: 'Start over', wasReset: 'The plain list is back', undo: 'Undo', close: 'Close',
    list: 'Plain list', user: 'Your text', saving: 'Saving…', model: 'Written by your model, check it first', nothing: 'The report starts here once there is something to report. You can also write one yourself.',
  },
  'zh-CN': {
    previous: '更早', next: '更晚', today: { day: '今天', week: '本周', month: '本月' }, kinds: { day: '日报', week: '周报', month: '月报' }, again: '重新读取', did: '做了什么', report: '报告',
    sessions: ['1 个会话', '{n} 个会话'], commits: ['1 次提交', '{n} 次提交'], worked: '智能体工作 {time}', reading: ['还在读取 1 个仓库…', '还在读取 {n} 个仓库…'], cut: '另有 {n} 条未显示', loading: '正在整理…',
    whose: '哪些提交是你的？', whoseText: '有多人向你的项目提交过代码，报告里只写你选中的人的提交。', save: '保存', yours: '{names} 的提交', change: '更改',
    unread: '{names} 的提交历史没有读全，可能缺少部分提交。', empty: '这段时间没有记录', emptyText: '你的会话、提交，以及在下方补充的内容会显示在这里。',
    elsewhere: '其他', untitled: '未命名会话', turns: ['1 轮', '{n} 轮'], files: ['改动 1 个文件', '改动 {n} 个文件'], routine: '来自 Routine', bot: '来自 Bot', task: '完成的任务', artifact: '产物', commit: '提交', open: '打开这个会话', remove: '删除', by: '{name} 提交',
    more: '补充其他工作，例如开会', add: '添加', write: '帮我写', writing: '正在写…', copy: '复制', copied: '已复制', reset: '恢复为清单', wasReset: '已恢复为清单', undo: '撤销', close: '关闭',
    list: '原始清单', user: '你写的内容', saving: '正在保存…', model: '由模型撰写，请先检查', nothing: '有内容后，报告会从这里开始。你也可以直接自己写。',
  },
}
const words = () => TEXT[kettu.locale] ?? TEXT.en
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_all, name) => values[name] ?? '')
const t = (key, values = {}) => fill(words()[key], values)
/** A number with its word. */
const many = (key, n) => fill(words()[key][n === 1 ? 0 : 1], { n: n.toLocaleString(kettu.locale) })
const ICONS = {
  previous: 'M15 6l-6 6 6 6', next: 'M9 6l6 6-6 6', again: 'M20 12a8 8 0 1 1-2.4-5.7M20 4v4.5h-4.5', open: 'M9 7h8v8M17 7L7 17', remove: 'M6 6l12 12M18 6L6 18',
  write: 'M12 4l1.7 4.8L18.5 10.5l-4.8 1.7L12 17l-1.7-4.8L5.5 10.5l4.8-1.7zM18.5 16v4M16.5 18h4', copy: 'M9 9h10v10H9zM15 9V5H5v10h4',
}
const SAVE_AFTER = 500

const $ = (id) => document.getElementById(id)
function make(tag, properties = {}, ...children) {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(properties)) {
    if (name.startsWith('aria-')) element.setAttribute(name, value)
    else element[name] = value
  }
  element.append(...children.filter((child) => child !== null && child !== undefined))
  return element
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value)
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  line.setAttribute('d', ICONS[name])
  svg.append(line)
  return svg
}
const iconButton = (element, name, label) => {
  element.replaceChildren(icon(name))
  element.title = label
  element.setAttribute('aria-label', label)
}

/** What the script said last about the time shown, and that time: `day` null is now. */
let work = null
let kind = 'day'
let day = null
/** The field: the text that is not saved yet, and when it will be. */
let unsaved = null
let timer = 0
let choosing = false
/** The script knows the language set on its computer; this page can be open in a browser with another. */
const tell = (message) => kettu.postMessage({ ...message, language: kettu.locale })
const say = (type, more = {}) => tell({ type, kind, day: work?.kind === kind ? work.days[0] : day, ...more })
/** Tells this page from another one that is open. */
const PAGE = String(Math.random())
/**
 * The reports sent and not yet kept, by the key of their time: until then what the script says about
 * one may be from before. @type {Map<string, { report: object | null, count: number }>}
 */
const sent = new Map()
/** Sends a report, or null for none, to the time it is of. */
function send({ key, kind: ofKind, days }, report) {
  sent.set(key, { report, count: (sent.get(key)?.count ?? 0) + 1 })
  tell({ type: report ? 'keep' : 'reset', kind: ofKind, day: days[0], page: PAGE, ...(report ? { text: report.text } : {}) })
  if (work?.key === key) work.report = report
}
function kept(key) {
  const one = sent.get(key)
  if (one && (one.count -= 1) === 0) sent.delete(key)
}

// ---- Which time

function go(nextKind, nextDay) {
  saveNow()
  kind = nextKind
  day = nextDay
  work = null
  choosing = false
  draw()
  tell({ type: 'open', kind, day })
}
const date = (text) => {
  const [year, month, one] = text.split('-').map(Number)
  return new Date(year, month - 1, one)
}
function timeName() {
  const [first, end] = [date(work.days[0]), date(work.days.at(-1))]
  const year = first.getFullYear() === date(work.today).getFullYear() ? {} : { year: 'numeric' }
  if (kind === 'month') return new Intl.DateTimeFormat(kettu.locale, { year: 'numeric', month: 'long' }).format(first)
  if (kind === 'week') return new Intl.DateTimeFormat(kettu.locale, { ...year, month: 'short', day: 'numeric' }).formatRange(first, end)
  return new Intl.DateTimeFormat(kettu.locale, { ...year, weekday: 'short', month: 'short', day: 'numeric' }).format(first)
}
function lasting(ms) {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  const part = (value, unit) => new Intl.NumberFormat(kettu.locale, { style: 'unit', unit, unitDisplay: 'short' }).format(value)
  return [...(minutes >= 60 ? [part(Math.floor(minutes / 60), 'hour')] : []), ...(minutes % 60 || minutes < 60 ? [part(minutes % 60, 'minute')] : [])].join(' ')
}

// ---- Drawing

function drawChoice(element, choices, current, choose) {
  element.replaceChildren(...choices.map(([id, label]) => make('button', { type: 'button', 'aria-pressed': String(id === current), onclick: () => choose(id) }, label)))
}
function draw() {
  iconButton($('previous'), 'previous', t('previous'))
  iconButton($('next'), 'next', t('next'))
  iconButton($('again'), 'again', t('again'))
  drawChoice($('kinds'), Object.entries(words().kinds), kind, (id) => go(id, work && !work.days.includes(work.today) ? work.days[0] : null))
  const shows = document.body.dataset.shows
  drawChoice($('sides'), [['did', t('did')], ['report', t('report')]], shows, (id) => {
    document.body.dataset.shows = id
    draw()
  })
  $('today').textContent = words().today[kind]
  $('more').placeholder = t('more')
  $('more').setAttribute('aria-label', t('more'))
  $('addit').textContent = t('add')
  $('text').setAttribute('aria-label', t('report'))
  $('text').placeholder = work ? t('nothing') : ''
  $('copy').replaceChildren(icon('copy'), t('copy'))
  $('reset').textContent = t('reset')

  $('title').textContent = work ? timeName() : words().kinds[kind]
  $('previous').disabled = !work
  $('next').disabled = !work || work.days.includes(work.today)
  $('today').hidden = !work || work.days.includes(work.today)
  $('again').classList.toggle('busy', !work || work.left > 0)
  drawDid()
  drawReport()
}

function drawDid() {
  const { figures, left = 0, cut = 0, groups = [], authors = [], ask = false, unread = [] } = work ?? {}
  const none = groups.length === 0
  $('figures').textContent = !work
    ? t('loading')
    : [...(figures.sessions ? [many('sessions', figures.sessions)] : []), ...(figures.commits ? [many('commits', figures.commits)] : []), ...(figures.ms ? [t('worked', { time: lasting(figures.ms) })] : []), ...(cut ? [t('cut', { n: cut.toLocaleString(kettu.locale) })] : []), ...(left ? [many('reading', left)] : [])].join(' · ')
  $('figures').hidden = $('figures').textContent === ''
  $('unread').hidden = unread.length === 0
  $('unread').textContent = unread.length ? t('unread', { names: unread.join(', ') }) : ''
  drawWhose(authors, ask)
  const focused = $('groups').contains(document.activeElement) ? [document.activeElement.closest('li').dataset.id, document.activeElement.localName] : null
  $('groups').replaceChildren(...groups.flatMap(({ name, items }) => [make('h2', { title: name ?? '' }, name ?? t('elsewhere')), make('ul', {}, ...items.map(row))]))
  if (focused) [...$('groups').querySelectorAll('li')].find(({ dataset }) => dataset.id === focused[0])?.querySelector(focused[1])?.focus()
  $('empty').hidden = !work || !none || left > 0
  $('empty').replaceChildren(make('strong', {}, t('empty')), t('emptyText'))
}
function row({ id, kind: what, text, at, hidden, did, pulls = [], author }) {
  const time = new Intl.DateTimeFormat(kettu.locale, work.days.length > 1 ? { month: 'short', day: 'numeric' } : { hour: 'numeric', minute: '2-digit' }).format(at)
  const about = [
    ...(what === 'task' || what === 'artifact' || (what === 'commit' && !author) ? [t(what)] : []),
    ...(did?.origin === 'routine' ? [t('routine')] : did?.origin === 'bot_work' ? [t('bot')] : []),
    ...(did?.turns ? [many('turns', did.turns), lasting(did.ms)] : []),
    ...(did?.files ? [many('files', did.files)] : []),
    ...pulls.map(({ number }) => `#${number}`),
    ...(author ? [t('by', { name: author })] : []),
    ...(what === 'note' && work.days.length === 1 ? [] : [time]),
  ].join(' · ')
  const tick = make('input', { type: 'checkbox', checked: !hidden, onchange: () => { element.classList.toggle('out', !tick.checked); say('leave-out', { id, out: !tick.checked }) } })
  const end = what === 'session' ? make('button', { type: 'button', className: 'button quiet icon', onclick: () => say('session', { id }) }) : what === 'note' ? make('button', { type: 'button', className: 'button quiet icon', onclick: () => say('remove', { id }) }) : null
  if (end) iconButton(end, what === 'session' ? 'open' : 'remove', t(what === 'session' ? 'open' : 'remove'))
  const element = make('li', { className: hidden ? 'item out' : 'item' }, make('label', {}, tick, make('span', { className: 'words' }, make('span', { className: 'name' }, text || t('untitled')), about ? make('span', { className: 'about' }, about) : null)), end)
  element.dataset.id = id
  return element
}
/** Asks whose commits are the user's: once by itself when there are several people, and again on a click. */
function drawWhose(authors, ask) {
  const form = $('whose')
  const mine = authors.filter((author) => author.mine)
  $('change').hidden = ask || choosing || authors.length < 2
  $('change').textContent = `${t('yours', { names: mine.map(({ name }) => name).join(', ') || '–' })} · ${t('change')}`
  form.hidden = !ask && !choosing
  if (form.hidden) return
  // What is ticked and not saved stays while more is read.
  const ticked = new Set([...form.querySelectorAll('input:checked')].map(({ value }) => value))
  const boxes = authors.map(({ name, count, mine: own }) => make('label', {}, make('input', { type: 'checkbox', value: name, checked: ticked.has(name) || (own && !ask && ticked.size === 0) }), name, make('span', {}, String(count))))
  form.replaceChildren(make('strong', {}, t('whose')), make('p', {}, t('whoseText')), make('div', { className: 'people' }, ...boxes), make('button', { type: 'submit', className: 'button' }, t('save')))
}

const reportText = () => unsaved ?? work?.report?.text ?? (work && work.groups.length > 0 ? work.list : '')
function drawReport() {
  const field = $('text')
  const busy = Boolean(work?.writing)
  const text = reportText()
  if (field.value !== text) {
    const { selectionStart, selectionEnd, scrollTop } = field
    field.value = text
    if (document.activeElement === field) field.setSelectionRange(selectionStart, selectionEnd)
    field.scrollTop = scrollTop
  }
  field.disabled = !work || busy
  $('write').disabled = !work || busy || work.groups.length === 0
  $('write').classList.toggle('busy', busy)
  $('write').replaceChildren(icon(busy ? 'again' : 'write'), t(busy ? 'writing' : 'write'))
  $('copy').disabled = text === ''
  $('reset').hidden = busy || (unsaved === null && !work?.report)
  $('state').textContent = !work || busy || text === '' ? '' : unsaved !== null ? t('saving') : t(work.report?.by ?? 'list')
}

// ---- What the user does

function saveNow() {
  clearTimeout(timer)
  if (unsaved === null || !work) return
  send(work, { text: unsaved, by: 'user' })
  unsaved = null
}
$('text').oninput = () => {
  unsaved = $('text').value
  clearTimeout(timer)
  timer = setTimeout(() => {
    saveNow()
    drawReport()
  }, SAVE_AFTER)
  drawReport()
}
$('text').onblur = () => {
  saveNow()
  drawReport()
}
$('previous').onclick = () => go(kind, work.previous)
$('next').onclick = () => go(kind, work.next)
$('today').onclick = () => go(kind, null)
$('again').onclick = () => {
  if (work) work.left = 1
  draw()
  tell({ type: 'open', kind, day: work?.days[0] ?? day, again: true })
}
$('change').onclick = () => {
  choosing = true
  drawDid()
  $('whose').scrollIntoView({ block: 'nearest' })
  $('whose').querySelector('input')?.focus()
}
$('whose').onsubmit = (event) => {
  event.preventDefault()
  const names = [...$('whose').querySelectorAll('input:checked')].map(({ value }) => value)
  if (names.length === 0) return
  choosing = false
  $('whose').replaceChildren()
  $('whose').hidden = true
  say('me', { names })
}
$('add').onsubmit = (event) => {
  event.preventDefault()
  const text = $('more').value.trim()
  if (!text) return
  say('add', { text })
  $('more').value = ''
}
$('write').onclick = () => {
  saveNow()
  work.writing = true
  work.before = work.report
  $('problem').hidden = true
  drawReport()
  say('write')
}
$('reset').onclick = () => {
  saveNow()
  const { report, ...time } = work
  send(time, null)
  drawReport()
  if (report?.text) toast(t('wasReset'), () => bringBack(time, report))
}
/** The time can be another than the one shown by now. */
function bringBack(time, { text }) {
  send(time, { text, by: 'user' })
  drawReport()
}
$('copy').onclick = () => {
  // A page of a plugin does not have the clipboard's own interface.
  const area = make('textarea', { value: reportText(), className: 'away', readOnly: true })
  document.body.append(area)
  area.select()
  const done = document.execCommand('copy')
  area.remove()
  $('copy').focus()
  if (done) toast(t('copied'))
}
let toastTimer = 0
function toast(text, undo) {
  const element = $('toast')
  element.replaceChildren(text, ...(undo ? [make('button', { type: 'button', className: 'link', onclick: () => { element.hidden = true; undo() } }, t('undo'))] : []))
  element.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (element.hidden = true), undo ? 8000 : 1800)
}
function problem(text) {
  const close = make('button', { type: 'button', className: 'button quiet icon', onclick: () => ($('problem').hidden = true) })
  iconButton(close, 'remove', t('close'))
  $('problem').replaceChildren(make('span', {}, text), close)
  $('problem').hidden = false
}

// ---- What the script says

const reopen = () => tell({ type: 'open', kind, day: work?.days.includes(work.today) ? null : (work?.days[0] ?? day) })
kettu.onMessage((message) => {
  if (message.type === 'work') {
    if (message.kind !== kind || (day && !message.days.includes(day))) return
    work = { ...message, before: work?.key === message.key ? work.before : null, ...(sent.has(message.key) ? { report: sent.get(message.key).report } : {}) }
    draw()
  } else if (message.type === 'changed') reopen()
  else if (message.type === 'written') {
    if (work?.key !== message.key) return
    const { before, ...time } = work
    work.writing = false
    if (message.done && before?.text) toast(t('model'), () => bringBack(time, before))
    reopen()
  } else if (message.type === 'kept') {
    if (message.page === PAGE) kept(message.key)
    else if (work?.key === message.key) reopen()
  } else if (message.type === 'error') {
    problem(message.text)
    if (message.page === PAGE) kept(message.key)
    draw()
  }
})
kettu.onLocale(() => reopen())
draw()
tell({ type: 'open', kind, day })
