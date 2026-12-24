// Draws a notebook as it was saved. Nothing in it runs, and nothing of it is changed.

import { clean } from './clean.js'
import { pieces } from './code.js'
import katex from './katex/katex.js'
import { markdown } from './markdown.js'
import { pick, readNotebook } from './notebook.js'
import { parts, plain, settled } from './terminal.js'

const TEXT = {
  en: {
    loading: 'Reading the notebook…', outline: 'Outline', hideCode: 'Hide code', cells: '{count} cells', cell: '1 cell', errors: '{count} errors', error: '1 error', nextError: 'Go to the next error',
    copy: 'Copy', copied: 'Copied', close: 'Close', all: 'Show all {count} lines', less: 'Show less', cut: 'The first {count} characters are shown.', code: 'Code', output: 'Output', hidden: '{what}, hidden in the notebook',
    live: 'This result is interactive. It can only be used in Jupyter.', unknown: 'This result is of a kind that cannot be shown here: {kinds}', web: 'Picture on the web: {address}', missing: 'Picture not found: {address}', picture: 'Picture {count}', zoom: 'Click to see it in its own size',
    empty: 'This notebook is empty', emptyText: 'Its cells will show here once it has some.', broken: 'This file is not a complete notebook', brokenText: 'It could not be read: {detail}. Choose Kettu in the menu above to look at its text.',
    other: 'This file is not a Jupyter notebook', otherText: 'It has no cells. Choose Kettu in the menu above to look at its text.', failed: 'The notebook could not be read',
  },
  'zh-CN': {
    loading: '正在读取 Notebook…', outline: '目录', hideCode: '隐藏代码', cells: '{count} 个单元格', cell: '1 个单元格', errors: '{count} 个报错', error: '1 个报错', nextError: '跳到下一个报错',
    copy: '复制', copied: '已复制', close: '关闭', all: '显示全部 {count} 行', less: '收起', cut: '只显示前 {count} 个字符。', code: '代码', output: '输出', hidden: '{what}（在 Notebook 里已隐藏）',
    live: '这是可交互的结果，只能在 Jupyter 里操作。', unknown: '这种结果没法在这里显示：{kinds}', web: '网络图片：{address}', missing: '找不到图片：{address}', picture: '图 {count}', zoom: '点击查看原始大小',
    empty: '这个 Notebook 还是空的', emptyText: '有内容之后会显示在这里。', broken: '这个文件不是完整的 Notebook', brokenText: '无法读取：{detail}。可以在上方菜单里选择 Kettu 查看它的文本。',
    other: '这个文件不是 Jupyter Notebook', otherText: '里面没有单元格。可以在上方菜单里选择 Kettu 查看它的文本。', failed: '无法读取这个 Notebook',
  },
}
/** Lines of an output shown before the reader asks for more. */
const LINES = 30
const MOST_CHARACTERS = 500_000
/** Cells drawn in one go, so that a long notebook shows its start at once. */
const AT_ONCE = 30

const t = (key, values = {}) => (TEXT[kettu.locale] ?? TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => values[name] ?? '')
const figure = (value) => value.toLocaleString(kettu.locale)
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

let notebook = null
/** Where the reader was and what they chose, which the script keeps while Kettu runs. */
let place = { cell: 0, code: true, outline: null }
let drawing = 0

// ---- Pieces

function formula(target, tex, display) {
  try {
    katex.render(tex, target, { displayMode: display, throwOnError: false, errorColor: 'var(--danger)', strict: 'ignore', trust: false, output: 'htmlAndMathml' })
  } catch {
    target.textContent = tex
  }
}

const nameOf = (id) => `n-${id}`

function prose(source, attachments = {}) {
  const { html, formulas } = markdown(source)
  const body = make('div', { className: 'prose' })
  body.append(clean(html, { id: nameOf }))
  for (const target of body.querySelectorAll('[data-formula]')) {
    const { tex, display } = formulas[Number(target.dataset.formula)] ?? {}
    if (tex !== undefined) formula(target, tex, display)
  }
  for (const block of body.querySelectorAll('pre[data-language] > code')) block.replaceChildren(...coloured(block.textContent, block.parentElement.dataset.language || 'text'))
  for (const table of body.querySelectorAll('table')) {
    const scroll = make('div', { className: 'wide' })
    table.replaceWith(scroll)
    scroll.append(table)
  }
  for (const image of body.querySelectorAll('img[data-src]')) picture(image, attachments)
  return body
}

