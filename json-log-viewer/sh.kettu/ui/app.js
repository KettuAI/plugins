// Draws the file: JSON as a tree or a table, a log by its entries. The script only hands over the
// text; everything else happens here, and nothing of it leaves the page.

import { ARRAY, BROKEN, NUMBER, OBJECT, STRING, WORD, columns, compare, matches, opening, parse, pathOf, position, pretty, preview, rows, tables, tabular, within } from './json.js'
import { List } from './list.js'
import { LEVELS, clock, fieldsOf, matching, reading, timeOf } from './log.js'
import { searchFor, split } from './search.js'
import { parts } from './terminal.js'

const TEXT = {
  en: {
    tree: 'Tree', table: 'Table', log: 'Log', back: 'Back', reading: 'Reading…', readingPart: 'Reading… {part} %', working: 'Working…',
    find: 'Find in keys and values', findRows: 'Find rows', findLog: 'Filter: words, "a phrase", -without', pattern: 'Regular expression', wrong: 'This is no regular expression',
    before: 'Previous match', next: 'Next match', only: 'Only matches', hits: '{at} of {all}', hitsNone: 'No match', shownRows: '{count} of {all} rows', shownEntries: '{count} of {all} entries',
    expand: 'Expand all', collapse: 'Collapse all', toEnd: 'Go to the end',
    error: 'Errors', warn: 'Warnings', info: 'Info', debug: 'Debug', other: 'Other',
    keys: '{count} keys', key: '1 key', items: '{count} items', item: '1 item', characters: '{count} characters', values: '{count} values', valuesOne: '1 value', entries: '{count} entries', entriesOne: '1 entry', lines: '{count} lines', linesOne: '1 line', rowsOf: '{count} rows', rowsOfOne: '1 row', line: 'Line {line}', linesOf: 'Lines {from}–{to}', entry: 'Entry {at}',
    copyPath: 'Copy path', copy: 'Copy', copied: 'Copied', copiedPart: 'Copied the first {count} lines', copyShown: 'Copy the entries shown', openJson: 'Open as JSON', asTable: 'Show as a table', inTree: 'Show in the tree', inLog: 'Show among all entries', whole: 'Full value', close: 'Close',
    empty: 'This file is empty', emptyObject: 'An object without keys', emptyArray: 'A list without items', noMatch: 'Nothing matches', notText: 'This file is not text', cut: 'The first {count} characters',
    mistake: 'Line {line}, column {column}: {what}', part: 'What comes before it is shown.',
    end: 'the text ends too early.', comma: 'a comma or the end of the list is missing.', colon: 'a colon is missing after the key.', keyMissing: 'a key is expected here.', value: 'this is no JSON value.', string: 'the text that starts here has no end.', after: 'there is more after the end of the JSON.',
    broken: '{count} lines are not JSON', brokenOne: '1 line is not JSON', tail: 'The last {part} of {all}', earlier: 'Read more from before', number: 'No.', tables: 'Which table',
  },
  'zh-CN': {
    tree: '树', table: '表格', log: '日志', back: '返回', reading: '正在读取…', readingPart: '正在读取… {part}%', working: '正在处理…',
    find: '查找键和值', findRows: '筛选行', findLog: '筛选：关键词、"完整短语"、-排除', pattern: '正则表达式', wrong: '正则表达式不正确',
    before: '上一处', next: '下一处', only: '只看匹配', hits: '第 {at} 处，共 {all} 处', hitsNone: '没有匹配', shownRows: '{count} / {all} 行', shownEntries: '{count} / {all} 条',
    expand: '全部展开', collapse: '全部收起', toEnd: '跳到末尾',
    error: '错误', warn: '警告', info: '信息', debug: '调试', other: '其他',
    keys: '{count} 个键', key: '1 个键', items: '{count} 项', item: '1 项', characters: '{count} 个字符', values: '{count} 个值', entries: '{count} 条', lines: '{count} 行', rowsOf: '{count} 行', line: '第 {line} 行', linesOf: '第 {from}–{to} 行', entry: '第 {at} 条',
    copyPath: '复制路径', copy: '复制', copied: '已复制', copiedPart: '已复制前 {count} 行', copyShown: '复制筛选出的日志', openJson: '作为 JSON 打开', asTable: '用表格查看', inTree: '在树中查看', inLog: '在完整日志中查看', whole: '完整内容', close: '关闭',
    empty: '这个文件是空的', emptyObject: '没有键的对象', emptyArray: '没有内容的列表', noMatch: '没有匹配的内容', notText: '这个文件不是文本', cut: '只显示前 {count} 个字符',
    mistake: '第 {line} 行第 {column} 列：{what}', part: '下面显示出错位置之前的内容。',
    end: '内容不完整，提前结束了。', comma: '缺少逗号或结束的括号。', colon: '键的后面缺少冒号。', keyMissing: '这里应该是一个键。', value: '这不是 JSON 的值。', string: '从这里开始的文本没有结束的引号。', after: 'JSON 结束后还有多余的内容。',
    broken: '有 {count} 行不是 JSON', tail: '显示最后 {part}，共 {all}', earlier: '再往前读取', number: '序号', tables: '选择表格',
  },
}
const t = (key, values = {}) => (TEXT[kettu.locale] ?? TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => values[name] ?? '')
/** With its number, in the right form of the word. */
const many = (key, count) => t(count === 1 && (TEXT[kettu.locale] ?? TEXT.en)[`${key}One`] ? `${key}One` : key, { count: figure(count) })
const figure = (value) => value.toLocaleString(kettu.locale)
const size = (bytes) => (bytes < 1000 ? `${bytes} B` : bytes < 1_048_576 ? `${(bytes / 1024).toFixed(0)} KB` : bytes < 1_073_741_824 ? `${(bytes / 1_048_576).toFixed(bytes < 10_485_760 ? 1 : 0)} MB` : `${(bytes / 1_073_741_824).toFixed(1)} GB`)
const $ = (id) => document.getElementById(id)
const pause = () => new Promise((resolve) => setTimeout(resolve))

function make(tag, properties = {}, ...children) {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(properties)) {
    if (name.startsWith('aria-') || name === 'role') element.setAttribute(name, value)
    else element[name] = value
  }
  element.append(...children.filter((child) => child !== null && child !== undefined && child !== ''))
  return element
}
const ICONS = {
  back: 'M15 18l-6-6 6-6', before: 'M6 15l6-6 6 6', next: 'M6 9l6 6 6-6', toEnd: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  expand: 'M7 9l5-5 5 5M7 15l5 5 5-5', collapse: 'M7 4l5 5 5-5M7 20l5-5 5 5', close: 'M6 6l12 12M18 6L6 18', only: 'M4 6h16M7 12h10M10 18h4', twist: 'M9 6l6 6-6 6',
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.9', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value)
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  line.setAttribute('d', ICONS[name])
  svg.append(line)
  return svg
}
const picture = (element, name, title) => {
  element.replaceChildren(icon(name))
  element.title = title
  element.setAttribute('aria-label', title)
}

