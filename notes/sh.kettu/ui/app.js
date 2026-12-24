// The notes' page. It shows what the script keeps, and sends what the user writes a moment after
// each pause; what a note says is kept there and not here.
import { markdown, tick } from './markdown.js'

const TEXT = {
  en: {
    search: 'Search notes', add: 'New', every: 'Every project', all: 'All notes', back: 'Back to the list', untitled: 'New note', none: 'No notes yet', noneFound: 'No note has these words',
    noneText: 'Write down what you want to find again: decisions, commands, what is still to do.', nothing: 'Choose a note, or write a new one', hint: 'The first line is the title. Markdown works: - [ ] makes a task.',
    read: 'Read', write: 'Write', pin: 'Keep at the top', unpin: 'No longer keep at the top', copy: 'Copy the text', copied: 'Copied', remove: 'Delete', removed: '“{title}” was deleted', undo: 'Undo', project: 'Project',
    saving: 'Saving…', saved: 'Saved', tasks: '{done} of {count} tasks done', byAgent: 'From an agent', address: 'Address: {url}',
    changed: 'This note was changed elsewhere while you were writing.', theirs: 'Use the other text', mine: 'Keep mine', earlier: 'An agent replaced the text of this note.', bringBack: 'Bring the earlier text back', keep: 'Keep the new one', gone: 'This note was deleted elsewhere.',
  },
  'zh-CN': {
    search: '搜索笔记', add: '新建', every: '所有项目', all: '全部笔记', back: '返回列表', untitled: '新笔记', none: '还没有笔记', noneFound: '没有包含这些文字的笔记',
    noneText: '记下以后还要找的内容：决定、命令、还没做完的事。', nothing: '选择一条笔记，或新建一条', hint: '第一行是标题。支持 Markdown，输入 - [ ] 可以添加任务。',
    read: '阅读', write: '编辑', pin: '置顶', unpin: '取消置顶', copy: '复制全文', copied: '已复制', remove: '删除', removed: '已删除「{title}」', undo: '撤销', project: '项目',
    saving: '正在保存…', saved: '已保存', tasks: '已完成 {done} / {count} 个任务', byAgent: '来自智能体', address: '链接地址：{url}',
    changed: '你编辑时，这条笔记在别处被修改了。', theirs: '使用别处的内容', mine: '保留我的内容', earlier: '智能体替换了这条笔记的内容。', bringBack: '恢复之前的内容', keep: '保留新内容', gone: '这条笔记已在别处被删除。',
  },
}
const t = (key, values = {}) => (TEXT[kettu.locale] ?? TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => values[name] ?? '')
const ICONS = {
  plus: 'M12 5v14M5 12h14',
  back: 'M15 6l-6 6 6 6',
  pin: 'M9 4h6l-1 6 3 3v2H7v-2l3-3-1-6zM12 15v5',
  copy: 'M9 9h10v10H9zM15 9V5H5v10h4',
  remove: 'M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10.5 11v5M13.5 11v5',
}
const SAVE_AFTER = 400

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
const say = (type, more = {}) => kettu.postMessage({ type, ...more })

/**
 * A note that was opened here. `base` is the text the script has, as far as this page knows, and
 * `sent` the one on its way there.
 * @typedef {{ key: string, id: string | null, project: string, rev: number, base: string | null, text: string, sent: string | null, other: { rev: number, text: string } | null, timer: number }} Doc
 */
/** @type {{ notes: any[], projects: { key: string, name: string }[] } | null} */
let state = null
/** @type {Map<string, Doc>} */
const docs = new Map()
/** @type {Doc | null} */
let doc = null
let reading = false
/** The ids that a search found, for the words it was for. */
let found = { query: '', ids: [] }
let count = 0

// ---- Writing

function changed(target, text) {
  target.text = text
  clearTimeout(target.timer)
  target.timer = setTimeout(() => send(target), SAVE_AFTER)
  drawState()
}
/** Sends what is not saved yet, one change at a time. @param {Doc} target */
function send(target) {
  clearTimeout(target.timer)
  if (target.sent !== null || target.other || target.base === null || target.text === target.base) return
  if (target.id === null && !target.text.trim()) return
  target.sent = target.text
  if (target.id === null) say('add', { key: target.key, text: target.text, project: target.project })
  else say('save', { id: target.id, key: target.key, text: target.text, rev: target.rev })
  drawState()
}
/** The script has another text than the one this page wrote on. @param {Doc} target @param {number} rev @param {string} text */
function meet(target, rev, text) {
  const { base, text: mine } = target
  target.sent = null
  const settle = (whole) => {
    Object.assign(target, { rev, base: text, other: null })
    if (whole !== target.text) put(target, whole)
    send(target)
  }
  if (base === null || mine === base || mine === text) settle(text)
  // What was only added at the end, as an agent does, goes along with the rest.
  else if (text.startsWith(base)) settle(mine + text.slice(base.length))
  else if (mine.startsWith(base)) settle(text + mine.slice(base.length))
  else target.other = { rev, text }
  if (target === doc) drawNote()
}
/** Shows a text that did not come from the field, with the caret where it was. */
function put(target, text) {
  target.text = text
  if (target !== doc) return
  const field = $('text')
  const { selectionStart, selectionEnd, scrollTop } = field
  field.value = text
  field.setSelectionRange(selectionStart, selectionEnd)
  field.scrollTop = scrollTop
}

