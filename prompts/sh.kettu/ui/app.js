// The prompts' page. It shows what the script keeps, and sends what the user writes a moment after
// each pause; what a prompt says is kept there and not here.
import { examples } from './examples.js'

const TEXT = {
  en: {
    search: 'Search prompts', add: 'New', every: 'Every project', all: 'All prompts', back: 'Back to the list', untitled: 'New prompt', none: 'No prompts yet', noneFound: 'No prompt has these words',
    noneText: 'Save what you keep typing: how to review, how to plan, what to check.', nothing: 'Choose a prompt, or write a new one', examples: 'Examples to start from', project: 'Project',
    title: 'Name', text: 'What should the agent do?', command: 'Command', saving: 'Saving…', saved: 'Saved',
    how: 'Type {usage} in a message, or @ and its name.', howNone: 'With a command you call it with /. Without one, type @ and its name in a message.', howHoles: '{{name}} in the text is filled in when you use it. With a question mark, as in {{name?}}, it may stay empty.', refused: 'Kettu does not offer it with /: {why}',
    pin: 'Keep at the top', unpin: 'No longer keep at the top', copy: 'Copy the text', copied: 'Copied', remove: 'Delete', removed: '“{title}” was deleted', undo: 'Undo', gone: 'This prompt was deleted elsewhere.',
    bring: 'Import', give: 'Copy all', gave: '{count} prompts copied. Paste them into a file, or into Import on another computer.', paste: 'Paste what Copy all gave on another computer.', bringNow: 'Import', cancel: 'Cancel', noPrompts: 'There are no prompts in this text.', brought: '{added} added', broughtSame: '{added} added, {same} already here',
  },
  'zh-CN': {
    search: '搜索提示词', add: '新建', every: '所有项目', all: '全部提示词', back: '返回列表', untitled: '新提示词', none: '还没有提示词', noneFound: '没有包含这些文字的提示词',
    noneText: '把经常输入的内容存下来：怎样审查、怎样规划、要检查什么。', nothing: '选择一条提示词，或新建一条', examples: '可以直接添加的示例', project: '项目',
    title: '名称', text: '想让智能体做什么？', command: '命令', saving: '正在保存…', saved: '已保存',
    how: '在消息里输入 {usage}，或输入 @ 加名称。', howNone: '填写命令后可以用 / 取用。不填时，在消息里输入 @ 加名称。', howHoles: '文字里的 {{name}} 会在使用时填入内容。加上问号写成 {{name?}}，就可以留空。', refused: '不能用 / 取用，原因：{why}',
    pin: '置顶', unpin: '取消置顶', copy: '复制全文', copied: '已复制', remove: '删除', removed: '已删除「{title}」', undo: '撤销', gone: '这条提示词已在别处被删除。',
    bring: '导入', give: '全部复制', gave: '已复制 {count} 条提示词。可以粘贴到文件里，或粘贴到另一台电脑的「导入」中。', paste: '粘贴在另一台电脑上用「全部复制」得到的内容。', bringNow: '导入', cancel: '取消', noPrompts: '这段文字里没有提示词。', brought: '已添加 {added} 条', broughtSame: '已添加 {added} 条，另外 {same} 条原来就有',
  },
}
const t = (key, values = {}) => (TEXT[kettu.locale] ?? TEXT.en)[key].replace(/(?<!\{)\{(\w+)\}(?!\})/g, (_all, name) => values[name] ?? '')
const ICONS = {
  plus: 'M12 5v14M5 12h14',
  back: 'M15 6l-6 6 6 6',
  pin: 'M9 4h6l-1 6 3 3v2H7v-2l3-3-1-6zM12 15v5',
  copy: 'M9 9h10v10H9zM15 9V5H5v10h4',
  remove: 'M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10.5 11v5M13.5 11v5',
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
const say = (type, more = {}) => kettu.postMessage({ type, ...more })

/**
 * A prompt that was opened here. `unsent` holds the fields the script does not have yet, and `sent`
 * is whether some are on their way there.
 * @typedef {{ key: string, id: string | null, fields: { title: string, text: string, command: string, project: string }, unsent: Set<string>, sent: string[] | null, problem: string, timer: number }} Doc
 */
/** @type {{ prompts: any[], projects: { key: string, name: string }[] } | null} */
let state = null
/** @type {Map<string, Doc>} */
const docs = new Map()
/** @type {Doc | null} */
let doc = null
let count = 0

// ---- Writing

/** @param {Doc} target @param {string} field @param {string} value @param {number} [after] */
function change(target, field, value, after = SAVE_AFTER) {
  target.fields[field] = value
  target.unsent.add(field)
  if (field === 'command') target.problem = ''
  clearTimeout(target.timer)
  target.timer = setTimeout(() => send(target), after)
  drawState()
}
/** Sends what is not saved yet, one change at a time. @param {Doc} target */
function send(target) {
  clearTimeout(target.timer)
  if (target.sent || target.unsent.size === 0) return
  if (target.id === null && !target.fields.text.trim()) return
  target.sent = target.id === null ? Object.keys(target.fields) : [...target.unsent]
  target.unsent.clear()
  const fields = Object.fromEntries(target.sent.map((name) => [name, target.fields[name]]))
  if (target.id === null) say('add', { key: target.key, fields })
  else say('save', { id: target.id, key: target.key, fields })
  drawState()
}

/** @param {any} prompt */
const docOf = (prompt) => ({ key: prompt.id, id: prompt.id, fields: { title: prompt.title, text: prompt.text, command: prompt.command, project: prompt.project ?? '' }, unsent: new Set(), sent: null, problem: '', timer: 0 })
function open(id) {
  const prompt = state?.prompts.find((one) => one.id === id)
  if (!prompt) return
  leave()
  doc = docs.get(id) ?? docOf(prompt)
  docs.set(id, doc)
  shown()
}
function create(fields = {}) {
  leave()
  const filter = $('filter').value
  const key = `new-${(count += 1)}`
  doc = { key, id: null, fields: { title: '', text: '', command: '', project: filter && filter !== '-' ? filter : '', ...fields }, unsent: new Set(), sent: null, problem: '', timer: 0 }
  docs.set(key, doc)
  shown()
  if (doc.fields.text) {
    doc.unsent.add('text')
    send(doc)
  } else $('title').focus()
}
function shown() {
  document.body.dataset.shows = 'prompt'
  for (const field of ['title', 'text', 'command']) $(field).value = doc.fields[field]
  $('text').scrollTop = 0
  drawList()
  drawPrompt()
}
/** Leaves a prompt: it is saved at once, and one without a word is forgotten. */
function leave() {
  if (!doc) return
  if (!doc.problem && $('command').value !== doc.fields.command) change(doc, 'command', $('command').value)
  send(doc)
  if (!doc.sent && doc.unsent.size === 0) docs.delete(doc.key)
  else if (doc.id === null && !doc.fields.text.trim()) docs.delete(doc.key)
  doc = null
}
function close() {
  leave()
  document.body.dataset.shows = 'list'
  drawList()
  drawPrompt()
}

// ---- What is shown

const promptOf = (target) => state?.prompts.find(({ id }) => id === target?.id) ?? null
function usageOf({ command, holes }) {
  return [`/${command}`, ...holes.map(({ name, required }) => (required ? `<${name}>` : `[${name}]`))].join(' ')
}
function visible() {
  const filter = $('filter').value
  const wanted = $('search').value.toLowerCase().split(/\s+/).filter(Boolean)
  const near = state.prompts.filter(({ project }) => (filter === '-' ? project === null : filter === '' || project === null || project === filter))
  const has = (text) => wanted.every((word) => text.toLowerCase().includes(word))
  const inName = near.filter(({ name, command }) => has(`${name} ${command}`))
  return wanted.length ? [...inName, ...near.filter((one) => !inName.includes(one) && has(`${one.name} ${one.command} ${one.text} ${one.projectName ?? ''}`))] : near
}
function drawList() {
  if (!state) return
  const filter = $('filter').value
  const prompts = visible()
  const focused = document.activeElement?.closest?.('#list li')
  const place = focused ? [...$('list').children].indexOf(focused) : -1
  const top = $('scroll').scrollTop
  $('list').replaceChildren(
    ...prompts.map((prompt) => {
      const chips = [
        prompt.command && !prompt.refused ? make('span', { className: 'chip mono' }, `/${prompt.command}`) : null,
        prompt.pinned ? make('span', { className: 'chip mark', title: t('pin') }, icon('pin')) : null,
        prompt.project && prompt.project !== filter ? make('span', { className: 'chip' }, prompt.projectName) : null,
      ].filter(Boolean)
      return make('li', {}, make('button', { type: 'button', className: 'prompt', onclick: () => open(prompt.id), 'aria-current': String(doc?.id === prompt.id) }, make('span', { className: 'title' }, prompt.name || t('untitled')), prompt.line ? make('span', { className: 'line' }, prompt.line) : null, chips.length ? make('span', { className: 'chips' }, ...chips) : null))
    }),
  )
  if (place >= 0) $('list').children[place]?.querySelector('button')?.focus()
  $('none').hidden = prompts.length > 0
  if (!prompts.length) $('none').replaceChildren(...($('search').value.trim() ? [t('noneFound')] : [make('strong', {}, t('none')), t('noneText')]))
  $('give').hidden = state.prompts.length === 0
  drawExamples()
  $('scroll').scrollTop = top
}
function drawFilter() {
  const chosen = $('filter').value
  const known = new Map(state.projects.map(({ key, name }) => [key, name]))
  // A project that is no longer in Kettu still has its prompts.
  for (const { project, projectName } of state.prompts) if (project && !known.has(project)) known.set(project, projectName)
  const options = (first) => [...first, ...[...known].map(([key, name]) => make('option', { value: key }, name))]
  $('filter').replaceChildren(...options([make('option', { value: '' }, t('all')), make('option', { value: '-' }, t('every'))]))
  $('filter').value = known.has(chosen) || chosen === '-' ? chosen : ''
  $('place').replaceChildren(...options([make('option', { value: '' }, t('every'))]))
}
function drawState() {
  if (!doc) return
  const waits = doc.sent !== null || (doc.unsent.size > 0 && !(doc.id === null && !doc.fields.text.trim()))
  $('state').textContent = doc.id === null && !waits ? '' : doc.problem ? '' : t(waits ? 'saving' : 'saved')
}
function drawPrompt() {
  const prompt = promptOf(doc)
  $('tools').hidden = $('editor').hidden = !doc
  $('nothing').hidden = doc !== null
  if (!doc) return
  $('place').value = doc.fields.project
  // Without a name of its own it goes by its first line.
  $('title').placeholder = prompt?.name || t('title')
  $('pin').hidden = $('copy').hidden = $('remove').hidden = !prompt
  $('pin').setAttribute('aria-pressed', String(prompt?.pinned === true))
  $('pin').title = t(prompt?.pinned ? 'unpin' : 'pin')
  $('pin').setAttribute('aria-label', $('pin').title)
  const why = doc.problem || (prompt?.refused ? t('refused', { why: prompt.refused }) : '')
  const how = prompt?.command && !doc.unsent.has('command') ? t('how', { usage: usageOf(prompt) }) : t('howNone')
  $('how').classList.toggle('problem', why !== '')
  $('how').textContent = why || (prompt?.holes.length ? how : `${how} ${t('howHoles')}`)
  $('command').setAttribute('aria-invalid', String(doc.problem !== ''))
  drawState()
}
function drawExamples() {
  const left = examples(kettu.locale).filter(({ command, title }) => !state.prompts.some((one) => one.command === command || one.title === title))
  $('more').hidden = left.length === 0 || $('search').value.trim() !== ''
  // Open until there is a prompt; after that as the user leaves it.
  if (state.prompts.length === 0) $('more').open = true
  $('examples').replaceChildren(
    ...left.map((example) => make('li', {}, make('button', { type: 'button', className: 'prompt example', onclick: () => create({ ...example, project: '' }) }, make('span', { className: 'title' }, icon('plus'), example.title), make('span', { className: 'line' }, example.text.replace(/\s+/g, ' '))))),
  )
}
let toasting = 0
function toast(text, label, onclick) {
  $('toast').hidden = false
  $('toast').replaceChildren(make('span', {}, text), label ? make('button', { type: 'button', className: 'button quiet', onclick: () => { $('toast').hidden = true; onclick() } }, label) : '')
  clearTimeout(toasting)
  toasting = setTimeout(() => ($('toast').hidden = true), 8000)
}

// ---- What the script says

kettu.onMessage((message) => {
  const target = message.key ? docs.get(message.key) : null
  switch (message.type) {
    case 'state': {
      const first = state === null
      state = { prompts: message.prompts, projects: message.projects }
      drawFilter()
      if (first) {
        if (message.front && [...$('filter').options].some(({ value }) => value === message.front)) $('filter').value = message.front
        const { prompt, query, new: fresh } = kettu.params
        if (query) $('search').value = query
        if (prompt) open(prompt)
        else if (fresh) create()
      } else if (doc?.id && !promptOf(doc) && !doc.sent) {
        docs.delete(doc.key)
        doc = null
        close()
        toast(t('gone'))
      } else if (doc?.id && !doc.sent) {
        // What changed elsewhere, but nothing the user is writing here.
        const { fields } = docOf(promptOf(doc))
        for (const name of Object.keys(fields)) {
          if (doc.unsent.has(name) || doc.fields[name] === fields[name] || (name === 'command' && doc.problem)) continue
          doc.fields[name] = fields[name]
          if (name !== 'project' && $(name) !== document.activeElement) $(name).value = fields[name]
        }
      }
      drawList()
      drawPrompt()
      break
    }
    case 'added':
    case 'saved': {
      if (!target) break
      const wrote = target.sent ?? []
      target.sent = null
      if (message.type === 'added') {
        docs.delete(target.key)
        Object.assign(target, { id: message.id, key: message.id })
        docs.set(target.key, target)
      }
      // The script writes a command its own way: without the slash, in small letters.
      if (wrote.includes('command') && !target.unsent.has('command')) {
        target.fields.command = message.command
        if (target === doc && !target.problem && document.activeElement !== $('command')) $('command').value = message.command
      }
      send(target)
      if (target !== doc && !target.sent && target.unsent.size === 0) docs.delete(target.key)
      drawList()
      drawPrompt()
      break
    }
    case 'removed':
      toast(t('removed', { title: message.title || t('untitled') }), t('undo'), () => say('restore', { id: message.id }))
      break
    case 'brought':
      toast(t(message.same ? 'broughtSame' : 'brought', message))
      break
    case 'error': {
      if (!target) {
        toast(message.text)
        break
      }
      const wrote = target.sent ?? []
      target.sent = null
      if (message.about === 'command' && wrote.includes('command')) {
        // The rest is saved without it, and it stays in its field with what is wrong.
        target.problem = message.text
        const command = target.fields.command
        target.fields.command = promptOf(target)?.command ?? ''
        for (const name of wrote) if (name !== 'command') target.unsent.add(name)
        send(target)
        if (target === doc) {
          $('command').value = command
          drawPrompt()
        } else toast(message.text)
      } else {
        // Kept here, and sent again with the next change.
        for (const name of wrote) target.unsent.add(name)
        if (message.about === 'gone') docs.delete(target.key)
        toast(message.text)
        drawPrompt()
      }
      break
    }
  }
})

// ---- What the user does

$('search').oninput = drawList
$('filter').onchange = drawList
$('new').onclick = () => create()
$('back').onclick = close
$('title').oninput = () => change(doc, 'title', $('title').value)
$('text').oninput = () => change(doc, 'text', $('text').value)
// Only what is finished becomes a command, not each letter on the way there.
$('command').onchange = () => change(doc, 'command', $('command').value, 0)
$('command').oninput = () => {
  if (doc.problem) {
    doc.problem = ''
    drawPrompt()
  }
}
$('command').onkeydown = (event) => {
  if (event.key === 'Enter' && !event.isComposing) $('command').blur()
}
$('title').onkeydown = (event) => {
  if (event.key !== 'Enter' || event.isComposing) return
  event.preventDefault()
  $('text').focus()
}
$('place').onchange = () => change(doc, 'project', $('place').value, 0)
$('pin').onclick = () => say('save', { id: doc.id, fields: { pinned: promptOf(doc)?.pinned !== true } })
function copy(text) {
  // A page may not write to the clipboard by itself, but may copy what is selected.
  const field = make('textarea', { value: text, className: 'away' })
  document.body.append(field)
  field.select()
  const done = document.execCommand('copy')
  field.remove()
  return done
}
$('copy').onclick = () => copy(doc.fields.text) && toast(t('copied'))
$('give').onclick = () => {
  const prompts = state.prompts.map(({ title, command, text, projectName }) => ({ title, ...(command ? { command } : {}), ...(projectName ? { project: projectName } : {}), text }))
  if (copy(JSON.stringify({ prompts }, null, 2))) toast(t('gave', { count: prompts.length }))
}
$('bring').onclick = () => {
  $('paste-field').value = $('paste-problem').textContent = ''
  $('paste').showModal()
}
$('paste-no').onclick = () => $('paste').close()
$('paste').querySelector('form').onsubmit = (event) => {
  event.preventDefault()
  let prompts
  try {
    const given = JSON.parse($('paste-field').value)
    prompts = Array.isArray(given) ? given : given?.prompts
  } catch {
    // Said below, as for a text that is JSON and holds no prompts.
  }
  if (!Array.isArray(prompts) || !prompts.some((one) => typeof one?.text === 'string' && one.text.trim())) {
    $('paste-problem').textContent = t('noPrompts')
    return
  }
  say('bring', { prompts })
  $('paste').close()
}
$('remove').onclick = () => {
  const { id, key } = doc
  clearTimeout(doc.timer)
  docs.delete(key)
  doc = null
  close()
  say('remove', { id })
}
addEventListener('pagehide', leave)

function name() {
  for (const id of ['search', 'text']) $(id).placeholder = t(id)
  for (const [id, key] of [['search', 'search'], ['title', 'title'], ['text', 'text'], ['filter', 'project'], ['place', 'project'], ['paste-field', 'paste']]) $(id).setAttribute('aria-label', t(key))
  $('new').replaceChildren(icon('plus'), t('add'))
  for (const [id, key] of [['command-label', 'command'], ['more-title', 'examples'], ['nothing', 'nothing'], ['bring', 'bring'], ['give', 'give'], ['paste-text', 'paste'], ['paste-no', 'cancel'], ['paste-yes', 'bringNow']]) $(id).textContent = t(key)
  for (const id of ['back', 'pin', 'copy', 'remove']) {
    $(id).replaceChildren(icon(id))
    $(id).title = t(id)
    $(id).setAttribute('aria-label', t(id))
  }
  if (state) drawFilter()
  drawList()
  drawPrompt()
}
kettu.onLocale(name)
name()
say('open')