/** Pictures a Markdown cell names: one kept in the cell, or a file beside the notebook. */
function picture(image, attachments) {
  const address = image.dataset.src
  const shows = (text) => image.replaceWith(make('span', { className: 'note' }, image.alt ? `${image.alt} · ${text}` : text))
  if (address.startsWith('attachment:')) {
    const name = address.slice('attachment:'.length)
    const kept = attachments[name] ?? attachments[decoded(name)]
    const [mime, data] = Object.entries(kept ?? {}).find(([type]) => type.startsWith('image/')) ?? []
    if (mime) image.src = `data:${mime};base64,${data}`
    else shows(t('missing', { address: name }))
  } else if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(address)) shows(t('web', { address }))
  else beside(decoded(address.split(/[?#]/)[0])).then((data) => (data ? (image.src = data) : shows(t('missing', { address }))))
}
function decoded(text) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** Files beside the notebook, asked for one after the other and once each. */
const files = new Map()
let queue = Promise.resolve()
const waiting = new Map()
function beside(path) {
  if (!files.has(path)) {
    const answer = queue.then(
      () =>
        new Promise((resolve) => {
          waiting.set(path, { resolve, data: '' })
          kettu.postMessage({ type: 'image', path })
        }),
    )
    queue = answer
    files.set(path, answer)
  }
  return files.get(path)
}

const coloured = (code, language) => pieces(code, language).map(({ text, kind }) => (kind ? make('span', { className: `k-${kind}` }, text) : text))

const NAMED = { red: '--danger', green: '--success', yellow: '--warning', blue: '--primary-foreground', magenta: '--merged', cyan: '--agent-teal', black: '--text-primary', white: '--text-tertiary' }
/** The colours of a terminal in the theme's own, and any other one near enough to the text to be read on its ground. */
const inkOf = ({ name, rgb }) => (name ? `var(${NAMED[name]})` : `color-mix(in oklab, rgb(${rgb.join(' ')}) 65%, var(--text-primary))`)
const groundOf = ({ name, rgb }) => `color-mix(in oklab, ${name ? `var(${NAMED[name]})` : `rgb(${rgb.join(' ')})`} 22%, transparent)`
const terminal = (text) =>
  parts(text).map(({ text: piece, fg, bg, bold, dim, italic, underline }) => {
    if (!fg && !bg && !bold && !dim && !italic && !underline) return piece
    const span = make('span', {}, piece)
    if (fg) span.style.color = inkOf(fg)
    if (bg) span.style.background = groundOf(bg)
    if (bold) span.style.fontWeight = '600'
    if (dim) span.style.opacity = '0.7'
    if (italic) span.style.fontStyle = 'italic'
    if (underline) span.style.textDecoration = 'underline'
    return span
  })

/** A text output: its first lines, and the rest when asked for. */
function lines(text, className, draw = (part) => [part]) {
  const whole = text.replace(/\n+$/, '')
  const all = whole.split('\n')
  const box = make('div', { className: 'text' })
  const pre = make('pre', { className })
  box.append(pre)
  const show = (every) => pre.replaceChildren(...draw(every ? whole.slice(0, MOST_CHARACTERS) : all.slice(0, LINES).join('\n').slice(0, MOST_CHARACTERS)))
  const long = all.length > LINES + 5
  show(!long)
  if (whole.length > MOST_CHARACTERS) box.append(make('p', { className: 'note' }, t('cut', { count: figure(MOST_CHARACTERS) })))
  if (long) {
    const more = make('button', { type: 'button', className: 'more', 'aria-expanded': 'false' }, t('all', { count: figure(all.length) }))
    more.onclick = () => {
      const every = more.getAttribute('aria-expanded') === 'false'
      more.setAttribute('aria-expanded', String(every))
      more.textContent = every ? t('less') : t('all', { count: figure(all.length) })
      show(every)
      if (!every) box.scrollIntoView({ block: 'nearest' })
    }
    box.append(more)
  }
  return box
}

const SHADOW = `
  :host { display: block; }
  .page { contain: layout paint; overflow: auto; max-height: 40rem; }
  table { border-collapse: collapse; font-size: 0.95em; font-variant-numeric: tabular-nums; }
  :is(table, th, td) { border: 0 solid var(--border-subtle); }
  :is(th, td) { padding: 0.3em 0.7em; text-align: right; vertical-align: top; }
  thead { border-bottom: 1px solid var(--border-strong); }
  tbody tr:nth-child(even) { background: var(--bg-subtle); }
  img { max-width: 100%; }
  pre { font-family: var(--font-mono); }
  [data-href] { color: var(--primary-foreground); cursor: pointer; text-decoration: underline; }
`
/** HTML a program made, in a tree of its own, so that its styles stay in it. */
function html(source) {
  const host = make('div', { className: 'html' })
  const page = make('div', { className: 'page' })
  page.append(clean(source, { own: true }))
  host.attachShadow({ mode: 'open' }).append(make('style', {}, SHADOW), page)
  page.addEventListener('click', follow)
  page.addEventListener('keydown', (event) => event.key === 'Enter' && follow(event))
  return host
}

let pictures = 0
function image(mime, value, meta) {
  pictures += 1
  const svg = mime === 'image/svg+xml' && !/^[\w+/=\s]+$/.test(value)
  const size = meta?.[mime] ?? meta ?? {}
  const element = make('img', { alt: t('picture', { count: pictures }), title: t('zoom'), src: svg ? `data:${mime},${encodeURIComponent(value)}` : `data:${mime};base64,${value.replace(/\s/g, '')}` })
  if (Number(size.width) > 0) element.width = Number(size.width)
  if (Number(size.height) > 0) element.height = Number(size.height)
  const frame = make('button', { type: 'button', className: size.needs_background === 'dark' ? 'picture dark' : 'picture', 'aria-pressed': 'false' }, element)
  frame.onclick = () => frame.setAttribute('aria-pressed', String(frame.getAttribute('aria-pressed') === 'false'))
  return frame
}

function outputOf(output) {
  if (output.kind === 'stream') return lines(settled(output.text), output.name === 'stderr' ? 'stream stderr' : 'stream', terminal)
  if (output.kind === 'error') {
    const all = settled(output.trace).split('\n')
    // Python starts with a line of dashes and the error's name, which stands above it here.
    while (all.length && /^-{20,}$|\s{3}Traceback \(most recent call last\)$/.test(plain(all[0]))) all.shift()
    const trace = all.join('\n')
    return make('div', { className: 'failure' }, make('strong', {}, output.name, output.value ? `: ${output.value.split('\n')[0].slice(0, 300)}` : ''), trace.trim() ? lines(trace, 'stream trace', terminal) : null)
  }
  const { mime, value, live } = pick(output)
  const hint = live ? make('p', { className: 'note' }, t('live')) : null
  if (mime === null) return hint ?? (Object.keys(output.data).length ? make('p', { className: 'note' }, t('unknown', { kinds: Object.keys(output.data).join(', ') })) : null)
  if (mime === 'text/html') return html(value)
  if (mime === 'text/markdown') return prose(value)
  if (mime.startsWith('image/')) return image(mime, value, output.meta)
  if (mime === 'text/latex') {
    const inner = /^\s*(\$\$?|\\\[|\\\()([^]*?)(\$\$?|\\\]|\\\))\s*$/.exec(value)
    if (!inner && !/^\s*\\begin/.test(value)) return prose(value)
    const body = make('div', { className: 'prose' })
    formula(body, (inner ? inner[2] : value).replace(/^\\displaystyle\b/, ''), true)
    return body
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return make('div', {}, hint, lines(settled(text), 'stream', mime === 'text/plain' ? terminal : (part) => coloured(part, 'json')))
}

/** A button that copies a text: a page may not write to the clipboard by itself, but may copy what is selected. */
function copyButton(target) {
  const button = make('button', { type: 'button', className: 'copy' }, t('copy'))
  button.onclick = () => {
    getSelection().selectAllChildren(target)
    if (document.execCommand('copy')) button.textContent = t('copied')
    getSelection().removeAllRanges()
    setTimeout(() => (button.textContent = t('copy')), 1500)
  }
  return button
}

const folded = (hidden, what, body) => (hidden ? make('details', {}, make('summary', {}, t('hidden', { what: t(what) })), body) : body)

function cellOf(cell, index) {
  const section = make('section', { className: `cell ${cell.kind}` })
  section.dataset.index = index
  if (cell.kind === 'markdown') section.append(prose(cell.source, cell.attachments))
  else if (cell.kind === 'raw') section.append(make('pre', { className: 'raw' }, cell.source))
  else {
    if (cell.source.trim()) {
      const code = make('code', {}, ...coloured(cell.source, notebook.language))
      section.append(
        make('div', { className: 'source' }, make('span', { className: 'count', 'aria-hidden': 'true' }, cell.count === null ? '' : String(cell.count)), folded(cell.sourceHidden, 'code', make('div', { className: 'code-box' }, make('pre', {}, code), copyButton(code)))),
      )
    }
    const outputs = cell.outputs.map(outputOf).filter(Boolean)
    if (outputs.length) section.append(folded(cell.outputsHidden, 'output', make('div', { className: 'outputs' }, ...outputs)))
    if (cell.outputs.some(({ kind }) => kind === 'error')) section.dataset.failed = ''
    if (!outputs.length) section.classList.add('silent')
  }
  return section
}

// ---- The page

function says(title, text = '', className = 'state') {
  $('bar').hidden = true
  $('outline').hidden = true
  $('cells').replaceChildren(make('div', { className, role: className === 'state' ? 'status' : 'alert' }, make('strong', {}, title), text ? make('p', {}, text) : null))
}

function drawBar() {
  const count = notebook.cells.length
  const errors = notebook.cells.filter(({ outputs }) => outputs?.some(({ kind }) => kind === 'error')).length
  $('bar').hidden = false
  $('about').textContent = `${notebook.kernel} · ${count === 1 ? t('cell') : t('cells', { count: figure(count) })}`
  $('errors').hidden = errors === 0
  $('errors').textContent = errors === 1 ? t('error') : t('errors', { count: figure(errors) })
  $('errors').title = t('nextError')
  $('outline-button').textContent = t('outline')
  $('code-button').textContent = t('hideCode')
  $('code-button').hidden = !notebook.cells.some(({ kind }) => kind === 'code')
  $('code-button').setAttribute('aria-pressed', String(!place.code))
  $('cells').classList.toggle('no-code', !place.code)
}

function drawOutline() {
  const headings = [...$('cells').querySelectorAll('.markdown :is(h1, h2, h3, h4)')].filter((heading) => heading.textContent.trim())
  const top = Math.min(...headings.map(({ localName }) => Number(localName[1])))
  $('outline-button').hidden = headings.length < 2
  $('outline').replaceChildren(
    ...headings.map((heading) => {
      const entry = make('button', { type: 'button', onclick: () => jump(heading) }, plainOf(heading))
      entry.style.paddingInlineStart = `${0.6 + (Number(heading.localName[1]) - top) * 0.8}rem`
      return entry
    }),
  )
  const shown = headings.length >= 2 && (place.outline ?? innerWidth >= 900)
  $('outline').hidden = !shown
  $('outline-button').setAttribute('aria-expanded', String(shown))
}
const over = () => matchMedia('(max-width: 560px)').matches
/** Where there is no room beside the cells the outline lies over them, and is in the way once it was used. */
function jump(heading) {
  if (over()) closeOutline()
  goTo(heading)
}
function closeOutline() {
  place.outline = false
  drawOutline()
  keep()
}
/** A heading's text, with a formula once and not also as it is written for a screen reader. */
function plainOf(heading) {
  const copy = heading.cloneNode(true)
  for (const math of copy.querySelectorAll('.katex-mathml')) math.remove()
  return copy.textContent.trim()
}

/** Cells out of sight have a guessed height, so where one stands is known only once those around it are drawn. */
function goTo(element) {
  element.scrollIntoView({ block: 'start' })
  requestAnimationFrame(() => element.scrollIntoView({ block: 'start' }))
}

function draw() {
  drawing += 1
  const mine = drawing
  const target = place.cell
  pictures = 0
  drawBar()
  if (notebook.cells.length === 0) return says(t('empty'), t('emptyText'))
  $('cells').replaceChildren()
  let index = 0
  const next = () => {
    if (mine !== drawing) return
    const until = Math.min(notebook.cells.length, index + (index === 0 ? Math.max(AT_ONCE, target + 5) : AT_ONCE))
    for (; index < until; index += 1) $('cells').append(guarded(notebook.cells[index], index))
    if (until === notebook.cells.length) drawOutline()
    else setTimeout(next)
    if (target > 0 && until <= Math.max(AT_ONCE, target + 5)) goTo($('cells').children[target])
  }
  next()
}
/** One cell that cannot be drawn does not take the others with it. */
function guarded(cell, index) {
  try {
    return cellOf(cell, index)
  } catch (error) {
    console.error(`cell ${index + 1}: ${error.message}`)
    return make('section', { className: 'cell raw' }, make('pre', { className: 'raw' }, cell.source))
  }
}

// ---- What the reader does

function follow(event) {
  const link = event.target.closest?.('[data-href]')
  if (!link) return
  event.preventDefault()
  const { href } = link.dataset
  if (!href.startsWith('#')) return kettu.postMessage({ type: 'link', url: href })
  const wanted = document.getElementById(nameOf(href.slice(1))) ?? document.getElementById(nameOf(decoded(href.slice(1))))
  if (wanted) goTo(wanted)
}
$('cells').addEventListener('click', follow)
$('cells').addEventListener('keydown', (event) => event.key === 'Enter' && follow(event))

/** A link that could not be opened from here, to copy. */
function showLink(url) {
  const address = make('span', {}, url)
  const close = make('button', { type: 'button', className: 'button', onclick: () => ($('link').hidden = true) }, t('close'))
  const copy = copyButton(address)
  copy.className = 'button'
  $('link').replaceChildren(address, copy, close)
  $('link').hidden = false
}

const keep = () => kettu.postMessage({ type: 'place', place })
$('outline-button').onclick = () => {
  place.outline = $('outline').hidden
  drawOutline()
  keep()
}
$('code-button').onclick = () => {
  place.code = !place.code
  drawBar()
  keep()
}
$('errors').onclick = () => {
  const failed = [...document.querySelectorAll('[data-failed]')]
  const top = $('cells').getBoundingClientRect().top
  goTo(failed.find((cell) => cell.getBoundingClientRect().top > top + 5) ?? failed[0])
}
$('cells').addEventListener('pointerdown', () => over() && !$('outline').hidden && closeOutline())
document.addEventListener('keydown', (event) => event.key === 'Escape' && over() && !$('outline').hidden && closeOutline())
let resting
$('cells').addEventListener('scroll', () => {
  clearTimeout(resting)
  resting = setTimeout(() => {
    const top = $('cells').getBoundingClientRect().top
    const first = [...$('cells').children].findIndex((cell) => cell.getBoundingClientRect().bottom > top + 1)
    if (first < 0 || !notebook || first === place.cell) return
    place.cell = first
    keep()
  }, 700)
})

// ---- What the script says

let received = []
kettu.onMessage((message) => {
  if (message.type === 'part') {
    if (message.first) received = []
    received.push(message.text)
    if (message.place) place = { ...place, ...message.place }
    if (!message.last) return
    const text = received.join('')
    received = []
    try {
      notebook = readNotebook(text)
      place.cell = Math.min(place.cell, Math.max(0, notebook.cells.length - 1))
      draw()
    } catch (error) {
      notebook = null
      if (!error.kind) throw error
      says(t(error.kind), t(`${error.kind}Text`, { detail: error.detail.slice(0, 200) }), error.kind === 'empty' ? 'state' : 'state failed')
    }
  } else if (message.type === 'image') {
    const wanted = waiting.get(message.path)
    if (!wanted) return
    wanted.data += message.base64 ?? ''
    if (!message.last) return
    waiting.delete(message.path)
    wanted.resolve(message.mime ? `data:${message.mime};base64,${wanted.data}` : null)
  } else if (message.type === 'link') showLink(message.url)
  else if (message.type === 'error') says(t('failed'), message.text, 'state failed')
})
kettu.onLocale(() => notebook && draw())

says(t('loading'))
kettu.postMessage({ type: 'open' })
