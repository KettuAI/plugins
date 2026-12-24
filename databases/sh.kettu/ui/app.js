// Draws what the script reads of the databases and asks for the rest. The SQL and what was open last
// go back to the script, which keeps them.

const TEXT = {
  en: {
    rows: 'Data', structure: 'Structure', sql: 'SQL', find: 'Find a table', connection: 'Database', db: 'On this server', table: 'Table', again: 'Read again', remote: 'Remote', container: 'container {name}', settings: 'In the settings',
    loading: 'Reading…', connecting: 'Connecting…', noTables: 'No tables yet', noMatch: 'No table is called that', view: 'view', chooseTable: 'Choose a table',
    where: 'Filter, such as total > 100', clear: 'Clear', asSql: 'Open as SQL', asSqlText: 'Go on from here in the SQL tab', noRows: 'No rows', noRowsMatch: 'No row meets the condition',
    range: '{from}–{to}', of: '{from}–{to} of {total}', aboutOf: '{from}–{to} of about {total}', before: 'Back', next: 'Next', sortBy: 'Sort by {name}',
    copy: 'Copy', copied: 'Copied', close: 'Close', onlyThis: 'Only rows with this value', follow: 'Open in {table}', characters: '{count} characters', bytes: '{count} bytes', firstBytes: 'the first 4,096 bytes', nothing: 'NULL, there is no value',
    column: 'Column', type: 'Type', fallback: 'Default', about: 'Comment', key: 'primary key', required: 'required', columns: 'Columns', indexes: 'Indexes', unique: 'unique', index: 'index', name: 'Name', links: 'Refers to', linkedBy: 'Referred to by', checks: 'Conditions', definition: 'Definition',
    run: 'Run', running: 'Running…', hint: 'Read-only until you agree to a change', writeSql: 'Write SQL here, several statements with ; between them', history: 'Earlier', forget: 'Clear the list', results: 'The results show here',
    confirm: 'This changes the database. Run it?', confirmRemote: 'This changes {name} on {host}, which is not on this computer. Run it?', hidden: 'A function in it writes to the database. Run it?', more: 'and {count} more', runIt: 'Run and change', cancel: 'Cancel',
    result: '{count} rows', result1: '1 row', first: 'The first {shown} of {count} rows', cut: 'more than {count} rows, of which the first {shown} show', took: '{time} s', csv: 'Copy as CSV', done: 'Done', changed: 'Done, {count} rows changed', statement: 'Statement {at}',
    none: 'No database was found', noneText: 'It looks for addresses such as DATABASE_URL in the .env files of your projects, and for running PostgreSQL, MySQL and MariaDB containers. You can also write addresses into the settings of this plugin, with the gear above.',
    noPsqlText: 'It is needed to reach a PostgreSQL that runs in no container here. Once it is installed, press Read again.', noMysqlText: 'It is needed to reach a MySQL or MariaDB that runs in no container here. Once it is installed, press Read again.',
    refusedText: 'Check that it is running, and that the address is right.', passwordText: 'Check the user and the password in {where}.', theSettings: 'the settings of this plugin', theContainer: 'the variables of the container', unknownText: 'It may only be known inside Docker, or this computer may be offline.', slowText: 'It may be busy, or a firewall may be in the way.',
  },
  'zh-CN': {
    rows: '数据', structure: '结构', sql: 'SQL', find: '查找数据表', connection: '数据库', db: '同一服务器上的数据库', table: '数据表', again: '重新读取', remote: '远程', container: '容器 {name}', settings: '插件设置',
    loading: '正在读取…', connecting: '正在连接…', noTables: '还没有数据表', noMatch: '没有找到这个名称的表', view: '视图', chooseTable: '请选择一个表',
    where: '筛选条件，例如 total > 100', clear: '清除', asSql: '转为 SQL', asSqlText: '在 SQL 标签里继续修改', noRows: '没有数据', noRowsMatch: '没有符合条件的行',
    range: '第 {from}–{to} 行', of: '第 {from}–{to} 行，共 {total} 行', aboutOf: '第 {from}–{to} 行，约 {total} 行', before: '上一页', next: '下一页', sortBy: '按 {name} 排序',
    copy: '复制', copied: '已复制', close: '关闭', onlyThis: '只看这个值的行', follow: '在 {table} 中打开', characters: '{count} 个字符', bytes: '{count} 字节', firstBytes: '前 4,096 字节', nothing: 'NULL，没有值',
    column: '列', type: '类型', fallback: '默认值', about: '注释', key: '主键', required: '必填', columns: '列', indexes: '索引', unique: '唯一', index: '索引', name: '名称', links: '引用了', linkedBy: '被引用', checks: '约束条件', definition: '定义',
    run: '执行', running: '正在执行…', hint: '默认只读，修改数据前会先询问', writeSql: '在这里写 SQL，多条语句用 ; 隔开', history: '历史记录', forget: '清空记录', results: '执行结果会显示在这里',
    confirm: '这会修改数据库，确定执行吗？', confirmRemote: '这会修改 {host} 上的 {name}，它不在这台电脑上。确定执行吗？', hidden: '其中的函数会写入数据库，确定执行吗？', more: '还有 {count} 条', runIt: '执行并修改', cancel: '取消',
    result: '{count} 行', result1: '1 行', first: '共 {count} 行，显示前 {shown} 行', cut: '超过 {count} 行，显示前 {shown} 行', took: '{time} 秒', csv: '复制为 CSV', done: '已完成', changed: '已完成，修改了 {count} 行', statement: '第 {at} 条语句',
    none: '没有找到数据库', noneText: '会查找项目 .env 文件里的 DATABASE_URL 等地址，以及正在运行的 PostgreSQL、MySQL、MariaDB 容器。也可以点上方的齿轮，在插件设置里填写地址。',
    noPsqlText: '连接不在容器里的 PostgreSQL 需要它。安装后点「重新读取」。', noMysqlText: '连接不在容器里的 MySQL 或 MariaDB 需要它。安装后点「重新读取」。',
    refusedText: '请确认数据库已经启动，并且地址正确。', passwordText: '请检查{where}里的用户名和密码。', theSettings: '插件设置', theContainer: '容器环境变量', unknownText: '这个地址可能只在 Docker 内部有效，也可能是这台电脑没有联网。', slowText: '数据库可能正忙，也可能被防火墙拦住了。',
  },
}
const PER_PAGE = 100
const t = (key, values = {}) => (TEXT[kettu.locale] ?? TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => values[name] ?? '')
const figure = (value) => value.toLocaleString(kettu.locale)
const $ = (id) => document.getElementById(id)