// ---- What is shown

/** The file, and on top of it what was opened out of a text in it. */
const docs = []
let doc = null
/** Where the file came from, for reading more of it. */
let source = { name: '', kind: 'json', size: 0, start: 0, more: false }
/** What the reader had before the page started over. */
let place = null

const list = new List($('list'), $('space'), $('rows'))

function newDoc(title, kind, text) {
  return {
    title, kind, text, tabs: [], tab: 'tree', tree: null, log: null,
    open: null, closed: null, chosen: -1, shown: { size: 0 },
    which: 0, sort: null, find: '', pattern: false, only: true,
    marks: null, hits: null, hit: -1, search: searchFor('', 'phrase'), levels: LEVELS.map(() => false),
    pane: false, tops: {}, headings: [], widths: [], tables: [], busy: false,
  }
}

/** A log is worth its own view when its objects say when or how, and what. */
function toldAsLog(tree) {
  let seen = 0
  let told = 0
  for (let at = 1; at < tree.size && seen < 50; at = tree.next[at]) {
    seen += 1
    const fields = tree.kind[at] === OBJECT ? fieldsOf(tree.raw(at)) : null
    if (fields && fields.says && (fields.level !== 'other' || fields.time)) told += 1
  }
  return seen > 0 && told * 2 > seen
}
function treeOf(target) {
  if (!target.tree) {
    target.tree = parse(target.text, target.kind !== 'json')
    target.open = opening(target.tree)
    target.closed = new Uint8Array(target.tree.size)
    target.tables = tables(target.tree)
    target.which = target.tables[0] ?? -1
  }
  return target.tree
}
async function logOf(target) {
  if (target.log) return target.log
  const steps = reading(target.text)
  let until = performance.now() + 30
  for (;;) {
    const step = steps.next()
    if (step.done) return (target.log = step.value)
    if (performance.now() > until) {
      await pause()
      until = performance.now() + 30
    }
  }
}
async function prepare(target) {
  if (target.kind === 'log') {
    const log = await logOf(target)
    let objects = 0
    for (let line = 0; line < Math.min(50, log.size); line += 1) if (fieldsOf(log.line(line))) objects += 1
    target.tabs = objects * 2 > Math.min(50, log.size) ? ['log', 'table', 'tree'] : ['log']
  } else {
    const tree = treeOf(target)
    target.tabs = ['tree']
    if (target.tables.length) target.tabs.push('table')
    if (target.kind === 'lines' && toldAsLog(tree)) target.tabs.push('log')
  }
  target.tab = target.tabs[0]
}

// ---- Drawing

/** The height of a row in the size of text the reader has set. */
const rowHeight = (tab) => Math.round(parseFloat(getComputedStyle(document.body).fontSize) * (tab === 'log' ? 1.55 : 1.85))

function state(text) {
  $('state').hidden = !text
  $('list').hidden = Boolean(text)
  $('head').hidden = Boolean(text) || doc?.tab !== 'table'
  $('state').textContent = text ?? ''
}
const marked = (text, marks) => split(text, marks).map(([piece, hit]) => (hit ? make('mark', {}, piece) : piece))
const span = (className, ...children) => make('span', { className }, ...children)

function drawBar() {
  const { tab, tabs } = doc
  $('bar').hidden = false
  $('back').hidden = docs.length < 2
  $('tabs').hidden = tabs.length < 2 && docs.length < 2
  $('tabs').replaceChildren(
    ...(tabs.length > 1 ? tabs : []).map((name) => make('button', { type: 'button', role: 'tab', 'aria-selected': String(name === tab), onclick: () => go(name) }, t(name))),
    ...(docs.length > 1 && tabs.length < 2 ? [span('title', doc.title)] : []),
  )
  const several = tab === 'table' && doc.tables.length > 1
  $('which').hidden = !several
  $('which').setAttribute('aria-label', t('tables'))
  if (several) $('which').replaceChildren(...doc.tables.map((node) => make('option', { value: String(node), selected: node === doc.which }, `${pathOf(doc.tree.steps(node))}  (${figure(doc.tree.count[node])})`)))

  $('levels').hidden = tab !== 'log'
  if (tab === 'log') {
    $('levels').replaceChildren(
      ...LEVELS.map((level, index) =>
        doc.log.counts[index] === 0 || doc.log.counts[index] === doc.log.entries
          ? null
          : make('button', { type: 'button', className: `level ${level}`, 'aria-pressed': String(doc.levels[index]), onclick: () => chooseLevel(index) }, span('dot'), t(level), span('count', figure(doc.log.counts[index]))),
      ).filter(Boolean),
    )
  }
  const field = $('find')
  if (field.value !== doc.find) field.value = doc.find
  field.placeholder = t(tab === 'tree' ? 'find' : tab === 'table' ? 'findRows' : 'findLog')
  field.setAttribute('aria-label', field.placeholder)
  $('pattern').title = t('pattern')
  $('pattern').setAttribute('aria-label', t('pattern'))
  $('pattern').setAttribute('aria-pressed', String(doc.pattern))
  drawHits()
}
function drawHits() {
  const { tab, find } = doc
  const wrong = Boolean(doc.search.wrong)
  $('find').classList.toggle('wrong', wrong)
  const looking = tab === 'tree' && find.trim() !== '' && !wrong
  for (const name of ['before', 'next', 'only']) $(name).hidden = !looking
  picture($('before'), 'before', t('before'))
  picture($('next'), 'next', t('next'))
  $('before').disabled = $('next').disabled = !doc.hits?.length
  picture($('only'), 'only', t('only'))
  $('only').setAttribute('aria-pressed', String(doc.only))
  const open = tab === 'tree' && doc.open.includes(1)
  $('fold').hidden = tab !== 'tree' || (looking && doc.only) || !doc.open || doc.tree.size < 2
  picture($('fold'), open ? 'collapse' : 'expand', t(open ? 'collapse' : 'expand'))
  $('end').hidden = tab !== 'log'
  picture($('end'), 'toEnd', t('toEnd'))
  const filtered = (tab === 'log' && (doc.levels.some(Boolean) || find.trim())) || (tab === 'table' && find.trim())
  const text = wrong
    ? t('wrong')
    : looking
      ? doc.hits === null ? t('working') : doc.hits.length === 0 ? t('hitsNone') : doc.hit < 0 ? figure(doc.hits.length) : t('hits', { at: figure(doc.hit + 1), all: figure(doc.hits.length) })
      : filtered
        ? tab === 'log' ? t('shownEntries', { count: figure(doc.shown.entries ?? 0), all: figure(doc.log.entries) }) : t('shownRows', { count: figure(doc.shown.size), all: figure(doc.tree.count[doc.which]) })
        : ''
  $('hits').hidden = !text
  $('hits').textContent = text
}