function open(id) {
  leave()
  doc = docs.get(id) ?? null
  if (!doc) {
    doc = { key: id, id, project: '', rev: 0, base: null, text: '', sent: null, other: null, timer: 0 }
    docs.set(id, doc)
    say('read', { id })
  }
  document.body.dataset.shows = 'note'
  $('text').value = doc.text
  $('text').scrollTop = 0
  $('reading').scrollTop = 0
  drawList()
  drawNote()
}
function create() {
  leave()
  const filter = $('filter').value
  const key = `new-${(count += 1)}`
  doc = { key, id: null, project: filter && filter !== '-' ? filter : '', rev: 0, base: '', text: '', sent: null, other: null, timer: 0 }
  docs.set(key, doc)
  reading = false
  document.body.dataset.shows = 'note'
  $('text').value = ''
  drawList()
  drawNote()
  $('text').focus()
}
/** Leaves a note: it is saved at once, and one without a word is forgotten. */
function leave() {
  if (!doc) return
  send(doc)
  if (doc.id === null && !doc.text.trim() && doc.sent === null) docs.delete(doc.key)
  doc = null
}
function close() {
  leave()
  document.body.dataset.shows = 'list'
  drawList()
  drawNote()
}

// ---- What is shown

const noteOf = (target) => state?.notes.find(({ id }) => id === target?.id) ?? null