function make(tag, properties = {}, ...children) {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(properties)) {
    if (name.startsWith('aria-') || name === 'role') element.setAttribute(name, value)
    else element[name] = value
  }
  element.append(...children.filter((child) => child !== null && child !== undefined && child !== ''))
  return element
}
function icon(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(name, value)
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  line.setAttribute('d', path)
  svg.append(line)
  return svg
}
const button = (label, onclick, className = 'button') => make('button', { type: 'button', className, textContent: label, onclick })

/** Copies a text, and says so on the button for a moment. */
function copy(text, from) {
  const area = make('textarea', { value: text })
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  const done = document.execCommand('copy')
  area.remove()
  from.focus()
  if (!done) return
  const label = from.textContent
  from.textContent = t('copied')
  setTimeout(() => (from.textContent = label), 1200)
}

// ---- Asking the script

let asked = 0
/** Only the answer to the latest question of a kind counts: the user may have gone on since. */
const latest = {}
function ask(type, more = {}) {
  asked += 1
  latest[type] = asked
  kettu.postMessage({ type, id: asked, ...more })
}
const here = (more = {}) => ({ connection: connection?.id, db, ...more })

// ---- What is open

let all = []
let connection = null
let db = ''
let tables = null
let databases = []
let table = null
let tab = 'rows'
let page = null
let total = null
let structure = null
let results = null
let failure = null
let waits = ''
let where = ''
let sort = ''
let descending = false
let history = []
/** What was written for each database, and what was open last. */
let look = { connection: '', places: {} }
let first = true

const nameOf = ({ schema, name }) => (showsSchema() ? `${schema}.${name}` : name)
const showsSchema = () => new Set((tables ?? []).map(({ schema }) => schema)).size > 1
const kindName = ({ kind }) => (kind === 'postgres' ? 'PostgreSQL' : 'MySQL')

let saving
function keep() {
  if (!connection) return
  look = { connection: connection.id, places: { ...look.places, [connection.id]: { db, table: table ? [table.schema, table.name] : null, tab, sql: $('sql').value.slice(0, 20_000) } } }
  // Only the last few, as nobody goes back to all of them.
  const places = Object.entries(look.places)
  if (places.length > 20) look.places = Object.fromEntries(places.slice(-20))
  clearTimeout(saving)
  saving = setTimeout(() => ask('look', { look }), 400)
}