function drawNote() {
  const notes = []
  const mistake = doc.tab !== 'log' ? doc.tree?.mistake : null
  if (mistake) {
    const what = mistake.what === 'key' ? 'keyMissing' : mistake.what
    notes.push(span('bad', `${t('mistake', { ...position(doc.text, mistake.at), what: t(what) })} ${doc.tree.size > 0 ? t('part') : ''}`))
  }
  if (doc.tab !== 'log' && doc.kind === 'lines' && doc.tree?.broken) notes.push(span('', many('broken', doc.tree.broken)))
  if (docs.length === 1 && source.start > 0) {
    notes.push(span('', t('tail', { part: size(source.size - source.start), all: size(source.size) })))
    if (source.more) notes.push(make('button', { type: 'button', className: 'button', disabled: doc.busy, onclick: readEarlier }, doc.busy ? t('reading') : t('earlier')))
  }
  $('note').hidden = notes.length === 0
  $('note').replaceChildren(...notes)
}

// ---- The tree

const cut = (text, most) => (text.length > most ? `${text.slice(0, most)}…` : text)
const inOneLine = (text) => text.replace(/\r?\n/g, '↵').replace(/\t/g, '  ')
const held = (tree, node) => {
  const object = tree.kind[node] === OBJECT
  const count = tree.count[node]
  return count === 1 ? t(object ? 'key' : 'item') : t(object ? 'keys' : 'items', { count: figure(count) })
}
const KINDS = { [STRING]: 'text', [NUMBER]: 'number', [WORD]: 'word', [BROKEN]: 'broken' }
function valueOf(tree, node, marks, most = 400) {
  const kind = tree.kind[node]
  if (kind !== STRING) return span(`v-${KINDS[kind]}`, ...marked(cut(tree.raw(node), most), marks))
  // Only as much of a long text is read as the row can show.
  const long = tree.to[node] - tree.from[node] > most * 8
  const value = long ? tree.text.slice(tree.from[node] + 1, tree.from[node] + most) : tree.value(node)
  return span('v-text', '"', ...marked(cut(inOneLine(value), long ? value.length - 1 : most), marks), '"')
}
function treeRow(index) {
  const { tree, shown } = doc
  const node = shown.nodes[index]
  const depth = shown.depths[index]
  const holds = tree.holds(node)
  const full = holds && tree.count[node] > 0
  const open = full && index + 1 < shown.size && shown.depths[index + 1] > depth
  const marks = doc.search.marks
  const row = make('div', { className: 'row', id: `r${index}`, role: 'treeitem', 'aria-level': String(depth + 1), 'aria-selected': String(node === doc.chosen), ...(full ? { 'aria-expanded': String(open) } : {}) })
  row.dataset.index = String(index)
  row.style.paddingInlineStart = `${0.4 + Math.min(depth, 30) * 1.15}rem`
  row.append(full ? span('twist', icon('twist')) : span('twist'))
  const key = tree.key(node)
  if (key === null) row.append(span('k-place', figure(shown.places[index] + (tree.several && depth === 0 ? 1 : 0))))
  else row.append(span('k-key', ...marked(cut(inOneLine(key), 200), marks)))
  if (holds) row.append(span('held', tree.kind[node] === OBJECT ? '{ }' : '[ ]', ' ', full ? held(tree, node) : ''), open ? '' : span('preview', preview(tree, node)))
  else row.append(valueOf(tree, node, marks))
  return row
}
function drawTree() {
  const { tree } = doc
  if (tree.size === 0) return state(tree.mistake ? ' ' : t('empty'))
  doc.shown = rows(tree, doc.open, doc.only && doc.find.trim() && !doc.search.wrong ? doc.marks : null, doc.closed)
  if (doc.shown.size === 0) return state(doc.marks ? t('noMatch') : t(tree.kind[0] === ARRAY ? 'emptyArray' : 'emptyObject'))
  state(null)
  $('list').setAttribute('role', 'tree')
  $('rows').style.minWidth = ''
  list.set(doc.shown.size, rowHeight('tree'), treeRow)
}

/** Opens what a value is in. */
function reveal(node) {
  for (let at = doc.tree.parent[node]; at > 0; at = doc.tree.parent[at]) {
    doc.open[at] = 1
    doc.closed[at] = 0
  }
}

// ---- The table