function visible() {
  const filter = $('filter').value
  const query = $('search').value.trim()
  const near = state.notes.filter(({ project }) => filter === '' || project === null || project === filter)
  const shown = filter === '-' ? near.filter(({ project }) => project === null) : near
  if (!query) return shown
  return shown.filter(({ id }) => found.ids.includes(id))
}
function when(at) {
  const date = new Date(at)
  const now = new Date()
  const options = date.toDateString() === now.toDateString() ? { hour: 'numeric', minute: '2-digit' } : date.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' }
  return date.toLocaleString(kettu.locale, options)
}
function drawList() {
  if (!state) return
  const filter = $('filter').value
  const notes = visible()
  const drafts = [...docs.values()].filter(({ id, text }) => id === null && text.trim() !== '')
  const row = (key, title, line, extra = [], onclick = () => open(key)) =>
    make('li', {}, make('button', { type: 'button', className: 'note', onclick, 'aria-current': String(doc?.key === key || doc?.id === key) }, make('span', { className: 'title' }, title || t('untitled')), make('span', { className: 'line' }, line), extra.length ? make('span', { className: 'chips' }, ...extra) : null))
  const focused = document.activeElement?.closest?.('.list li')
  const place = focused ? [...$('list').children].indexOf(focused) : -1
  const top = $('list').scrollTop
  $('list').replaceChildren(
    ...drafts.map((draft) => row(draft.key, draft.text.trim().split('\n')[0].slice(0, 120), t('saving'), [], () => {})),
    ...notes.map(({ id, title, excerpt, updatedAt, pinned, tasks: [done, tasks], projectName, project, byAgent }) => {
      const chips = [
        pinned ? make('span', { className: 'chip mark', title: t('pin') }, icon('pin')) : null,
        tasks ? make('span', { className: `chip${done === tasks ? ' done' : ''}`, title: t('tasks', { done, count: tasks }) }, `${done}/${tasks}`) : null,
        project && project !== filter ? make('span', { className: 'chip' }, projectName) : null,
        byAgent ? make('span', { className: 'chip' }, t('byAgent')) : null,
      ].filter(Boolean)
      return row(id, title, [when(updatedAt), excerpt].filter(Boolean).join(' · '), chips)
    }),
  )
  $('list').scrollTop = top
  if (place >= 0) $('list').children[place]?.querySelector('button')?.focus()
  const none = notes.length + drafts.length === 0
  $('none').hidden = !none
  if (none) $('none').replaceChildren(...($('search').value.trim() ? [t('noneFound')] : [make('strong', {}, t('none')), t('noneText')]))
}
function drawFilter() {
  const chosen = $('filter').value
  const known = new Map(state.projects.map(({ key, name }) => [key, name]))
  // A project that is no longer in Kettu still has its notes.
  for (const { project, projectName } of state.notes) if (project && !known.has(project)) known.set(project, projectName)
  const options = (first) => [...first, ...[...known].map(([key, name]) => make('option', { value: key }, name))]
  $('filter').replaceChildren(...options([make('option', { value: '' }, t('all')), make('option', { value: '-' }, t('every'))]))
  $('filter').value = known.has(chosen) || chosen === '-' ? chosen : ''
  $('place').replaceChildren(...options([make('option', { value: '' }, t('every'))]))
}
function drawState() {
  if (!doc) return
  const waits = doc.sent !== null || (doc.base !== null && doc.text !== doc.base && !(doc.id === null && !doc.text.trim()))
  $('state').textContent = doc.other || doc.base === null || (doc.id === null && !waits) ? '' : t(waits ? 'saving' : 'saved')
}
function notice(text, ...buttons) {
  $('notice').hidden = false
  $('notice').replaceChildren(make('span', {}, text), ...buttons.map(([label, onclick]) => make('button', { type: 'button', className: 'button', onclick }, label)))
}
function drawNote() {
  const note = noteOf(doc)
  $('tools').hidden = !doc
  $('nothing').hidden = doc !== null
  $('text').hidden = !doc || reading
  $('reading').hidden = !doc || !reading
  $('notice').hidden = true
  if (!doc) return
  $('text').readOnly = doc.base === null
  $('place').value = note ? (note.project ?? '') : doc.project
  $('mode').textContent = t(reading ? 'write' : 'read')
  $('pin').hidden = $('remove').hidden = !note
  $('pin').setAttribute('aria-pressed', String(note?.pinned === true))
  $('pin').title = t(note?.pinned ? 'unpin' : 'pin')
  $('pin').setAttribute('aria-label', $('pin').title)
  if (reading) $('reading').innerHTML = markdown(doc.text)
  const target = doc
  if (doc.other) {
    notice(
      t('changed'),
      [t('theirs'), () => { const { rev, text } = target.other; target.text = target.base; meet(target, rev, text) }],
      [t('mine'), () => { Object.assign(target, { rev: target.other.rev, base: target.other.text, other: null }); send(target); drawNote() }],
    )
  } else if (note?.earlier) {
    notice(t('earlier'), [t('bringBack'), () => { send(target); say('settle', { id: target.id, back: true }) }], [t('keep'), () => say('settle', { id: target.id, back: false })])
  }
  drawState()
}
let toasting = 0
function toast(text, label, onclick) {
  $('toast').hidden = false
  $('toast').replaceChildren(make('span', {}, text), label ? make('button', { type: 'button', className: 'button quiet', onclick: () => { $('toast').hidden = true; onclick() } }, label) : null)
  clearTimeout(toasting)
  toasting = setTimeout(() => ($('toast').hidden = true), 8000)
}

// ---- What the script says

kettu.onMessage((message) => {
  const target = message.key ? docs.get(message.key) : message.id ? docs.get(message.id) : null
  switch (message.type) {
    case 'state': {
      const first = state === null
      state = { notes: message.notes, projects: message.projects }
      if (first) {
        drawFilter()
        if (message.front && [...$('filter').options].some(({ value }) => value === message.front)) $('filter').value = message.front
        const { note, new: fresh } = kettu.params
        if (note) open(note)
        else if (fresh) create()
      } else drawFilter()
      for (const one of [...docs.values()]) {
        const note = noteOf(one)
        if (note && note.rev > one.rev && one.sent === null && !one.other) say('read', { id: one.id })
        else if (!note && one.id !== null && one.sent === null && one.base !== null) {
          docs.delete(one.key)
          if (one === doc) {
            doc = null
            close()
            if (one.text !== one.base) toast(t('gone'))
          }
        }
      }
      if ($('search').value.trim()) look()
      drawList()
      drawNote()
      break
    }
    case 'note':
      if (target && target.sent === null) meet(target, message.rev, message.text)
      break
    case 'added':
      if (!target) break
      Object.assign(target, { id: message.id, rev: message.rev, base: target.sent, sent: null })
      docs.delete(target.key)
      target.key = message.id
      docs.set(target.key, target)
      send(target)
      drawList()
      if (target === doc) drawNote()
      break
    case 'saved':
      if (!target) break
      Object.assign(target, { rev: message.rev, base: target.sent ?? target.base, sent: null })
      send(target)
      drawState()
      break
    case 'changed':
      if (target) meet(target, message.rev, message.text)
      break
    case 'removed':
      toast(t('removed', { title: message.title || t('untitled') }), t('undo'), () => say('restore', { id: message.id }))
      break
    case 'found':
      if (message.query !== $('search').value.trim()) break
      found = message
      drawList()
      break
    case 'link':
      toast(t('address', { url: message.url }))
      break
    case 'error':
      if (target) target.sent = null
      if (message.gone && target && target === doc) {
        docs.delete(target.key)
        doc = null
        close()
      }
      toast(message.text)
      break
  }
})