function connect(id) {
  connection = all.find((one) => one.id === id) ?? all[0] ?? null
  const place = look.places[connection?.id] ?? {}
  db = place.db ?? ''
  databases = []
  tab = place.tab ?? 'rows'
  $('sql').value = place.sql ?? ''
  table = place.table ? { schema: place.table[0], name: place.table[1] } : null
  readTables()
}
function readTables(again = false) {
  tables = null
  forget()
  results = null
  if (!connection) return draw()
  waits = 'tables'
  ask('tables', here({ again }))
  draw()
}
function forget() {
  page = null
  total = null
  structure = null
  failure = null
  $('cell').hidden = true
}
const wanted = (more = {}) => ({ schema: table.schema, table: table.name, where, sort, descending, ...more })

function open(next, condition = '') {
  table = next
  where = condition
  sort = ''
  descending = false
  if (tab === 'sql') tab = 'rows'
  read()
}
function read(offset = 0) {
  forget()
  keep()
  if (table && tab === 'rows') {
    waits = 'rows'
    ask('rows', here({ wanted: wanted({ offset }) }))
    if (offset === 0 || total === null) ask('count', here({ wanted: wanted() }))
  } else if (table && tab === 'structure') {
    waits = 'structure'
    ask('structure', here({ wanted: wanted() }))
  }
  draw()
}

// ---- Drawing

function options(select, groups, value) {
  const now = JSON.stringify(groups)
  if (select.dataset.now !== now) {
    select.dataset.now = now
    const option = ([key, label]) => make('option', { value: key, textContent: label })
    select.replaceChildren(...groups.flatMap(([label, some]) => (label ? [make('optgroup', { label }, ...some.map(option))] : some.map(option))))
  }
  select.value = value
}

function drawBar() {
  const groups = new Map()
  const twice = new Set(all.map(({ title }) => title).filter((title, at, titles) => titles.indexOf(title) !== at))
  for (const one of all) {
    const group = one.from === 'env' ? one.projectName : one.from === 'docker' ? 'Docker' : t('settings')
    groups.set(group, [...(groups.get(group) ?? []), [one.id, `${one.title}${twice.has(one.title) ? ` · ${kindName(one)}` : ''}`]])
  }
  options($('connection'), [...groups], connection?.id ?? '')
  $('connection').hidden = all.length === 0
  const current = db || connection?.db || ''
  const others = databases.includes(current) || !current ? databases : [current, ...databases]
  $('db').hidden = connection?.kind !== 'postgres' || others.length < 2
  if (!$('db').hidden) options($('db'), [['', [...(current ? [] : [['', '…']]), ...others.map((name) => [name, name])]]], current)
  $('remote').hidden = !connection?.remote
  $('remote').textContent = t('remote')
  $('address').textContent = connection ? [kindName(connection), connection.host ? `${connection.host}:${connection.port}` : '', connection.container ? t('container', { name: connection.container }) : '', connection.from === 'env' ? `${connection.projectName}/${connection.where}` : ''].filter(Boolean).join(' · ') : ''
  $('address').title = $('address').textContent
}

function drawTables() {
  const typed = $('find').value.trim().toLowerCase()
  const some = (tables ?? []).filter((one) => `${one.schema}.${one.name}`.toLowerCase().includes(typed))
  const parts = []
  let schema = null
  for (const one of some) {
    if (showsSchema() && one.schema !== schema) parts.push(make('h2', { textContent: one.schema }))
    schema = one.schema
    parts.push(
      make(
        'button',
        { type: 'button', title: one.comment ? `${one.name}\n${one.comment}` : one.name, 'aria-current': String(same(one, table)), onclick: () => open(one) },
        make('span', { className: 'label', textContent: one.name }),
        make('span', { className: 'end', textContent: one.kind === 'view' ? t('view') : one.rows >= 0 ? short(one.rows) : '' }),
      ),
    )
  }
  if (some.length === 0) parts.push(make('p', { className: 'empty', textContent: tables === null ? (waits ? t('connecting') : '') : t(tables.length === 0 ? 'noTables' : 'noMatch') }))
  const top = $('tables').scrollTop
  $('tables').replaceChildren(...parts)
  $('tables').scrollTop = top
  options($('pick'), [['', [...(table ? [] : [['', t('chooseTable')]]), ...(tables ?? []).map((one) => [JSON.stringify([one.schema, one.name]), nameOf(one)])]]], table ? JSON.stringify([table.schema, table.name]) : '')
}
const same = (one, other) => one?.schema === other?.schema && one?.name === other?.name
const short = (count) => (count >= 1_000_000 ? `${Number((count / 1_000_000).toFixed(1))}M` : count >= 10_000 ? `${Math.round(count / 1000)}K` : figure(count))