const MOST_WIDE = 42
function prepareTable() {
  const { tree, which } = doc
  doc.headings = columns(tree, which)
  const widths = doc.headings.map((name) => ({ wide: [...name].length + 3, numbers: 0, seen: 0 }))
  let seen = 0
  const places = new Map(doc.headings.map((name, index) => [name, index]))
  for (let row = which + 1; row < tree.next[which] && seen < 200; row = tree.next[row], seen += 1) {
    if (tree.kind[row] !== OBJECT) continue
    for (let cell = row + 1; cell < tree.next[row]; cell = tree.next[cell]) {
      const width = widths[places.get(tree.key(cell)) ?? -1]
      if (!width) continue
      const length = tree.holds(cell) ? 16 : tree.to[cell] - tree.from[cell]
      // Chinese characters are twice as wide.
      const broad = length < 100 ? (tree.raw(cell).match(/[\u2e80-\uffff]/g)?.length ?? 0) : 0
      width.wide = Math.max(width.wide, length + broad + 1)
      width.seen += 1
      if (tree.kind[cell] === NUMBER) width.numbers += 1
    }
  }
  doc.numbers = widths.map(({ numbers, seen: all }) => numbers > 0 && numbers * 2 > all)
  const first = String(tree.count[which]).length + 3
  doc.widths = `${Math.max(5, first)}ch ${widths.map(({ wide }) => `${Math.max(7, Math.min(MOST_WIDE, wide)) + 2}ch`).join(' ')}`
  doc.total = widths.reduce((sum, { wide }) => sum + Math.max(7, Math.min(MOST_WIDE, wide)) + 2, Math.max(5, first))
}
function tableRow(index) {
  const { tree, shown } = doc
  const node = shown.nodes[index]
  const row = make('div', { className: 'row cells', id: `r${index}`, role: 'row' })
  row.dataset.index = String(index)
  row.append(make('span', { className: 'cell place', role: 'rowheader' }, figure(shown.places[index] + 1)))
  const marks = doc.search.marks
  if (tree.kind[node] !== OBJECT) {
    const cell = make('span', { className: 'cell lone', role: 'cell', 'aria-selected': String(node === doc.chosen) }, tree.holds(node) ? preview(tree, node) : valueOf(tree, node, marks))
    cell.dataset.node = String(node)
    row.append(cell)
    return row
  }
  const cells = new Map()
  for (let cell = node + 1; cell < tree.next[node]; cell = tree.next[cell]) cells.set(tree.key(cell), cell)
  doc.headings.forEach((name, column) => {
    const at = cells.get(name)
    const cell = make('span', { className: `cell${doc.numbers[column] ? ' end' : ''}`, role: 'cell', 'aria-selected': String(at !== undefined && at === doc.chosen) })
    if (at !== undefined) {
      cell.dataset.node = String(at)
      if (tree.holds(at)) cell.append(span('preview', `${tree.kind[at] === OBJECT ? '{' : '['}${cut(preview(tree, at, 60), 60)}${tree.kind[at] === OBJECT ? '}' : ']'}`))
      else if (tree.kind[at] === STRING) cell.append(...marked(cut(inOneLine(tree.value(at)), 200), marks))
      else cell.append(valueOf(tree, at, marks, 200))
    }
    row.append(cell)
  })
  return row
}
let wanted = 0
async function drawTable() {
  const { tree, which } = doc
  const run = (wanted += 1)
  const target = doc
  prepareTable()
  const nodes = []
  const places = []
  let count = 0
  const looking = doc.find.trim() !== '' && !doc.search.wrong
  let until = performance.now() + 30
  for (let row = which + 1; row < tree.next[which]; row = tree.next[row], count += 1) {
    let hit = !looking
    for (let cell = row; !hit && cell < tree.next[row]; cell += 1) hit = matches(tree, cell, doc.search.test, false)
    if (hit) {
      nodes.push(row)
      places.push(count)
    }
    if (looking && count % 256 === 0 && performance.now() > until) {
      await pause()
      if (run !== wanted || doc !== target || doc.tab !== 'table') return
      until = performance.now() + 30
    }
  }
  if (doc.sort) {
    const { key, down } = doc.sort
    const order = nodes.map((node, index) => ({ node, place: places[index], cell: tree.kind[node] === OBJECT ? tree.child(node, key) : -1 }))
    const missing = (cell) => cell < 0 || tree.raw(cell) === 'null'
    order.sort((a, b) => {
      const result = compare(tree, a.cell, b.cell)
      // What has no value stays at the end either way.
      return (down && !missing(a.cell) && !missing(b.cell) ? -result : result) || a.place - b.place
    })
    order.forEach(({ node, place: at }, index) => {
      nodes[index] = node
      places[index] = at
    })
  }
  doc.shown = { size: nodes.length, nodes, places }
  const head = $('head')
  head.style.setProperty('--columns', doc.widths)
  $('rows').style.setProperty('--columns', doc.widths)
  head.replaceChildren(
    make(
      'div',
      { className: 'cells', role: 'row' },
      make('span', { className: 'cell place', role: 'columnheader' }, t('number')),
      ...doc.headings.map((name, column) => {
        const sorted = doc.sort?.key === name
        return make(
          'button',
          { type: 'button', className: `cell${doc.numbers[column] ? ' end' : ''}`, role: 'columnheader', title: name, 'aria-sort': !sorted ? 'none' : doc.sort.down ? 'descending' : 'ascending', onclick: () => sortBy(name) },
          span('name', name),
          sorted ? span('sorted', doc.sort.down ? '↓' : '↑') : null,
        )
      }),
    ),
  )
  drawHits()
  if (nodes.length === 0) return state(t('noMatch'))
  state(null)
  $('list').setAttribute('role', 'table')
  $('rows').style.minWidth = `max(100%, ${doc.total}ch)`
  list.set(nodes.length, rowHeight('table'), tableRow)
  head.scrollLeft = $('list').scrollLeft
}
function sortBy(key) {
  doc.sort = doc.sort?.key !== key ? { key, down: false } : doc.sort.down ? null : { key, down: true }
  void drawTable().then(() => list.toTop(0))
  keep()
}

// ---- The log

const NAMED = { red: '--danger', green: '--success', yellow: '--warning', blue: '--primary-foreground', magenta: '--merged', cyan: '--agent-teal', black: '--text-primary', white: '--text-tertiary' }
/** The colours of a terminal in the theme's own, and any other one near enough to the text to be read on its ground. */
const inkOf = ({ name, rgb }) => (name ? `var(${NAMED[name]})` : `color-mix(in oklab, rgb(${rgb.join(' ')}) 65%, var(--text-primary))`)
const groundOf = ({ name, rgb }) => `color-mix(in oklab, ${name ? `var(${NAMED[name]})` : `rgb(${rgb.join(' ')})`} 22%, transparent)`
const terminal = (text, marks) =>
  parts(text).map(({ text: piece, fg, bg, bold, dim, italic, underline }) => {
    const element = make('span', {}, ...marked(piece, marks))
    if (fg) element.style.color = inkOf(fg)
    if (bg) element.style.background = groundOf(bg)
    if (bold) element.style.fontWeight = '600'
    if (dim) element.style.opacity = '0.7'
    if (italic) element.style.fontStyle = 'italic'
    if (underline) element.style.textDecoration = 'underline'
    return element
  })
const MOST_WRITTEN = 2000
const LOUD = /\b(?:TRACE|VERBOSE|DEBUG|INFO|NOTICE|WARN(?:ING)?|ERR(?:OR)?|SEVERE|FATAL|CRITICAL|PANIC|[Tt]race|[Dd]ebug|[Ii]nfo|[Ww]arn(?:ing)?|[Ee]rr(?:or)?|[Ff]atal)\b/

