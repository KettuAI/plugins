// Draws what the script reads of the database and asks for the rest. It keeps nothing.

const TEXT = {
  en: {
    rows: 'Rows', structure: 'Structure', filter: 'Find rows that contain…', reload: 'Read again', loading: 'Reading…',
    first: 'First', before: 'Back', next: 'Next', last: 'Last', of: '{from}–{to} of {total}', some: '{from}–{to} of over {total}',
    found: '{count} found up to row {row}', searched: '{count} found', more: 'Search on', noRows: 'No rows', noMatch: 'No row contains this', searching: 'Searching…',
    noTables: 'The database holds no tables yet', view: 'View', virtual: 'Virtual', viewText: 'A view keeps no rows of its own. Its statement is under Structure.',
    virtualText: 'The rows of a virtual table are kept by the extension that made it.', column: 'Column', type: 'Type', key: 'Key', notNull: 'Not null',
    fallback: 'Default', computed: 'Computed when read', yes: 'Yes', cut: '{length} characters, the start is shown', bytes: '{length} bytes', close: 'Close', copy: 'Copy', copied: 'Copied',
    table: 'Table',
  },
  'zh-CN': {
    rows: '数据', structure: '结构', filter: '查找包含文字的行…', reload: '重新读取', loading: '正在读取…',
    first: '首页', before: '上一页', next: '下一页', last: '末页', of: '第 {from}–{to} 行，共 {total} 行', some: '第 {from}–{to} 行，超过 {total} 行',
    found: '前 {row} 行中找到 {count} 行', searched: '找到 {count} 行', more: '继续查找', noRows: '没有数据', noMatch: '没有包含这段文字的行', searching: '正在查找…',
    noTables: '这个数据库里还没有数据表', view: '视图', virtual: '虚拟表', viewText: '视图本身不保存数据，定义在「结构」里。',
    virtualText: '虚拟表的数据由创建它的扩展保存。', column: '列', type: '类型', key: '主键', notNull: '非空',
    fallback: '默认值', computed: '读取时计算', yes: '是', cut: '共 {length} 个字符，只显示开头', bytes: '{length} 字节', close: '关闭', copy: '复制', copied: '已复制',
    table: '数据表',
  },
}
const PER_PAGE = 100
/** A count goes on in the background this often, so that a very large table does not keep the computer busy. */
const MOST_COUNTS = 20
/** A search goes on by itself until it has a page of rows, for as many answers of a few seconds. */
const MOST_SEARCHES = 10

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
function icon(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [name, value] of Object.entries({
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.9', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  })) svg.setAttribute(name, value)
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  line.setAttribute('d', path)
  svg.append(line)
  return svg
}

let tables = []
let table = null
let tab = 'rows'
let page = null
let found = null
let counts = 0
let searches = 0
let asked = 0

/** Only the answer to the latest question of a kind counts: the user may have gone on since. */
const latest = {}
function ask(type, more = {}) {
  asked += 1
  latest[type] = asked
  kettu.postMessage({ type, id: asked, ...more })
}

function choose(name) {
  table = tables.find((item) => item.name === name) ?? tables[0] ?? null
  counts = 0
  found = null
  page = null
  $('filter').value = ''
  drawTables()
  read(0)
}
function read(offset) {
  if (!found || offset === 0) $('cell').hidden = true
  if (!table) return draw()
  if (tab === 'structure') return ask('structure', { table: table.name })
  if (table.kind !== 'table') return draw()
  const filter = $('filter').value.trim()
  if (!filter) found = null
  if (filter && offset === 0) {
    searches = 0
    $('where').textContent = t('searching')
  }
  ask('rows', { table: table.name, offset, filter })
}
const countOn = () => {
  if (table?.kind === 'table' && !table.count?.end && counts < MOST_COUNTS) {
    counts += 1
    ask('count', { table: table.name })
  }
}

function drawTables() {
  const end = (item) => (item.kind !== 'table' ? t(item.kind) : item.count?.end ? figure(item.count.rows) : '')
  $('tables').replaceChildren(
    ...tables.map((item) =>
      make('button', { type: 'button', title: item.name, 'aria-current': String(item === table), onclick: () => choose(item.name) }, make('span', { className: 'name' }, item.name), make('span', { className: 'end' }, end(item))),
    ),
  )
  $('pick').replaceChildren(...tables.map((item) => make('option', { value: item.name, selected: item === table }, item.name)))
}

function drawRows() {
  if (!page) return make('p', { className: 'empty' }, t('loading'))
  const rows = found ? found.rows : page.rows
  if (rows.length === 0) return make('p', { className: 'empty' }, t(!found ? 'noRows' : found.next === null ? 'noMatch' : 'searching'))
  const open = (row, column, cell) => (event) => {
    document.querySelector('.chosen')?.classList.remove('chosen')
    event.currentTarget.classList.add('chosen')
    drawCell(column, cell)
    if (cell.n && cell.k === 'text') ask('cell', { table: table.name, offset: row, column })
  }
  return make(
    'table',
    { className: 'rows' },
    make('thead', {}, make('tr', {}, make('th', { className: 'row' }), ...page.columns.map(({ name, type }) => make('th', { title: `${name} ${type}` }, name, make('small', {}, type.toLowerCase()))))),
    make(
      'tbody',
      {},
      ...rows.map(({ row, cells }) =>
        make(
          'tr',
          {},
          make('td', { className: 'row' }, String(row + 1)),
          ...cells.map((cell, column) =>
            make('td', { className: cell.k, onclick: open(row, column, cell) }, cell.k === 'blob' ? `BLOB ${figure(cell.n)} B` : cell.t.replace(/\s+/g, ' ')),
          ),
        ),
      ),
    ),
  )
}

/** The whole of a value, as the grid has only its start. */
function drawCell(column, cell) {
  const name = page.columns[column]?.name ?? ''
  const fact = cell.k === 'blob' ? t('bytes', { length: figure(cell.n) }) : cell.n ? t('cut', { length: figure(cell.n) }) : ''
  const text = make('pre', { tabIndex: 0 }, cell.t)
  const copy = make('button', { type: 'button', className: 'button' }, t('copy'))
  copy.onclick = () => {
    getSelection().selectAllChildren(text)
    if (document.execCommand('copy')) copy.textContent = t('copied')
  }
  $('cell').replaceChildren(
    make('header', {}, make('strong', {}, name), make('span', {}, fact), make('span', { className: 'space' }), copy, make('button', { type: 'button', className: 'button', onclick: closeCell }, t('close'))),
    text,
  )
  $('cell').dataset.column = column
  $('cell').hidden = false
}
function closeCell() {
  $('cell').hidden = true
  document.querySelector('.chosen')?.classList.remove('chosen')
}

function drawStructure({ columns, statements }) {
  const head = ['column', 'type', 'key', 'notNull', 'fallback'].map((key) => make('th', {}, t(key)))
  return make(
    'div',
    { className: 'structure' },
    columns.length === 0
      ? null
      : make(
          'table',
          {},
          make('thead', {}, make('tr', {}, ...head)),
          make(
            'tbody',
            {},
            ...columns.map((column) =>
              make(
                'tr',
                {},
                ...[column.name, column.type, column.key ? t('yes') : '', column.notNull ? t('yes') : '', column.computed ? t('computed') : (column.fallback ?? '')].map((text) => make('td', {}, text)),
              ),
            ),
          ),
        ),
    ...statements.map(({ sql }) => make('pre', {}, sql)),
  )
}

function drawFoot() {
  const shows = tab === 'rows' && table?.kind === 'table' && page !== null
  $('foot').hidden = !shows
  if (!shows) return
  const total = table.count
  for (const id of ['first', 'before', 'last']) $(id).hidden = found !== null
  if (found) {
    $('where').textContent = found.next === null ? t('searched', { count: figure(found.rows.length) }) : t('found', { count: figure(found.rows.length), row: figure(found.next) })
    $('next').textContent = t('more')
    $('next').hidden = found.next === null
    $('next').disabled = false
    return
  }
  const to = page.from + page.rows.length
  $('where').textContent = to === 0 ? '' : t(total?.end ? 'of' : 'some', { from: figure(page.from + 1), to: figure(to), total: figure(Math.max(to, total?.rows ?? 0)) })
  $('next').textContent = t('next')
  $('next').hidden = false
  $('first').disabled = $('before').disabled = page.from === 0
  $('next').disabled = page.next === null
  $('last').disabled = !total?.end || page.next === null
}

function draw(structure) {
  for (const name of ['rows', 'structure']) $(`tab-${name}`).setAttribute('aria-selected', String(tab === name))
  $('filter').hidden = tab !== 'rows' || table?.kind !== 'table'
  const content = !table
    ? make('p', { className: 'empty' }, t('noTables'))
    : tab === 'structure'
      ? structure
        ? drawStructure(structure)
        : make('p', { className: 'empty' }, t('loading'))
      : table.kind === 'table'
        ? drawRows()
        : make('p', { className: 'empty' }, t(`${table.kind}Text`))
  $('content').replaceChildren(content)
  drawFoot()
}

kettu.onMessage((message) => {
  if (message.type === 'error') {
    $('error').textContent = message.text
    $('error').hidden = false
    if (tables.length === 0) $('content').replaceChildren()
    return
  }
  if (message.id !== latest[message.type]) return
  $('error').hidden = true
  if (message.type === 'open') {
    tables = message.tables
    $('note').textContent = message.note ?? ''
    $('note').hidden = !message.note
    return choose(table?.name)
  }
  if (message.table !== table?.name) return
  if (message.type === 'count') {
    table.count = message.count
    drawTables()
    drawFoot()
    return countOn()
  }
  if (message.type === 'cell') return drawCell(Number($('cell').dataset.column), message.value)
  if (message.type === 'structure') return tab === 'structure' && draw(message)
  if (tab !== 'rows') return
  const filter = $('filter').value.trim()
  page = message
  if (filter) found = message.from === 0 ? { rows: message.rows, next: message.next } : { rows: [...(found?.rows ?? []), ...message.rows], next: message.next }
  if (message.count && !table.count?.end) table.count = message.count
  const top = $('content').scrollTop
  draw()
  drawTables()
  $('content').scrollTop = filter && message.from > 0 ? top : 0
  if (filter && found.next !== null && found.rows.length < PER_PAGE && searches < MOST_SEARCHES) {
    searches += 1
    read(found.next)
  } else countOn()
})

for (const name of ['rows', 'structure']) {
  $(`tab-${name}`).textContent = t(name)
  $(`tab-${name}`).onclick = () => {
    if (tab === name) return
    tab = name
    draw()
    read(0)
  }
}
let typing
$('filter').placeholder = t('filter')
$('filter').setAttribute('aria-label', t('filter'))
$('filter').oninput = () => {
  clearTimeout(typing)
  typing = setTimeout(() => read(0), 300)
}
$('pick').setAttribute('aria-label', t('table'))
$('pick').onchange = () => choose($('pick').value)
$('reload').append(icon('M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6'))
$('reload').title = t('reload')
$('reload').setAttribute('aria-label', t('reload'))
$('reload').onclick = () => ask('open')
for (const id of ['first', 'before', 'next', 'last']) $(id).textContent = t(id)
$('first').onclick = () => read(0)
$('before').onclick = () => read(Math.max(0, page.from - PER_PAGE))
$('next').onclick = () => {
  searches = MOST_SEARCHES
  read(found ? found.next : page.next)
}
$('last').onclick = () => read(Math.floor((table.count.rows - 1) / PER_PAGE) * PER_PAGE)
document.addEventListener('keydown', (event) => event.key === 'Escape' && closeCell())

$('content').append(make('p', { className: 'empty' }, t('loading')))
$('foot').hidden = true
ask('open')