/** A grid of values, as strings, nulls, or the start of a long one with its length. */
function grid({ columns, rows, offset = 0, onOpen, head }) {
  const numbers = columns.map((column, at) => (column.sort ? column.sort === 'number' : rows.length > 0 && rows.every((row) => row[at] === null || (typeof row[at] === 'string' && /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(row[at])))))
  return make(
    'table',
    { className: 'grid' },
    make('thead', {}, make('tr', {}, make('th', { className: 'at' }), ...columns.map((column, at) => make('th', { className: numbers[at] ? 'number' : '' }, head(column))))),
    make(
      'tbody',
      {},
      ...rows.map((row, at) =>
        make(
          'tr',
          {},
          make('td', { className: 'at', textContent: figure(offset + at + 1) }),
          ...row.map((value, column) => {
            const bytes = columns[column].sort === 'bytes' && value !== null
            const cell = make('td', {
              className: value === null ? 'null' : bytes ? 'bytes' : numbers[column] ? 'number' : '',
              textContent: value === null ? 'NULL' : bytes ? t('bytes', { count: figure(Number(value)) }) : (typeof value === 'string' ? value : value.t).slice(0, 200).replace(/\s+/g, ' '),
            })
            cell.onclick = () => {
              document.querySelector('td.open')?.classList.remove('open')
              cell.classList.add('open')
              onOpen(at, column, value)
            }
            return cell
          }),
        ),
      ),
    ),
  )
}