function written(line, first, level) {
  const { log } = doc
  const { marks } = doc.search
  const raw = log.raw(line)
  if (first && raw.charCodeAt(0) === 123) {
    const fields = raw.length < 200_000 ? fieldsOf(raw) : null
    if (fields) {
      const rest = cut(fields.rest.map(([name, value]) => `${name}=${value}`).join('  '), MOST_WRITTEN)
      return [
        fields.time ? span('time', ...marked(fields.time, marks), '  ') : null,
        fields.level === 'other' ? null : span(`word ${fields.level}`, fields.level.toUpperCase().padEnd(5), '  '),
        fields.says ? span('says', ...marked(cut(inOneLine(fields.says), MOST_WRITTEN), marks), rest ? '  ' : '') : null,
        rest ? span('rest', ...marked(inOneLine(rest), marks)) : null,
      ]
    }
  }
  const short = cut(raw, MOST_WRITTEN)
  if (short.includes('\x1b')) return terminal(short, marks)
  if (!first) return marked(short, marks)
  const time = Math.min(log.times[log.of[line]], short.length)
  const word = LOUD.exec(short.slice(time, time + 160))
  const pieces = time ? [span('time', ...marked(short.slice(0, time), marks))] : []
  if (!word || level === 'other') return [...pieces, ...marked(short.slice(time), marks)]
  const at = time + word.index
  return [...pieces, ...marked(short.slice(time, at), marks), span(`word ${level}`, ...marked(word[0], marks)), ...marked(short.slice(at + word[0].length), marks)]
}
const lineOf = (index) => (doc.shown.lines ? doc.shown.lines[index] : index)
function logRow(index) {
  const { log } = doc
  const line = lineOf(index)
  const entry = log.of[line]
  const first = log.firsts[entry] === line
  const level = LEVELS[log.levels[entry]]
  const row = make('div', { className: `row line ${level}${first ? '' : ' more'}`, id: `r${index}`, role: 'option', 'aria-selected': String(entry === doc.chosen) })
  row.dataset.index = String(index)
  if (numbered()) row.append(span('no', String(line + 1)))
  row.append(make('span', { className: 'written' }, ...written(line, first, level).filter((piece) => piece !== null)))
  return row
}
/** Lines have their numbers when the log is there from its start. */
const numbered = () => docs.length > 1 || source.start === 0
function drawLog() {
  const { log } = doc
  if (log.size === 0) return state(t('empty'))
  doc.shown = matching(log, doc.levels, doc.search, doc.find.trim() === '' || Boolean(doc.search.wrong))
  drawHits()
  if (doc.shown.size === 0) return state(t('noMatch'))
  state(null)
  $('list').setAttribute('role', 'listbox')
  $('rows').style.setProperty('--digits', `${String(log.size).length + 1}ch`)
  $('rows').style.minWidth = `max(100%, ${Math.min(log.longest, MOST_WRITTEN) + 4 + String(log.size).length}ch)`
  list.set(doc.shown.size, rowHeight('log'), logRow)
}
function chooseLevel(index) {
  doc.levels[index] = !doc.levels[index]
  if (doc.levels.every((on, at) => on || doc.log.counts[at] === 0)) doc.levels.fill(false)
  drawBar()
  redrawLog()
  keep()
}
/** Another choice of entries keeps the chosen one in sight, or else the end. */
function redrawLog() {
  const ended = list.ended
  drawLog()
  drawHits()
  const index = doc.chosen < 0 ? -1 : indexOf(doc.chosen)
  if (index >= 0) list.show(index)
  else {
    doc.chosen = -1
    if (ended) list.toEnd()
  }
  drawFoot()
  drawPane()
}

// ---- The value or entry that was chosen

/** Where it is among the rows on hand, or -1. */
function indexOf(chosen) {
  const { shown, tab } = doc
  if (chosen < 0 || !shown.size) return -1
  if (tab === 'log') {
    const line = doc.log.firsts[chosen]
    if (!shown.lines) return line
    let from = 0
    let to = shown.size
    while (from < to) {
      const middle = (from + to) >> 1
      if (shown.lines[middle] < line) from = middle + 1
      else to = middle
    }
    return from < shown.size && shown.lines[from] === line ? from : -1
  }
  if (tab === 'tree') return shown.nodes.subarray(0, shown.size).indexOf(chosen)
  return shown.nodes.findIndex((node) => chosen >= node && chosen < doc.tree.next[node])
}
/** Whether a row cannot show all of it. */
function long(chosen) {
  const { tab, tree, log } = doc
  const room = $('list').clientWidth / (parseFloat(getComputedStyle($('rows')).fontSize) * 0.6)
  if (tab === 'log') {
    const line = log.line(log.firsts[chosen])
    return log.last(chosen) > log.firsts[chosen] || line.length > room - 10 || line.charCodeAt(0) === 123
  }
  if (tree.holds(chosen)) return tree.count[chosen] > 0
  const raw = tree.raw(chosen)
  if (raw.includes('\\n')) return true
  return raw.length > (tab === 'table' ? MOST_WIDE : room - 30)
}
function choose(what, { pane = false, show = true } = {}) {
  doc.chosen = what
  if (pane && what >= 0) doc.pane = true
  drawFoot()
  drawPane()
  list.again()
  const index = indexOf(what)
  if (index >= 0) {
    $('list').setAttribute('aria-activedescendant', `r${index}`)
    if (show) list.show(index)
  }
  keep()
}

function copy(text, button, said = t('copied')) {
  const field = make('textarea', { value: text, className: 'copying' })
  const before = document.activeElement
  document.body.append(field)
  field.select()
  const done = document.execCommand('copy')
  field.remove()
  before?.focus({ preventScroll: true })
  if (!done || !button) return
  const { textContent } = button
  button.textContent = said
  setTimeout(() => (button.textContent = textContent), 1500)
}
const button = (label, act) => {
  const element = make('button', { type: 'button', className: 'button' }, label)
  element.onclick = () => act(element)
  return element
}