// ---- What the user does

function look() {
  say('search', { query: $('search').value.trim() })
}
let looking = 0
$('search').oninput = () => {
  clearTimeout(looking)
  if ($('search').value.trim()) looking = setTimeout(look, 200)
  else drawList()
}
$('filter').onchange = drawList
$('new').onclick = create
$('back').onclick = close
$('place').onchange = () => {
  if (doc.id === null) doc.project = $('place').value
  else say('set', { id: doc.id, project: $('place').value })
}
$('mode').onclick = () => {
  reading = !reading
  drawNote()
  if (!reading) $('text').focus()
}
$('pin').onclick = () => say('set', { id: doc.id, pinned: noteOf(doc)?.pinned !== true })
$('copy').onclick = () => {
  // A page may not write to the clipboard by itself, but may copy what is selected.
  const field = make('textarea', { value: doc.text, className: 'away' })
  document.body.append(field)
  field.select()
  if (document.execCommand('copy')) toast(t('copied'))
  field.remove()
}
$('remove').onclick = () => {
  const { id, key } = doc
  clearTimeout(doc.timer)
  docs.delete(key)
  doc = null
  close()
  say('remove', { id })
}
$('text').oninput = () => changed(doc, $('text').value)
$('text').onblur = () => doc && send(doc)
$('text').onkeydown = (event) => {
  const field = $('text')
  const start = field.value.lastIndexOf('\n', field.selectionStart - 1) + 1
  const item = /^(\s*)([-*+]|(\d{1,9})([.)]))(\s+)(\[[ xX]\]\s+)?/.exec(field.value.slice(start, field.selectionStart))
  if (event.isComposing || !item) return
  if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && field.selectionStart === field.selectionEnd) {
    event.preventDefault()
    const end = field.value.indexOf('\n', field.selectionStart)
    const line = field.value.slice(start, end < 0 ? undefined : end)
    if (line.trim() === item[0].trim()) {
      // Return in an empty item ends the list, with an empty line as Markdown wants it.
      field.setSelectionRange(start, start + line.length)
      document.execCommand('insertText', false, '\n')
    } else document.execCommand('insertText', false, `\n${item[1]}${item[3] ? `${Number(item[3]) + 1}${item[4]}` : item[2]}${item[5]}${item[6] ? '[ ] ' : ''}`)
  } else if (event.key === 'Tab') {
    event.preventDefault()
    const caret = field.selectionStart
    if (!event.shiftKey) {
      field.setSelectionRange(start, start)
      document.execCommand('insertText', false, '  ')
      field.setSelectionRange(caret + 2, caret + 2)
    } else if (item[1]) {
      const less = Math.min(2, item[1].length)
      field.setSelectionRange(start, start + less)
      document.execCommand('delete')
      field.setSelectionRange(caret - less, caret - less)
    }
  }
}
$('reading').addEventListener('click', (event) => {
  const link = event.target.closest?.('a')
  if (link) {
    event.preventDefault()
    say('link', { url: link.getAttribute('href') })
  }
})
$('reading').addEventListener('change', (event) => {
  if (event.target.dataset.line === undefined) return
  put(doc, tick(doc.text, Number(event.target.dataset.line), event.target.checked))
  send(doc)
})
addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && doc) $('mode').click()
})
addEventListener('pagehide', leave)

function name() {
  $('search').placeholder = t('search')
  $('search').setAttribute('aria-label', t('search'))
  $('filter').setAttribute('aria-label', t('project'))
  $('place').setAttribute('aria-label', t('project'))
  $('new').replaceChildren(icon('plus'), t('add'))
  $('text').placeholder = t('hint')
  $('nothing').textContent = t('nothing')
  for (const id of ['back', 'pin', 'copy', 'remove']) {
    $(id).replaceChildren(icon(id))
    $(id).title = t(id)
    $(id).setAttribute('aria-label', t(id))
  }
  if (state) drawFilter()
  drawList()
  drawNote()
}
kettu.onLocale(name)
name()
say('open')