/** The value as the database's own SQL writes it. */
function sqlText(value, column) {
  if (column.sort === 'number' && /^-?\d+(?:\.\d+)?$/.test(value)) return value
  return `'${(connection.kind === 'mysql' ? value.replace(/\\/g, '\\\\') : value).replace(/'/g, "''")}'`
}
const sqlName = (name) => (connection.kind === 'mysql' ? `\`${name.replace(/`/g, '``')}\`` : /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`)

function drawCell({ name, value, bytes, length, actions = [] }) {
  let shown = value ?? t('nothing')
  if (!bytes && value && /^\s*[[{]/.test(value) && value.length < 200_000) {
    try {
      shown = JSON.stringify(JSON.parse(value), null, 2)
    } catch {
      // It only looks like JSON.
    }
  }
  if (bytes && value) shown = value.replace(/(..)(?=.)/g, '$1 ')
  const say = make('span', { textContent: value === null ? '' : bytes ? [length ? t('bytes', { count: figure(length) }) : '', length > 4096 ? t('firstBytes') : ''].filter(Boolean).join(' · ') : length > 80 ? t('characters', { count: figure(length) }) : '' })
  const copies = value === null ? null : button(t('copy'), (event) => copy(value, event.currentTarget))
  $('cell').replaceChildren(make('header', {}, make('strong', { textContent: name }), say, ...actions, copies, button(t('close'), closeCell)), make('pre', { tabIndex: 0, textContent: shown }))
  $('cell').hidden = false
}
function closeCell() {
  $('cell').hidden = true
  document.querySelector('td.open')?.classList.remove('open')
}

let opened = null
/** Types PostgreSQL and MySQL do not compare with =. */
const NOT_EQUAL = /^(?:json|xml|point|line|lseg|box|path|polygon|circle|geometry|geography)$/i
function openTableCell(row, at, value) {
  const column = page.columns[at]
  const text = value === null ? null : typeof value === 'string' ? value : value.t
  const actions = []
  const link = page.links.find(({ columns }) => columns.length === 1 && columns[0] === column.name)
  if (link && text !== null) actions.push(button(t('follow', { table: link.table }), () => open(tables.find((one) => one.schema === link.schema && one.name === link.table) ?? { schema: link.schema, name: link.table }, `${sqlName(link.to[0])} = ${sqlText(text, column)}`)))
  if (column.sort !== 'bytes' && typeof value !== 'object' && !NOT_EQUAL.test(column.base) && !(connection.kind === 'mysql' && /^json/.test(column.base))) actions.push(button(t('onlyThis'), () => filter(`${sqlName(column.name)} = ${sqlText(text, column)}`)))
  if (value === null) actions.push(button(t('onlyThis'), () => filter(`${sqlName(column.name)} is null`)))
  opened = { name: column.name, actions, length: column.sort === 'bytes' ? Number(text) : (text?.length ?? 0), bytes: column.sort === 'bytes' }
  if (value !== null && (column.sort === 'bytes' || typeof value === 'object')) {
    drawCell({ ...opened, value: '', length: 0 })
    ask('cell', here({ wanted: wanted({ offset: page.offset + row }), column: column.name }))
  } else {
    latest.cell = 0
    drawCell({ ...opened, value: text })
  }
}
function openResultCell(result, row, at, value) {
  const text = value === null ? null : typeof value === 'string' ? value : value.t
  opened = { name: results.results[result].columns[at], actions: [], length: typeof value === 'object' && value ? value.n : (text?.length ?? 0), bytes: false }
  latest.cell = 0
  drawCell({ ...opened, value: text })
  if (value !== null && typeof value === 'object') ask('value', { result, row, column: at })
}
function filter(condition) {
  where = condition
  read()
}

function drawRows() {
  if (!page) return make('p', { className: 'empty', textContent: t('loading') })
  if (page.rows.length === 0 && page.columns.length > 0 && page.offset === 0) return make('p', { className: 'empty', textContent: t(where.trim() ? 'noRowsMatch' : 'noRows') })
  const head = (column) => {
    const mark = sort === column.name ? (descending ? '↓' : '↑') : ''
    const one = make('button', { type: 'button', title: [t('sortBy', { name: column.name }), column.type, column.comment].filter(Boolean).join('\n') }, column.name, make('small', { textContent: mark || column.type.replace(/\(.*$/s, '').replace('character varying', 'varchar').replace('timestamp with time zone', 'timestamptz').replace('timestamp without time zone', 'timestamp') }))
    one.onclick = () => {
      if (sort !== column.name) [sort, descending] = [column.name, false]
      else if (!descending) descending = true
      else [sort, descending] = ['', false]
      read()
    }
    return one
  }
  return grid({ columns: page.columns, rows: page.rows, offset: page.offset, onOpen: openTableCell, head })
}

/** A table of texts, without the columns that hold none. */
function sheet(titles, rows) {
  const kept = titles.map((_title, at) => rows.some((row) => row.children[at].textContent !== ''))
  titles = titles.filter((_title, at) => kept[at])
  for (const row of rows) [...row.children].forEach((cell, at) => kept[at] || cell.remove())
  return make('div', { className: 'frame' }, make('table', {}, make('thead', {}, make('tr', {}, ...titles.map((title) => make('th', { textContent: title })))), make('tbody', {}, ...rows)))
}
const field = (content, className = '') => make('td', { className }, content)
function drawStructure() {
  if (!structure) return make('p', { className: 'empty', textContent: t('loading') })
  const { columns, indexes, links, linkedBy, checks, definition, key } = structure
  const parts = []
  const part = (title, content) => parts.push(make('h3', { textContent: title }), content)
  part(
    t('columns'),
    sheet(
      [t('column'), t('type'), '', t('fallback'), t('about')],
      columns.map((column) =>
        make(
          'tr',
          {},
          field(column.name, 'mono'),
          field(column.type, 'mono note'),
          field([key.includes(column.name) ? t('key') : column.nullable ? '' : t('required'), column.extra].filter(Boolean).join(' · '), 'note'),
          field(column.fallback, 'mono note'),
          field(column.comment),
        ),
      ),
    ),
  )
  if (indexes.length > 0) {
    part(t('indexes'), sheet([t('name'), t('columns'), ''], indexes.map((index) => {
      const row = make('tr', {}, field(index.name, 'mono'), field(index.columns.join(', '), 'mono'), field(index.primary ? t('key') : index.unique ? t('unique') : '', 'note'))
      row.title = index.about
      return row
    })))
  }
  const linkRows = (some, out) =>
    some.map((link) => {
      const to = button(`${link.schema}.${link.table}`, () => open(tables.find((one) => one.schema === link.schema && one.name === link.table) ?? { schema: link.schema, name: link.table }), 'link')
      return make('tr', {}, field((out ? link.columns : link.to).join(', '), 'mono'), field('→', 'note'), field(make('span', {}, to, ` (${(out ? link.to : link.columns).join(', ')})`), 'mono'))
    })
  if (links.length > 0) part(t('links'), sheet([t('column'), '', t('table')], linkRows(links, true)))
  if (linkedBy.length > 0) part(t('linkedBy'), sheet([t('column'), '', t('table')], linkRows(linkedBy, false)))
  if (checks.length > 0) part(t('checks'), make('pre', { textContent: checks.join('\n') }))
  if (definition) part(t('definition'), make('pre', { textContent: definition }))
  return make('div', { className: 'sheet' }, ...parts)
}

function drawResults() {
  if (!results) return make('p', { className: 'empty', textContent: waits === 'run' ? t('running') : t('results') })
  if (results.results.length === 0 && !failure) return make('p', { className: 'empty', textContent: t('results') })
  const several = results.results.length > 1
  return make(
    'div',
    {},
    ...results.results.map((result, at) => {
      const { rows, count, cut, status, columns } = result
      const said =
        columns.length === 0 && count === 0
          ? /^\d+$/.test(status) ? t(status === '0' ? 'done' : 'changed', { count: figure(Number(status)) }) : status || t('noRows')
          : cut ? t('cut', { count: figure(count), shown: figure(rows.length) }) : rows.length < count ? t('first', { count: figure(count), shown: figure(rows.length) }) : t(count === 1 ? 'result1' : 'result', { count: figure(count) })
      const line = make('span', { textContent: [several ? t('statement', { at: at + 1 }) : '', said, !several && results.took ? t('took', { time: (results.took / 1000).toFixed(2) }) : ''].filter(Boolean).join(' · ') })
      const csv = button(t('csv'), (event) => {
        copying = event.currentTarget
        ask('csv', { result: at })
      })
      return make(
        'section',
        { className: 'result' },
        make('header', {}, line, columns.length > 0 && count > 0 ? csv : null),
        rows.length > 0 ? make('div', { className: 'frame' }, grid({ columns: columns.map((name) => ({ name })), rows, onOpen: (row, column, value) => openResultCell(at, row, column, value), head: ({ name }) => name })) : null,
      )
    }),
  )
}
let copying = null

function drawFoot() {
  const shows = tab === 'rows' && page !== null && page.rows.length > 0
  $('foot').hidden = !shows
  if (!shows) return
  const from = page.offset + 1
  const to = page.offset + page.rows.length
  const estimate = !where.trim() && table.rows > to ? table.rows : null
  const exact = total ?? (page.more ? null : to)
  $('range').textContent = exact !== null ? t('of', { from: figure(from), to: figure(to), total: figure(Math.max(exact, to)) }) : estimate !== null ? t('aboutOf', { from: figure(from), to: figure(to), total: figure(estimate) }) : t('range', { from: figure(from), to: figure(to) })
  $('before').disabled = page.offset === 0
  $('next').disabled = !page.more
}

/** What to do about a database that cannot be asked. */
function advice({ kind }) {
  const install = {
    noPsql: 'macOS:    brew install libpq\nDebian:   sudo apt install postgresql-client\nWindows:  winget install PostgreSQL.PostgreSQL.17',
    noMysql: 'macOS:    brew install mysql-client\nDebian:   sudo apt install default-mysql-client\nWindows:  winget install Oracle.MySQL',
  }[kind]
  const text = { noPsql: 'noPsqlText', noMysql: 'noMysqlText', refused: 'refusedText', password: 'passwordText', unknown: 'unknownText', slow: 'slowText' }[kind]
  const where = connection?.from === 'env' ? ` ${connection.projectName}/${connection.where.split(' · ')[0]} ` : t(connection?.from === 'docker' ? 'theContainer' : 'theSettings')
  return { install, text: text ? t(text, { where }).replace(/ {2,}/g, ' ').replace(' .', '.') : '' }
}
function drawState() {
  const none = all.length === 0 && !waits
  const broken = tables === null && failure
  $('state').hidden = !none && !broken && !(all.length === 0 && waits)
  $('main').hidden = !$('state').hidden
  if ($('state').hidden) return
  const again = button(t('again'), () => start(true))
  if (waits && all.length === 0) $('state').replaceChildren(make('p', { textContent: t('loading') }))
  else if (none) $('state').replaceChildren(make('strong', { textContent: failure?.title ?? t('none') }), make('p', { textContent: failure?.detail ?? t('noneText') }), again)
  else {
    const { install, text } = advice(failure)
    $('state').replaceChildren(make('strong', { textContent: failure.title }), ...(text ? [make('p', { textContent: text })] : []), ...(install ?? failure.detail ? [make('pre', { textContent: install ?? failure.detail })] : []), button(t('again'), () => readTables(true)))
  }
}

function draw() {
  document.documentElement.lang = kettu.locale
  for (const [id, key] of [['find', 'find'], ['where', 'where'], ['sql', 'writeSql']]) {
    $(id).placeholder = t(key)
    $(id).setAttribute('aria-label', t(key))
  }
  for (const [id, key] of [['connection', 'connection'], ['db', 'db'], ['pick', 'table'], ['history', 'history']]) {
    $(id).title = t(key)
    $(id).setAttribute('aria-label', t(key))
  }
  $('again').title = t('again')
  $('again').setAttribute('aria-label', t('again'))
  $('before').textContent = t('before')
  $('next').textContent = t('next')
  $('clear').textContent = t('clear')
  $('as-sql').textContent = t('asSql')
  $('as-sql').title = t('asSqlText')
  $('hint').textContent = t('hint')
  $('run').textContent = `${t('run')} ${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘↩' : 'Ctrl+↩'}`
  $('run').disabled = waits === 'run'
  drawBar()
  drawState()
  drawTables()
  for (const name of ['rows', 'structure', 'sql']) {
    $(`tab-${name}`).textContent = t(name)
    $(`tab-${name}`).setAttribute('aria-selected', String(tab === name))
  }
  $('name').textContent = tab !== 'sql' && table ? nameOf(table) : ''
  $('comment').textContent = tab !== 'sql' && table ? (table.comment ?? '') : ''
  $('comment').title = $('comment').textContent
  $('filter').hidden = tab !== 'rows' || !table
  if (document.activeElement !== $('where')) $('where').value = where
  $('clear').hidden = !where.trim()
  $('editor').hidden = tab !== 'sql'
  drawHistory()
  $('error').hidden = !failure || tables === null
  if (failure && tables !== null) {
    const nth = results?.at !== undefined && results.results.length > 0 ? ` · ${t('statement', { at: results.at + 1 })}` : ''
    $('error').replaceChildren(make('strong', { textContent: failure.title + nth }), ...(failure.detail ? [make('pre', { textContent: failure.detail })] : []))
  }
  const top = $('content')
  top.replaceChildren(
    tab === 'sql' ? drawResults()
    : !table ? make('p', { className: 'empty', textContent: tables === null ? t('connecting') : tables.length === 0 ? t('noTables') : t('chooseTable') })
    : failure ? ''
    : tab === 'structure' ? drawStructure() : drawRows(),
  )
  top.scrollTop = 0
  drawFoot()
}
function drawHistory() {
  const some = history.filter((one) => one.connection === connection?.id)
  $('history').hidden = some.length === 0
  options($('history'), [['', [['', t('history')], ...some.map(({ sql }, at) => [String(at), sql.replace(/\s+/g, ' ').slice(0, 80)]), ['clear', t('forget')]]]], '')
}