/** The whole of what was chosen, as it is copied and shown in the pane. */
function wholeOf(chosen, most = Infinity) {
  if (doc.tab === 'log') return doc.log.whole(chosen, most)
  return doc.tree.holds(chosen) ? pretty(doc.tree, chosen, most).text : doc.tree.value(chosen)
}
function drawFoot() {
  const { chosen, tab, tree, log } = doc
  const foot = $('foot')
  foot.hidden = false
  if (tab === 'log') {
    if (chosen < 0) {
      const filtered = doc.shown.lines && doc.shown.size > 0
      return foot.replaceChildren(
        span('where', `${many('entries', log.entries)} · ${many('lines', log.size)} · ${size(docs.length > 1 ? doc.text.length : source.size)}`),
        ...(filtered ? [button(t('copyShown'), copyShown)] : []),
      )
    }
    const from = log.firsts[chosen] + 1
    const to = log.last(chosen) + 1
    const json = within(log.whole(chosen, 200_000))
    return foot.replaceChildren(
      span('where', !numbered() ? t('entry', { at: figure(chosen + 1) }) : from === to ? t('line', { line: figure(from) }) : t('linesOf', { from: figure(from), to: figure(to) })),
      ...(json ? [button(t('openJson'), () => openInside(json, t('entry', { at: figure(chosen + 1) })))] : []),
      ...(doc.shown.lines ? [button(t('inLog'), () => showAmongAll(chosen))] : []),
      ...(doc.pane || !long(chosen) ? [] : [button(t('whole'), () => choose(chosen, { pane: true }))]),
      button(t('copy'), (at) => copy(wholeOf(chosen), at)),
    )
  }
  if (chosen < 0 || chosen >= tree.size) {
    const about = tab === 'table' ? many('rowsOf', tree.count[doc.which]) : many('values', Math.max(0, tree.size - (tree.several ? 1 : 0)))
    return foot.replaceChildren(span('where', `${about} · ${size(docs.length > 1 ? doc.text.length : source.size)}`))
  }
  const path = pathOf(tree.steps(chosen))
  const value = tree.kind[chosen] === STRING ? tree.value(chosen) : ''
  const date = timeOf(tree.kind[chosen] === NUMBER ? Number(tree.raw(chosen)) : value)
  const json = value.length > 1 ? within(value) : null
  foot.replaceChildren(
    make('span', { className: 'where path', title: path }, path),
    ...(date ? [span('hint', clock(date))] : value.length > 40 ? [span('hint', t('characters', { count: figure(value.length) }))] : []),
    ...(json ? [button(t('openJson'), () => openInside(json, path))] : []),
    ...(tab === 'tree' && tabular(tree, chosen) ? [button(t('asTable'), () => showTable(chosen))] : []),
    ...(tab === 'table' ? [button(t('inTree'), () => showInTree(chosen))] : []),
    ...(doc.pane || !long(chosen) ? [] : [button(t('whole'), () => choose(chosen, { pane: true }))]),
    button(t('copyPath'), (at) => copy(path, at)),
    button(t('copy'), (at) => copy(wholeOf(chosen), at)),
  )
}
const MOST_IN_PANE = 200_000
function drawPane() {
  const pane = $('detail')
  pane.hidden = !doc.pane || doc.chosen < 0
  if (pane.hidden) return
  const { marks } = doc.search
  const raw = doc.tab === 'log' ? rawOf(doc.chosen) : wholeOf(doc.chosen, MOST_IN_PANE + 1)
  const text = raw.slice(0, MOST_IN_PANE)
  const close = make('button', { type: 'button', className: 'button icon close' })
  picture(close, 'close', t('close'))
  close.onclick = closePane
  pane.replaceChildren(
    close,
    make('pre', { tabIndex: 0 }, ...(text.includes('\x1b') ? terminal(text, marks) : marked(text, marks))),
    ...(raw.length > text.length ? [make('p', { className: 'hint' }, t('cut', { count: figure(MOST_IN_PANE) }))] : []),
  )
}
/** An entry with its colours, and one that is an object written out. */
function rawOf(entry) {
  const { log } = doc
  const first = log.raw(log.firsts[entry])
  if (first.charCodeAt(0) === 123) {
    const tree = parse(first)
    if (!tree.mistake && !tree.several) return pretty(tree, 0, MOST_IN_PANE + 1).text + (log.last(entry) > log.firsts[entry] ? `\n${log.whole(entry).slice(log.line(log.firsts[entry]).length + 1)}` : '')
  }
  const all = []
  for (let line = log.firsts[entry], length = 0; line <= log.last(entry) && length < MOST_IN_PANE; line += 1) {
    all.push(log.raw(line))
    length += all[all.length - 1].length
  }
  return all.join('\n').trimEnd()
}
function closePane() {
  doc.pane = false
  drawFoot()
  drawPane()
  keep()
}
/** Copies what is left of the log, or as much of it as a page can hand over. */
function copyShown(at) {
  const all = []
  for (let index = 0, length = 0; index < doc.shown.size && length < 20_000_000; index += 1) {
    all.push(doc.log.line(lineOf(index)))
    length += all[all.length - 1].length + 1
  }
  copy(all.join('\n'), at, all.length < doc.shown.size ? t('copiedPart', { count: figure(all.length) }) : undefined)
}

// ---- Going from one to the other

async function draw() {
  drawBar()
  drawNote()
  if (doc.tab === 'tree') drawTree()
  else if (doc.tab === 'table') await drawTable()
  else drawLog()
  drawBar()
  drawFoot()
  drawPane()
}
async function go(tab) {
  if (doc.tab === tab) return
  leave()
  const target = doc
  if (tab === 'log' ? !doc.log : !doc.tree) {
    state(t('working'))
    await pause()
    if (tab === 'log') await logOf(target)
    else treeOf(target)
    if (doc !== target) return
  }
  if (tab === 'table' && doc.which < 0) {
    doc.tabs = doc.tabs.filter((name) => name !== 'table')
    tab = 'tree'
  }
  doc.tab = tab
  doc.chosen = -1
  doc.pane = false
  look()
  await draw()
  if (tab === 'log' && doc.tops.log === undefined) list.toEnd()
  else list.toTop(doc.tops[tab] ?? 0)
  if (tab === 'tree') void findInTree()
  keep()
}
const leave = () => {
  if (doc && !$('list').hidden) doc.tops[doc.tab] = list.first
}
async function openInside(text, title) {
  leave()
  const target = newDoc(title, 'json', text)
  await prepare(target)
  docs.push(target)
  doc = target
  look()
  await draw()
  list.toTop(0)
}
async function goBack() {
  docs.pop()
  doc = docs[docs.length - 1]
  await draw()
  list.toTop(doc.tops[doc.tab] ?? 0)
  const index = indexOf(doc.chosen)
  if (index >= 0) list.show(index)
}
async function showTable(node) {
  if (!doc.tables.includes(node)) doc.tables.unshift(node)
  if (!doc.tabs.includes('table')) doc.tabs.splice(1, 0, 'table')
  doc.which = node
  doc.sort = null
  delete doc.tops.table
  clearFind()
  await go('table')
}
async function showInTree(node) {
  clearFind()
  await go('tree')
  reveal(node)
  drawTree()
  drawHits()
  choose(node)
}
function showAmongAll(entry) {
  clearFind()
  doc.levels.fill(false)
  drawBar()
  drawLog()
  drawBar()
  choose(entry)
}
function clearFind() {
  doc.find = ''
  look()
}

// ---- Looking for something

