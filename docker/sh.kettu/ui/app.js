// Shows a container's log as it is written. The script reads it; this page keeps the last lines.

import { parts, plain } from './terminal.js'

const TEXT = {
  en: {
    filter: 'Show lines with…', times: 'Times', wrap: 'Wrap', clear: 'Clear', down: 'To the end', downNew: '{count} new lines', reading: 'Reading the log…', none: 'It has written nothing yet', noMatch: 'No line has this',
    end: 'The container has stopped writing.', again: 'Read again', error: 'The log could not be read',
  },
  'zh-CN': {
    filter: '只看包含文字的行…', times: '时间', wrap: '自动换行', clear: '清空', down: '跳到末尾', downNew: '{count} 行新日志', reading: '正在读取日志…', none: '还没有任何输出', noMatch: '没有包含这段文字的行',
    end: '容器已停止输出。', again: '重新读取', error: '无法读取日志',
  },
}
/** Lines kept: more of them make the page slow, and `docker logs` has the rest. */
const MOST = 5000
const MOST_IN_A_LINE = 5000

const t = (key, values = {}) => (TEXT[kettu.locale] ?? TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => values[name] ?? '')
const $ = (id) => document.getElementById(id)

/** @type {{ at: string, text: string, plain: string, element: HTMLElement }[]} */
let lines = []
let following = true
let unseen = 0
let read = false

const NAMED = { red: '--danger', green: '--success', yellow: '--warning', blue: '--primary-foreground', magenta: '--merged', cyan: '--agent-teal', black: '--text-primary', white: '--text-tertiary' }
const inkOf = ({ name, rgb }) => (name ? `var(${NAMED[name]})` : `color-mix(in oklab, rgb(${rgb.join(' ')}) 65%, var(--text-primary))`)
const groundOf = ({ name, rgb }) => `color-mix(in oklab, ${name ? `var(${NAMED[name]})` : `rgb(${rgb.join(' ')})`} 22%, transparent)`

/** How bad a line says it is, by the word most programs put near its start. */
const levelOf = (text) => /\b(?:(error|err|fatal|critical|panic|emerg|alert|exception)|(warn|warning))\b/i.exec(text.slice(0, 160))

const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const day = new Date().toDateString()
/** The time of day, and the date as well when it was not today. */
function timeOf(at) {
  const time = new Date(at)
  if (Number.isNaN(time.getTime())) return ''
  return `${time.toDateString() === day ? '' : `${time.getMonth() + 1}/${time.getDate()} `}${clock.format(time)}`
}

function lineOf(raw) {
  const space = raw.indexOf(' ')
  const dated = /^\d{4}-\d\d-\d\dT/.test(raw)
  const at = dated ? raw.slice(0, space < 0 ? undefined : space) : ''
  // A program that draws over its line leaves only what stands there in the end.
  const text = (dated ? (space < 0 ? '' : raw.slice(space + 1)) : raw).replace(/\r$/, '').replace(/^.*\r/, '').slice(0, MOST_IN_A_LINE)
  const bare = plain(text)
  const level = levelOf(bare)
  const element = document.createElement('div')
  element.className = level ? `line ${level[1] ? 'bad' : 'warn'}` : 'line'
  const time = document.createElement('time')
  time.textContent = timeOf(at)
  const body = document.createElement('span')
  for (const { text: piece, fg, bg, bold, dim, italic, underline } of parts(text)) {
    if (!fg && !bg && !bold && !dim && !italic && !underline) {
      body.append(piece)
      continue
    }
    const span = document.createElement('span')
    span.textContent = piece
    if (fg) span.style.color = inkOf(fg)
    if (bg) span.style.background = groundOf(bg)
    if (bold) span.style.fontWeight = '600'
    if (dim) span.style.opacity = '0.7'
    if (italic) span.style.fontStyle = 'italic'
    if (underline) span.style.textDecoration = 'underline'
    body.append(span)
  }
  element.append(time, body)
  return { at, text, plain: bare.toLowerCase(), element }
}

const wanted = () => $('filter').value.trim().toLowerCase()
const matches = (line, word) => !word || line.plain.includes(word)

function add(text) {
  const word = wanted()
  let shown = 0
  for (const raw of text.split('\n')) {
    const line = lineOf(raw)
    line.element.hidden = !matches(line, word)
    // What a program writes to its two outputs comes in two streams, each in order.
    let place = lines.length
    while (line.at && place > 0 && lines[place - 1].at > line.at) place -= 1
    if (place === lines.length) $('log').append(line.element)
    else $('log').insertBefore(line.element, lines[place].element)
    lines.splice(place, 0, line)
    if (!line.element.hidden) shown += 1
  }
  for (const line of lines.splice(0, Math.max(0, lines.length - MOST))) line.element.remove()
  if (following) toEnd()
  else unseen += shown
  drawRest()
}

function toEnd() {
  following = true
  unseen = 0
  $('log').scrollTop = $('log').scrollHeight
}
function drawRest() {
  const word = wanted()
  const none = !lines.some((line) => matches(line, word))
  $('empty').hidden = !none
  $('empty').textContent = t(!read ? 'reading' : lines.length === 0 ? 'none' : 'noMatch')
  $('down').hidden = following
  $('down').textContent = unseen ? t('downNew', { count: unseen.toLocaleString(kettu.locale) }) : t('down')
}

function open() {
  lines = []
  read = false
  $('log').replaceChildren()
  $('foot').hidden = true
  toEnd()
  drawRest()
  kettu.postMessage({ type: 'open' })
}

kettu.onMessage((message) => {
  if (message.state) {
    $('state').textContent = message.state.text
    $('state').dataset.tone = message.state.tone
  }
  if (message.type === 'open') {
    $('name').textContent = message.name
    setTimeout(() => {
      read = true
      drawRest()
    }, 1200)
  } else if (message.type === 'lines') {
    read = true
    add(message.text)
  } else if (message.type === 'end' || message.type === 'error') {
    read = true
    $('foot').hidden = false
    $('foot').classList.toggle('failed', message.type === 'error')
    $('note').textContent = message.type === 'end' ? t('end') : `${t('error')}: ${message.text}`
    drawRest()
    if (following) toEnd()
  }
})

/** @param {string} id */
const pressed = (id) => $(id).getAttribute('aria-pressed') === 'true'
function toggle(id, className) {
  $(id).setAttribute('aria-pressed', String(!pressed(id)))
  $('log').classList.toggle(className, pressed(id))
  if (following) toEnd()
}
$('times').onclick = () => toggle('times', 'times')
$('wrap').onclick = () => toggle('wrap', 'wrap')
$('clear').onclick = () => {
  lines = []
  $('log').replaceChildren()
  toEnd()
  drawRest()
}
$('again').onclick = open
$('down').onclick = () => {
  toEnd()
  drawRest()
}
$('filter').oninput = () => {
  const word = wanted()
  for (const line of lines) line.element.hidden = !matches(line, word)
  if (following) toEnd()
  drawRest()
}
$('log').addEventListener('scroll', () => {
  const log = $('log')
  const near = log.scrollHeight - log.scrollTop - log.clientHeight < 24
  if (near === following) return
  following = near
  if (near) unseen = 0
  drawRest()
})
new ResizeObserver(() => following && toEnd()).observe($('log'))

function name() {
  $('filter').placeholder = t('filter')
  $('filter').setAttribute('aria-label', t('filter'))
  for (const id of ['times', 'wrap', 'clear', 'again']) $(id).textContent = t(id)
  drawRest()
}
kettu.onLocale(name)
name()
setInterval(() => kettu.postMessage({ type: 'here' }), 15_000)
open()