// ---- What the user does

function runSql(write = false) {
  const area = $('sql')
  const chosen = area.value.slice(area.selectionStart, area.selectionEnd).trim()
  const sql = write ? agreed : chosen || area.value.trim()
  if (!sql || waits === 'run') return
  agreed = sql
  $('ask').hidden = true
  closeCell()
  failure = null
  results = null
  waits = 'run'
  ask('run', here({ sql, write }))
  keep()
  draw()
}
let agreed = ''
function drawAsk({ confirm, writes, hidden }) {
  const question = hidden ? t('hidden') : connection.remote ? t('confirmRemote', { name: connection.title, host: connection.host }) : t('confirm')
  const no = button(t('cancel'), () => {
    $('ask').hidden = true
    $('sql').focus()
  })
  $('ask').replaceChildren(make('strong', { textContent: question }), make('pre', { textContent: [...confirm, ...(writes > confirm.length ? [t('more', { count: writes - confirm.length })] : [])].join('\n') }), make('div', { className: 'acts' }, button(t('runIt'), () => runSql(true), 'button danger'), no))
  $('ask').hidden = false
  no.focus()
}

function start(again = false) {
  waits = 'connections'
  failure = null
  ask('connections', { again })
  draw()
}

$('again').append(icon('M20 11a8 8 0 1 0-2.300 6.300M20 5v6h-6'))
$('again').onclick = () => start(true)
$('connection').onchange = () => connect($('connection').value)
$('db').onchange = () => {
  db = $('db').value
  table = null
  readTables()
  keep()
}
$('find').oninput = drawTables
$('pick').onchange = () => {
  const [schema, name] = JSON.parse($('pick').value || '["",""]')
  const next = tables.find((one) => one.schema === schema && one.name === name)
  if (next) open(next)
}
for (const name of ['rows', 'structure', 'sql']) {
  $(`tab-${name}`).onclick = () => {
    if (tab === name) return
    tab = name
    $('ask').hidden = true
    closeCell()
    failure = null
    if (name === 'sql') {
      keep()
      draw()
      $('sql').focus()
    } else read()
  }
}
$('where').onkeydown = (event) => {
  // Not while Enter chooses a word of an input method.
  if (event.key === 'Enter' && !event.isComposing) filter($('where').value)
}
$('clear').onclick = () => {
  $('where').value = ''
  filter('')
}
$('as-sql').onclick = () => {
  const order = sort ? `\norder by ${sqlName(sort)}${descending ? ' desc' : ''}` : ''
  const from = connection.kind === 'postgres' && table.schema === 'public' ? sqlName(table.name) : `${sqlName(table.schema)}.${sqlName(table.name)}`
  const sql = `select *\nfrom ${from}${where.trim() ? `\nwhere ${where.trim()}` : ''}${order}\nlimit 100;`
  const before = $('sql').value.trim()
  $('sql').value = before && before !== sql ? `${before}\n\n${sql}` : sql
  $('tab-sql').click()
  // Chosen, so that Run takes this one.
  $('sql').setSelectionRange($('sql').value.length - sql.length, $('sql').value.length)
}
$('sql').oninput = keep
$('sql').onkeydown = (event) => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    runSql()
  }
}
$('run').onclick = () => runSql()
$('history').onchange = () => {
  const chosen = $('history').value
  if (chosen === 'clear') {
    history = history.filter((one) => one.connection !== connection.id)
    ask('clear', { connection: connection.id })
    drawHistory()
  } else if (chosen !== '') {
    $('sql').value = history.filter((one) => one.connection === connection.id)[Number(chosen)].sql
    $('sql').focus()
    keep()
  }
  $('history').value = ''
}
$('before').onclick = () => turn(page.offset - PER_PAGE)
$('next').onclick = () => turn(page.offset + PER_PAGE)
function turn(offset) {
  const known = total
  read(Math.max(0, offset))
  total = known
}
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  closeCell()
  $('ask').hidden = true
})