/** Makes ready what is looked for, in the way of the view that is on. */
function look() {
  doc.search = searchFor(doc.find, doc.pattern ? 'pattern' : doc.tab === 'log' ? 'words' : 'phrase')
  doc.marks = null
  doc.hits = null
  doc.hit = -1
}
let searching = 0
async function findInTree() {
  const run = (searching += 1)
  const target = doc
  const { tree, search } = doc
  if (doc.find.trim() === '' || search.wrong) return
  const marks = new Uint8Array(tree.size)
  const hits = []
  let until = performance.now() + 25
  for (let node = tree.holds(0) ? 1 : 0; node < tree.size; node += 1) {
    if (matches(tree, node, search.test)) {
      hits.push(node)
      marks[node] |= 2
      for (let at = tree.parent[node]; at >= 0 && !(marks[at] & 1); at = tree.parent[at]) marks[at] |= 1
    }
    if (node % 512 === 0 && performance.now() > until) {
      await pause()
      if (run !== searching || doc !== target || doc.search !== search) return
      until = performance.now() + 25
    }
  }
  doc.marks = marks
  doc.hits = hits
  doc.closed.fill(0)
  drawTree()
  drawHits()
  if (doc.only) list.toTop(0)
}
function step(by) {
  if (!doc.hits?.length) return
  doc.hit = (doc.hit + by + doc.hits.length) % doc.hits.length
  if (doc.hit < 0) doc.hit = doc.hits.length - 1
  const node = doc.hits[doc.hit]
  reveal(node)
  drawTree()
  drawHits()
  choose(node)
}
let typing
function lookSoon() {
  clearTimeout(typing)
  typing = setTimeout(async () => {
    doc.find = $('find').value
    look()
    if (doc.tab === 'tree') {
      drawTree()
      drawHits()
      await findInTree()
    } else if (doc.tab === 'table') {
      await drawTable()
      list.toTop(0)
    } else redrawLog()
    drawFoot()
    drawPane()
    keep()
  }, 180)
}

// ---- The user's hands

$('list').addEventListener('scroll', () => ($('head').scrollLeft = $('list').scrollLeft), { passive: true })
function toggle(node) {
  const { tree } = doc
  if (!tree.holds(node) || tree.count[node] === 0) return false
  if (doc.only && doc.marks && doc.find.trim() && doc.marks[node] & 1) doc.closed[node] ^= 1
  else doc.open[node] ^= 1
  drawTree()
  drawHits()
  return true
}
$('rows').addEventListener('click', (event) => {
  const target = /** @type {HTMLElement} */ (event.target)
  const row = target.closest('.row')
  // Someone who marks text wants to copy it, not to choose the row.
  if (!row || String(getSelection()) !== '') return
  const index = Number(row.dataset.index)
  if (doc.tab === 'log') {
    const entry = doc.log.of[lineOf(index)]
    return choose(entry, { pane: long(entry) })
  }
  if (doc.tab === 'table') {
    const cell = target.closest('.cell')
    const node = cell?.dataset.node ? Number(cell.dataset.node) : doc.shown.nodes[index]
    return choose(node, { pane: long(node) })
  }
  const node = doc.shown.nodes[index]
  const toggled = toggle(node)
  choose(node, { pane: !toggled && !doc.tree.holds(node) && long(node) })
})
$('list').addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return
  const { tab, shown, tree } = doc
  if (!shown.size) return
  const index = indexOf(doc.chosen)
  const pageful = Math.max(1, Math.floor($('list').clientHeight / list.height) - 1)
  const to = (at) => {
    const next = Math.max(0, Math.min(shown.size - 1, at))
    choose(tab === 'log' ? doc.log.of[lineOf(next)] : shown.nodes[next])
  }
  const down = tab === 'log' && index >= 0 ? index + doc.log.last(doc.chosen) - doc.log.firsts[doc.chosen] + 1 : index + 1
  const keys = {
    ArrowDown: () => to(index < 0 ? list.first : down),
    ArrowUp: () => to(index < 0 ? list.first : index - 1),
    PageDown: () => to((index < 0 ? list.first : index) + pageful),
    PageUp: () => to((index < 0 ? list.first : index) - pageful),
    Home: () => to(0),
    End: () => to(shown.size - 1),
    Escape: () => (doc.pane ? closePane() : choose(-1)),
    Enter: () => index >= 0 && (tab !== 'tree' || !toggle(doc.chosen)) && choose(doc.chosen, { pane: true }),
  }
  if (tab === 'tree') {
    const open = index >= 0 && index + 1 < shown.size && shown.depths[index + 1] > shown.depths[index]
    keys[' '] = keys.Enter
    keys.ArrowRight = () => index >= 0 && (open ? to(index + 1) : toggle(doc.chosen) && choose(doc.chosen))
    keys.ArrowLeft = () => {
      if (index < 0) return
      if (open && tree.holds(doc.chosen)) toggle(doc.chosen)
      else if (tree.parent[doc.chosen] > 0) return choose(tree.parent[doc.chosen])
      choose(doc.chosen)
    }
  }
  if (!keys[event.key]) return
  event.preventDefault()
  keys[event.key]()
})
$('find').addEventListener('input', lookSoon)
$('find').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing && doc.tab === 'tree') step(event.shiftKey ? -1 : 1)
})
$('pattern').onclick = () => {
  doc.pattern = !doc.pattern
  $('pattern').setAttribute('aria-pressed', String(doc.pattern))
  lookSoon()
}
$('before').onclick = () => step(-1)
$('next').onclick = () => step(1)
$('only').onclick = () => {
  doc.only = !doc.only
  drawTree()
  drawHits()
  const index = indexOf(doc.chosen)
  if (index >= 0) list.show(index)
  keep()
}
$('fold').onclick = () => {
  const open = !doc.open.includes(1)
  doc.open.fill(open ? 1 : 0)
  drawTree()
  drawHits()
  const index = indexOf(doc.chosen)
  if (index >= 0) list.show(index)
  else list.toTop(0)
  keep()
}
$('end').onclick = () => {
  if (doc.chosen >= 0) choose(-1)
  list.toEnd()
}
$('back').onclick = goBack
$('which').onchange = () => {
  doc.which = Number($('which').value)
  doc.sort = null
  doc.chosen = -1
  void draw().then(() => list.toTop(0))
}

// ---- Where the user was, for when the file is saved and the page starts over

const MOST_KEPT = 200
let keeping
function keep() {
  clearTimeout(keeping)
  keeping = setTimeout(() => {
    const at = docs[0]
    if (!at) return
    if (doc === at) leave()
    const open = []
    if (at.tree && at.tree.size < 400_000) {
      for (let node = at.open.indexOf(1); node >= 0 && open.length < MOST_KEPT; node = at.open.indexOf(1, node + 1)) open.push(at.tree.steps(node))
    }
    const chosen = at.chosen < 0 ? null : at.tab === 'log' ? at.chosen : at.tree.steps(at.chosen)
    kettu.postMessage({
      type: 'place',
      place: {
        tab: at.tab, find: at.find, pattern: at.pattern, only: at.only, levels: at.levels, tops: at.tops, open: at.tree ? open : null, chosen, pane: at.pane, sort: at.sort,
        which: at.tab === 'table' ? at.tree.steps(at.which) : null, start: source.start,
        // Someone at the end of a log wants to see what comes next.
        ended: at.tab === 'log' && at === doc && at.chosen < 0 && list.ended,
      },
    })
  }, 400)
}
list.moved = keep

async function restore() {
  if (!place) {
    await draw()
    if (doc.tab === 'log') list.toEnd()
    return
  }
  const was = place
  if (doc.tabs.includes(was.tab)) doc.tab = was.tab
  if (doc.tab === 'log') await logOf(doc)
  else treeOf(doc)
  const { tree } = doc
  Object.assign(doc, { find: String(was.find ?? ''), pattern: was.pattern === true, only: was.only !== false, pane: was.pane === true, sort: was.sort ?? null, tops: was.tops ?? {} })
  if (Array.isArray(was.levels)) doc.levels = LEVELS.map((_level, index) => was.levels[index] === true)
  if (tree && Array.isArray(was.open)) {
    doc.open.fill(0)
    for (const steps of was.open) {
      const node = tree.find(steps)
      if (node >= 0) doc.open[node] = 1
    }
  }
  if (tree && Array.isArray(was.which)) {
    const node = tree.find(was.which)
    if (node >= 0 && tabular(tree, node)) {
      doc.which = node
      if (!doc.tables.includes(node)) doc.tables.unshift(node)
    }
  }
  if (doc.tab === 'table' && doc.which < 0) doc.tab = 'tree'
  // The entries of a log are the same ones only while it begins where it did.
  if (doc.tab === 'log') doc.chosen = typeof was.chosen === 'number' && was.start === source.start && was.chosen < doc.log.entries ? was.chosen : -1
  else doc.chosen = Array.isArray(was.chosen) ? tree.find(was.chosen) : -1
  look()
  await draw()
  if (doc.tab === 'tree') await findInTree()
  if (doc.tab === 'log' && (was.ended || was.start !== source.start)) list.toEnd()
  else list.toTop(doc.tops[doc.tab] ?? 0)
}

// ---- The file, piece by piece

let pieces = []
let bytes = 0

/** The text of what came, in the way it is written: UTF-8, UTF-16 with its mark, or else GB 18030, which Chinese programs on Windows write. */
function textOf(parts_, start) {
  if (parts_.every((piece) => piece.text !== undefined)) {
    const text = parts_.map((piece) => piece.text).join('')
    const line = start > 0 ? text.indexOf('\n') + 1 : 0
    return { text: text.slice(line), skipped: line ? new TextEncoder().encode(text.slice(0, line)).length : 0 }
  }
  const all = parts_.map((piece) => Uint8Array.from(atob(piece.base64), (sign) => sign.charCodeAt(0)))
  let whole = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of all) {
    whole.set(part, at)
    at += part.length
  }
  const skipped = start > 0 ? whole.indexOf(10) + 1 : 0
  whole = whole.subarray(skipped)
  const name = whole[0] === 0xff && whole[1] === 0xfe ? 'utf-16le' : whole[0] === 0xfe && whole[1] === 0xff ? 'utf-16be' : null
  if (!name && whole.subarray(0, 8000).includes(0)) return null
  if (name) return { text: new TextDecoder(name).decode(whole), skipped }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(whole), skipped }
  } catch {
    return { text: new TextDecoder('gb18030').decode(whole), skipped }
  }
}

async function readEarlier() {
  if (doc.busy) return
  doc.busy = true
  drawNote()
  kettu.postMessage({ type: 'earlier', start: source.start })
}

kettu.onMessage(async (message) => {
  if (message.type === 'error') {
    if (doc) {
      doc.busy = false
      drawNote()
    } else state(message.text)
    return
  }
  if (message.type !== 'part') return
  if (message.first) {
    pieces = []
    bytes = 0
    if (!message.earlier) {
      docs.length = 0
      doc = null
      place = message.place ?? null
    }
    pieces.about = message
  }
  const { about } = pieces
  pieces.push({ text: message.text, base64: message.base64 })
  bytes += (message.text ?? message.base64).length
  if (!message.last) {
    const share = Math.min(99, Math.round((bytes / Math.max(1, (about.size ?? source.size) - about.start)) * 100))
    if (!about.earlier) state(t('readingPart', { part: share }))
    return
  }
  const read = textOf(pieces, about.start)
  pieces = []
  if (!read) return state(t('notText'))
  const start = about.start + (about.start > 0 ? read.skipped : 0)
  if (about.earlier) {
    const old = docs[0]
    const entriesAfter = old.log ? old.log.entries - (old.chosen < 0 ? 0 : old.chosen) : 0
    const linesAfter = old.log && old.tab === 'log' ? old.log.size - lineOf(Math.min(list.first, Math.max(0, old.shown.size - 1))) : 0
    source = { ...source, start, more: about.more }
    const target = newDoc(old.title, old.kind, read.text + old.text)
    old.busy = false
    await prepare(target)
    if (old.tab !== target.tab && old.tab !== 'log') treeOf(target)
    else if (old.tab === 'log') await logOf(target)
    Object.assign(target, { tab: old.tab, find: old.find, pattern: old.pattern, levels: old.levels, only: old.only })
    if (old.tab === 'log' && old.chosen >= 0) Object.assign(target, { chosen: target.log.entries - entriesAfter, pane: old.pane })
    docs[0] = target
    if (docs.length > 1) return
    doc = target
    look()
    await draw()
    if (doc.tab === 'tree') void findInTree()
    // What was on screen stays there, and what came is above it.
    if (doc.tab === 'log' && linesAfter) {
      const line = doc.log.size - linesAfter
      const index = doc.shown.lines ? doc.shown.lines.subarray(0, doc.shown.size).findIndex((at) => at >= line) : line
      list.toTop(Math.max(0, index))
    }
    keep()
    return
  }
  source = { name: about.name, kind: about.kind, size: about.size, start, more: about.more === true }
  const target = newDoc(about.name, about.kind, read.text)
  state(t('working'))
  await pause()
  await prepare(target)
  docs.push(target)
  doc = target
  await restore()
})

kettu.onLocale(() => {
  if (doc) void draw()
})
new ResizeObserver(() => {
  // The reader set another size of text.
  if (doc && !$('list').hidden && list.height !== rowHeight(doc.tab)) {
    const { first } = list
    list.set(list.count, rowHeight(doc.tab), list.draw)
    list.toTop(first)
  }
}).observe($('bar'))

picture($('back'), 'back', t('back'))
state(t('reading'))
kettu.postMessage({ type: 'open' })