// ---- What the script says

const HEAR = {
  connections(message) {
    all = message.all
    history = message.history
    if (first && message.look?.places) look = message.look
    first = false
    const known = all.some(({ id }) => id === connection?.id)
    if (known) {
      connection = all.find(({ id }) => id === connection.id)
      readTables(true)
    } else connect(look.connection)
  },
  tables(message) {
    ;({ tables, databases } = message)
    table = tables.find((one) => same(one, table)) ?? null
    if (tab === 'sql') draw()
    else read()
  },
  rows(message) {
    page = message
    draw()
  },
  count(message) {
    total = message.count
    drawFoot()
  },
  structure(message) {
    structure = message.structure
    draw()
  },
  cell(message) {
    drawCell({ ...opened, value: message.value, length: message.bytes ? opened.length : (message.value?.length ?? 0) })
  },
  value(message) {
    drawCell({ ...opened, value: message.value })
  },
  csv({ text }) {
    if (copying?.isConnected) copy(text, copying)
  },
  run(message) {
    if (message.confirm) {
      draw()
      return drawAsk(message)
    }
    results = message
    failure = message.failed ?? null
    if (results.results.length > 0 || !failure) history = [{ connection: connection.id, sql: agreed }, ...history.filter((one) => one.connection !== connection.id || one.sql !== agreed)]
    draw()
  },
  look() {},
  clear() {},
}
kettu.onMessage((message) => {
  if (message.id !== latest[message.type]) return
  // A count that takes too long is no trouble: the estimate stays.
  if (message.error && message.type === 'count') return
  if (waits === message.type) waits = ''
  if (message.error) {
    failure = message.error
    return draw()
  }
  HEAR[message.type]?.(message)
})
kettu.onLocale(() => draw())
start()
