// The catalog: a list to search and filter, a page for one model, and up to four side by side. The
// script hands over the list; searching and sorting happen here.

import { List } from './list.js'

const TEXT = {
  en: {
    find: 'Search by name, maker or ID', makers: 'All makers', back: 'Back', newest: 'Newest', cheapest: 'Cheapest', context: 'Largest context', name: 'Name', sort: 'Sort by', kind: 'Kind', maker: 'Maker',
    chat: 'Chat', image: 'Image', video: 'Video', embedding: 'Embedding', speech: 'Speech', transcription: 'Transcription', reranking: 'Reranking', realtime: 'Realtime',
    reasoning: 'Reasoning', tools: 'Tools', images: 'Reads images', pdf: 'Reads PDF', audio: 'Hears audio', watch: 'Watches video', open: 'Open weights',
    count: '{count} of {all}', reading: 'Getting the list from models.dev…', failed: 'The list could not be read', failedText: 'It comes from models.dev. This computer may be offline.', stale: 'The list could not be brought up to date. This is from {date}.', again: 'Try again', none: 'No model matches', clear: 'Clear the filters',
    model: 'Model', abilities: 'Abilities', size: 'Context', output: 'Max output', in: 'Input', out: 'Output', released: 'Released', free: 'Free', noPrice: 'No price', deprecated: 'Being retired',
    copy: 'Copy the ID', copied: 'Copied', add: 'Add to the comparison', drop: 'Take out of the comparison', full: 'Four at most can be compared', compare: 'Compare', one: 'Choose one more to compare', chosen: 'Compare:', side: 'Side by side',
    tokens: '{count} tokens', cutoff: 'Knowledge until', takes: 'Reads', gives: 'Writes', license: 'Licence', yes: 'Yes', no: 'No', text: 'Text',
    priceAt: 'price at {name}', read: 'Cached input', write: 'Cache write', over: 'Above {size} of input: {in} in, {out} out',
    marks: 'Benchmarks', marksNote: 'From different sources and set-ups, so compare them with care.', offers: 'Prices and IDs at {count} providers', offersOne: 'Price and ID at 1 provider', noOffers: 'No provider on the list has it', provider: 'Provider', id: 'Model ID', all: 'Show all {count}',
    call: 'Cost of 100K in, 10K out', foot: 'Prices in US dollars for a million tokens · models.dev, {date}', renew: 'Refresh', renewing: 'Refreshing…',
  },
  'zh-CN': {
    find: '搜索名称、厂商或 ID', makers: '全部厂商', back: '返回', newest: '最新发布', cheapest: '价格最低', context: '上下文最大', name: '名称', sort: '排序', kind: '类型', maker: '厂商',
    chat: '对话', image: '图像', video: '视频', embedding: '向量', speech: '语音合成', transcription: '语音识别', reranking: '重排', realtime: '实时',
    reasoning: '推理', tools: '工具调用', images: '看图片', pdf: '读 PDF', audio: '听音频', watch: '看视频', open: '开放权重',
    count: '{count} / {all}', reading: '正在从 models.dev 读取列表…', failed: '列表读取失败', failedText: '数据来自 models.dev，这台电脑可能没有联网。', stale: '列表更新失败，下面是 {date} 的数据。', again: '重试', none: '没有匹配的模型', clear: '清除筛选',
    model: '模型', abilities: '能力', size: '上下文', output: '最大输出', in: '输入', out: '输出', released: '发布日期', free: '免费', noPrice: '没有价格', deprecated: '即将下线',
    copy: '复制 ID', copied: '已复制', add: '加入对比', drop: '移出对比', full: '最多对比 4 个', compare: '对比', one: '再选一个即可对比', chosen: '对比：', side: '模型对比',
    tokens: '{count} Token', cutoff: '知识截止', takes: '可读取', gives: '可生成', license: '许可', yes: '是', no: '否', text: '文本',
    priceAt: '{name} 的价格', read: '缓存输入', write: '缓存写入', over: '输入超过 {size} 时：输入 {in}，输出 {out}',
    marks: '评测成绩', marksNote: '来源和测试条件各不相同，仅供参考。', offers: '{count} 家服务商的价格和 ID', noOffers: '列表里没有服务商提供它', provider: '服务商', id: '模型 ID', all: '显示全部 {count} 条',
    call: '10 万输入 + 1 万输出的费用', foot: '价格单位：美元 / 百万 Token · models.dev，{date}', renew: '刷新', renewing: '正在刷新…',
  },
}
const t = (key, values = {}) => (TEXT[kettu.locale] ?? TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => values[name] ?? '')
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
const ICONS = {
  back: 'M15 18l-6-6 6-6', plus: 'M12 5v14M5 12h14', check: 'M5 12.5l4.5 4.5L19 7.5', close: 'M7 7l10 10M17 7L7 17', copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  reasoning: 'M9.5 18h5M10.5 21h3M8.5 14.5A6 6 0 1 1 15.500 14.500c-.8.7-1 1.300-1 2h-5c0-.7-.2-1.300-1-2z',
  tools: 'M14.500 6.500a4 4 0 0 0-5.200 5.200L4 17l3 3 5.300-5.300a4 4 0 0 0 5.200-5.200L15 12l-3-3z',
  images: 'M4 5h16v14H4zM4 16l4.500-4.500 3.500 3.500 2.500-2.500L20 18M15.500 9.200v.1',
  pdf: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6', audio: 'M5 10v4M9 7v10M13 4v16M17 8v8M21 11v2', watch: 'M4 6h11v12H4zM15 10.500l5-3v9l-5-3', open: 'M6 11h12v9H6zM9 11V8a3.500 3.500 0 0 1 6.700-1.400',
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value)
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  line.setAttribute('d', ICONS[name])
  svg.append(line)
  return svg
}

// ---- What is known, and what the user looks for

let models = []
let coming = { round: 0, models: [] }
let byId = new Map()
let at = 0
let busy = true
let failure = ''
const offers = new Map()
/** The needs, the order and what is chosen last until the page is opened again; the words do not. */
const look = { needs: [], sort: 'newest', chosen: [], kind: 'chat' }
let query = ''
let maker = ''
let shown = []
/** What is on screen: the list, one model by its ID, or the comparison. Going back leads through them. */
let place = { is: 'list' }
const before = []

const NEEDS = {
  reasoning: (model) => model.reasoning,
  tools: (model) => model.tools,
  images: (model) => model.takes.includes('image'),
  pdf: (model) => model.takes.includes('pdf'),
  audio: (model) => model.takes.includes('audio'),
  watch: (model) => model.takes.includes('video'),
  open: (model) => model.open,
}
const usual = ({ price }) => (price ? price.in * 3 + price.out : Infinity)
const SORTS = {
  newest: (a, b) => b.released.localeCompare(a.released) || a.name.localeCompare(b.name),
  // What is free somewhere says little about what a model costs, so it comes after what is paid for.
  cheapest: (a, b) => Number(!usual(a)) - Number(!usual(b)) || usual(a) - usual(b) || SORTS.newest(a, b),
  context: (a, b) => b.context - a.context || SORTS.newest(a, b),
  name: (a, b) => a.name.localeCompare(b.name),
}
const flat = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

// ---- How things are written

function money(value) {
  if (value < 0) return '–'
  const short = String(Number(value.toFixed(value < 0.1 ? 4 : value < 1 ? 3 : 2)))
  // $0.30 rather than $0.3, but $4 rather than $4.00.
  return `$${/\.\d$/.test(short) ? `${short}0` : short}`
}
/** 1,048,576 is a million to everyone who writes about models, and 131,072 is 128K. */
function amount(value) {
  if (!value) return '–'
  const binary = value % 1024 === 0 && Number.isInteger(Math.log2(value / 1024))
  const thousands = value / (binary ? 1024 : 1000)
  const step = binary ? 1024 : 1000
  if (thousands >= step) return `${Number((thousands / step).toFixed(2))}M`
  return thousands >= 1 ? `${Number(thousands.toFixed(thousands < 10 ? 1 : 0))}K` : String(value)
}
function date(text, long = false) {
  if (!text) return '–'
  const [year, month, day] = text.split('-').map(Number)
  if (!month) return String(year)
  const form = { year: 'numeric', month: long || kettu.locale === 'zh-CN' ? 'long' : 'short', ...(day ? { day: 'numeric' } : {}) }
  return new Date(year, month - 1, day || 1).toLocaleDateString(kettu.locale, form)
}
const when = () => new Date(at).toLocaleString(kettu.locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const pair = ({ price }) => (!price ? t('noPrice') : price.in === 0 && price.out === 0 ? t('free') : `${money(price.in)} / ${money(price.out)}`)
const MODES = { text: 'text', image: 'image', pdf: 'PDF', audio: 'audio', video: 'video' }
const modes = (list) => {
  const names = { image: t('image'), video: t('video'), text: t('text'), audio: kettu.locale === 'zh-CN' ? '音频' : 'Audio', pdf: 'PDF' }
  return list.map((mode) => names[mode] ?? MODES[mode] ?? mode).join(kettu.locale === 'zh-CN' ? '、' : ', ') || '–'
}

// ---- The list

const list = new List($('list'), $('space'), $('rows'))
const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16

function pickButton(model) {
  const on = look.chosen.includes(model.id)
  const full = !on && look.chosen.length >= 4
  const label = full ? t('full') : t(on ? 'drop' : 'add')
  const button = make('button', { type: 'button', className: 'pick', title: label, 'aria-label': `${label}: ${model.name}`, 'aria-pressed': String(on), disabled: full }, icon(on ? 'check' : 'plus'))
  button.addEventListener('click', (event) => {
    event.stopPropagation()
    look.chosen = on ? look.chosen.filter((id) => id !== model.id) : [...look.chosen, model.id]
    keep()
    draw()
  })
  return button
}

function rowOf(model) {
  const can = Object.keys(NEEDS).filter((need) => NEEDS[need](model))
  const row = make(
    'div',
    { className: `row${look.chosen.includes(model.id) ? ' chosen-row' : ''}`, role: 'listitem' },
    make(
      'div',
      { className: 'who' },
      make('div', { className: 'name' }, make('button', { type: 'button', textContent: model.name }), model.old ? make('span', { className: 'badge warn', textContent: t('deprecated') }) : null),
      make('div', { className: 'sub' }, model.by, make('span', { className: 'narrow', textContent: ` · ${amount(model.context)} · ${date(model.released)}` })),
    ),
    make('div', { className: 'price narrow', textContent: pair(model) }),
    make('div', { className: 'wide can' }, ...can.map((need) => make('span', { title: t(need) }, icon(need)))),
    make('div', { className: 'wide', textContent: amount(model.context) }),
    make('div', { className: 'wide', textContent: amount(model.output) }),
    make('div', { className: 'wide', textContent: model.price ? money(model.price.in) : '–' }),
    make('div', { className: 'wide', textContent: model.price ? money(model.price.out) : '–' }),
    make('div', { className: 'wide', textContent: date(model.released) }),
    pickButton(model),
  )
  row.addEventListener('click', () => go({ is: 'model', id: model.id }))
  return row
}

function filter() {
  const words = flat(query).split(' ').filter(Boolean)
  const ofKind = models.filter((model) => model.kind === look.kind)
  shown = ofKind
    .filter((model) => (!maker || model.maker === maker) && look.needs.every((need) => NEEDS[need](model)) && words.every((word) => model.text.includes(word)))
    .sort(SORTS[look.sort] ?? SORTS.newest)
  return ofKind.length
}

function drawBar() {
  const isList = place.is === 'list'
  $('back').hidden = isList
  $('title').hidden = place.is !== 'compare'
  $('title').textContent = t('side')
  for (const id of ['find', 'maker', 'kind', 'sort', 'needs']) $(id).hidden = !isList || models.length === 0
}

function options(select, entries, value) {
  const now = JSON.stringify(entries)
  if (select.dataset.entries !== now) {
    select.dataset.entries = now
    select.replaceChildren(...entries.map(([key, label]) => make('option', { value: key, textContent: label })))
  }
  select.value = value
}

function drawList() {
  const all = filter()
  options($('sort'), ['newest', 'cheapest', 'context', 'name'].map((key) => [key, t(key)]), look.sort)
  const kinds = ['chat', 'image', 'video', 'embedding', 'speech', 'transcription', 'reranking', 'realtime'].filter((kind) => models.some((model) => model.kind === kind))
  options($('kind'), kinds.map((kind) => [kind, t(kind)]), look.kind)
  const makers = new Map()
  for (const model of models) if (model.kind === look.kind) makers.set(model.maker, [model.by, (makers.get(model.maker)?.[1] ?? 0) + 1])
  if (maker && !makers.has(maker)) makers.set(maker, [maker, 0])
  // Those with many models first, as they are looked for most.
  options($('maker'), [['', t('makers')], ...[...makers].sort((a, b) => b[1][1] - a[1][1] || a[1][0].localeCompare(b[1][0])).map(([id, [name, count]]) => [id, `${name} (${count})`])], maker)
  $('needs').replaceChildren(
    ...Object.keys(NEEDS).map((need) => {
      const chip = make('button', { type: 'button', className: 'chip', 'aria-pressed': String(look.needs.includes(need)) }, icon(need), t(need))
      chip.addEventListener('click', () => {
        look.needs = look.needs.includes(need) ? look.needs.filter((one) => one !== need) : [...look.needs, need]
        keep()
        draw(true)
        // The chips are new ones now.
        $('needs').children[Object.keys(NEEDS).indexOf(need)]?.focus()
      })
      return chip
    }),
    make('span', { className: 'count', textContent: t('count', { count: shown.length, all }) }),
  )
  const heading = (key, label, className = 'wide') => {
    const cell = make('div', { className })
    if (!key) cell.textContent = label
    else {
      const button = make('button', { type: 'button', textContent: label, 'aria-pressed': String(look.sort === key) })
      button.addEventListener('click', () => sortBy(key))
      cell.append(button)
    }
    return cell
  }
  $('head').replaceChildren(heading('name', t('model'), ''), heading('', t('abilities'), 'wide can'), heading('context', t('size')), heading('', t('output')), heading('cheapest', t('in')), heading('', t('out')), heading('newest', t('released')), make('div'))
  const height = Math.round(rem() * 3.2)
  list.set(shown.length, height, (index) => rowOf(shown[index]))
}

function sortBy(key) {
  look.sort = key
  keep()
  draw(true)
}

// ---- One model

function copyable(text) {
  const button = make('button', { type: 'button', className: 'id', title: t('copy') }, make('span', { textContent: text }), icon('copy'))
  button.addEventListener('click', (event) => {
    event.stopPropagation()
    const area = make('textarea', { value: text })
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    const done = document.execCommand('copy')
    area.remove()
    button.focus()
    if (!done) return
    button.replaceChildren(make('span', { textContent: t('copied') }), icon('check'))
    setTimeout(() => button.replaceChildren(make('span', { textContent: text }), icon('copy')), 1200)
  })
  return button
}
const fact = (label, value, small) => make('div', {}, make('dt', { textContent: label }), make('dd', {}, value, small ? make('small', { textContent: small }) : null))
const cell = (text, className = '') => make('td', { className }, text)

let allOffers = false
function drawModel() {
  const model = byId.get(place.id)
  if (!model) return go({ is: 'list' }, true)
  const { price } = model
  const on = look.chosen.includes(model.id)
  const add = make('button', { type: 'button', className: 'button', textContent: t(on ? 'drop' : 'add'), disabled: !on && look.chosen.length >= 4, title: !on && look.chosen.length >= 4 ? t('full') : '' })
  add.addEventListener('click', () => {
    look.chosen = on ? look.chosen.filter((id) => id !== model.id) : [...look.chosen, model.id]
    keep()
    draw()
  })
  const parts = [
    make('h1', {}, model.name, model.old ? make('span', { className: 'badge warn', textContent: t('deprecated') }) : null),
    make('p', { className: 'muted', textContent: model.by }),
    model.about ? make('p', { textContent: model.about }) : null,
    make('div', { className: 'badges' }, ...Object.keys(NEEDS).filter((need) => NEEDS[need](model)).map((need) => make('span', { className: 'badge' }, icon(need), t(need)))),
    make('div', { className: 'acts' }, add, copyable(model.id)),
    make(
      'dl',
      { className: 'facts' },
      fact(t('in'), price ? money(price.in) : '–', price ? t('priceAt', { name: model.at }) : ''),
      fact(t('out'), price ? money(price.out) : '–'),
      price && price.read >= 0 ? fact(t('read'), money(price.read)) : null,
      price && price.write >= 0 ? fact(t('write'), money(price.write)) : null,
      fact(t('size'), amount(model.context), t('tokens', { count: model.context.toLocaleString(kettu.locale) })),
      fact(t('output'), amount(model.output), t('tokens', { count: model.output.toLocaleString(kettu.locale) })),
      fact(t('released'), date(model.released)),
      model.cutoff ? fact(t('cutoff'), date(model.cutoff)) : null,
      fact(t('takes'), modes(model.takes)),
      fact(t('gives'), modes(model.gives)),
      model.license ? fact(t('license'), model.license) : null,
    ),
    price?.over ? make('p', { className: 'muted', textContent: t('over', { size: amount(price.over.size), in: money(price.over.in), out: money(price.over.out) }) }) : null,
  ]
  parts.at(-1)?.style.setProperty('margin-top', '8px')
  // The provider whose price stands above comes first, the others follow by price.
  const some = offers.get(model.id)?.toSorted((a, b) => Number(b.name === model.at) - Number(a.name === model.at))
  if (some) {
    const several = some.length === 0 ? t('noOffers') : model.offers === 1 && TEXT[kettu.locale]?.offersOne ? t('offersOne') : t('offers', { count: model.offers })
    parts.push(make('h2', { textContent: several }))
    if (some.length > 0) {
      const rows = (allOffers ? some : some.slice(0, 15)).map((offer) =>
        make(
          'tr',
          { className: offer.old ? 'gone' : '' },
          cell(make('span', {}, offer.name, offer.old ? make('span', { className: 'badge warn', textContent: t('deprecated') }) : null)),
          cell(copyable(offer.id), 'which'),
          cell(offer.price ? money(offer.price.in) : '–', 'number'),
          cell(offer.price ? money(offer.price.out) : '–', 'number'),
          cell(offer.price ? money(offer.price.read) : '–', 'number'),
          cell(amount(offer.context), 'number'),
        ),
      )
      const head = make('tr', {}, ...[['provider'], ['id'], ['in', 'number'], ['out', 'number'], ['read', 'number'], ['size', 'number']].map(([key, className = '']) => make('th', { textContent: t(key), className })))
      parts.push(make('div', { className: 'scroll' }, make('table', {}, make('thead', {}, head), make('tbody', {}, ...rows))))
      if (rows.length < some.length) {
        const more = make('button', { type: 'button', className: 'button', textContent: t('all', { count: some.length }) })
        more.addEventListener('click', () => {
          allOffers = true
          draw()
        })
        parts.push(make('div', { className: 'acts' }, more))
      }
    }
  }
  if (model.marks.length > 0) {
    parts.push(
      make('h2', { textContent: t('marks') }),
      make('p', { className: 'muted', textContent: t('marksNote') }),
      make('div', { className: 'scroll' }, make('table', {}, make('tbody', {}, ...model.marks.map((mark) => make('tr', {}, cell(mark.name), cell(score(mark), 'number'), cell([mark.metric, mark.by].filter(Boolean).join(' · '), 'muted'), cell(date(mark.at), 'number muted')))))),
    )
  }
  $('page').replaceChildren(...parts.filter(Boolean))
}
const score = ({ score: value }) => Number(value.toFixed(2)).toLocaleString(kettu.locale)

// ---- Side by side

function drawCompare() {
  const some = look.chosen.map((id) => byId.get(id)).filter(Boolean)
  if (some.length < 2) return go({ is: 'list' }, true)
  /** `best` says which value wins, when they are not all the same. */
  const row = (label, value, text, best) => {
    const values = some.map(value)
    const good = best ? values.filter((one) => typeof one === 'number' && one >= 0 && Number.isFinite(one)) : []
    const winner = good.length > 1 && new Set(good).size > 1 ? best(...good) : null
    return make('tr', {}, make('th', { textContent: label }), ...some.map((model, index) => cell(text(values[index], model), winner !== null && values[index] === winner ? 'best' : '')))
  }
  const cost = (of) => (model) => (model.price ? of(model.price) : -1)
  const paid = (value) => (value < 0 ? '–' : money(value))
  const least = (...all) => Math.min(...all)
  const most = (...all) => Math.max(...all)
  const flag = (value) => t(value ? 'yes' : 'no')
  const common = [...new Set(some.flatMap(({ marks }) => marks.map(({ name }) => name)))].filter((name) => some.filter(({ marks }) => marks.some((mark) => mark.name === name)).length > 1)
  const head = make(
    'tr',
    {},
    make('th'),
    ...some.map((model) => {
      const open = make('button', { type: 'button', textContent: model.name })
      open.addEventListener('click', () => go({ is: 'model', id: model.id }))
      const drop = make('button', { type: 'button', className: 'pick', title: t('drop'), 'aria-label': `${t('drop')}: ${model.name}` }, icon('close'))
      drop.addEventListener('click', () => {
        look.chosen = look.chosen.filter((id) => id !== model.id)
        keep()
        draw()
      })
      return make('th', {}, make('div', { className: 'top' }, open, drop), make('small', { textContent: model.by }))
    }),
  )
  const rows = [
    row(t('in'), cost((price) => price.in), paid, least),
    row(t('out'), cost((price) => price.out), paid, least),
    row(t('read'), cost((price) => price.read), paid, least),
    row(t('call'), cost((price) => price.in * 0.1 + price.out * 0.01), paid, least),
    row(t('size'), (model) => model.context, amount, most),
    row(t('output'), (model) => model.output, amount, most),
    row(t('released'), (model) => model.released, (value) => date(value)),
    row(t('cutoff'), (model) => model.cutoff, (value) => date(value)),
    ...Object.keys(NEEDS).map((need) => row(t(need), NEEDS[need], flag)),
    // No winner here: the scores come from different sources and set-ups.
    ...common.map((name) => row(name, (model) => model.marks.find((mark) => mark.name === name)?.score ?? -1, (value, model) => (value < 0 ? '–' : score(model.marks.find((mark) => mark.name === name))))),
  ]
  $('page').replaceChildren(make('div', { className: 'scroll' }, make('table', { className: 'compare' }, make('thead', {}, head), make('tbody', {}, ...rows))), ...(common.length > 0 ? [make('p', { className: 'muted', textContent: t('marksNote') })] : []))
  $('page').lastElementChild.style.marginTop = common.length > 0 ? '8px' : ''
}

// ---- All of it

function drawBelow() {
  const some = look.chosen.map((id) => byId.get(id)).filter(Boolean)
  $('chosen').hidden = some.length === 0 || place.is === 'compare'
  const button = make('button', { type: 'button', className: 'button main', textContent: some.length > 1 ? t('compare') : t('one'), disabled: some.length < 2 })
  button.addEventListener('click', () => go({ is: 'compare' }))
  $('chosen').replaceChildren(
    make('span', { className: 'muted', textContent: t('chosen') }),
    ...some.map((model) => {
      const chip = make('button', { type: 'button', className: 'chip', title: t('drop') }, model.name, icon('close'))
      chip.addEventListener('click', () => {
        look.chosen = look.chosen.filter((id) => id !== model.id)
        keep()
        draw()
      })
      return chip
    }),
    button,
  )
  $('foot').hidden = models.length === 0
  const renew = make('button', { type: 'button', textContent: t(busy ? 'renewing' : 'renew'), disabled: busy })
  renew.addEventListener('click', () => {
    busy = true
    drawBelow()
    kettu.postMessage({ type: 'renew' })
  })
  $('foot').replaceChildren(make('span', { textContent: t('foot', { date: when() }) }), renew)
}

function draw(fromTop = false) {
  document.documentElement.lang = kettu.locale
  $('find').placeholder = t('find')
  $('find').setAttribute('aria-label', t('find'))
  for (const id of ['maker', 'kind', 'sort']) $(id).setAttribute('aria-label', t(id))
  $('back').replaceChildren(icon('back'))
  $('back').title = t('back')
  $('back').setAttribute('aria-label', t('back'))
  const isList = place.is === 'list'
  const known = models.length > 0
  if (known && isList) drawList()
  if (known && place.is === 'model') drawModel()
  if (known && place.is === 'compare') drawCompare()
  // Drawing may have led back to the list.
  if (place.is === 'list' && !isList) return
  drawBar()
  const empty = known && isList && shown.length === 0
  $('list').hidden = $('head').hidden = !known || !isList || empty
  $('page').hidden = isList || !known
  $('state').hidden = known && !empty
  if (empty) {
    const clear = make('button', { type: 'button', className: 'button', textContent: t('clear') })
    clear.addEventListener('click', () => {
      query = $('find').value = ''
      maker = ''
      look.needs = []
      keep()
      draw(true)
    })
    $('state').replaceChildren(make('strong', { textContent: t('none') }), clear)
  } else if (!known) {
    const again = make('button', { type: 'button', className: 'button', textContent: t('again') })
    again.addEventListener('click', () => {
      busy = true
      failure = ''
      draw()
      kettu.postMessage({ type: 'renew' })
    })
    $('state').replaceChildren(...(failure && !busy ? [make('strong', { textContent: t('failed') }), make('span', { textContent: t('failedText') }), again] : [make('span', { textContent: t('reading') })]))
  }
  const stale = known && failure && !busy
  $('note').hidden = !stale
  if (stale) $('note').replaceChildren(make('span', { textContent: t('stale', { date: when() }) }))
  drawBelow()
  if (known && isList && !empty) {
    if (fromTop) list.toTop(0)
    list.again()
  }
}

let scrolled = 0
function go(to, back = false) {
  if (place.is === 'list') scrolled = $('list').scrollTop
  if (!back) before.push(place)
  place = to
  if (to.is === 'list') before.length = 0
  if (to.is === 'model') {
    allOffers = false
    if (!offers.has(to.id)) kettu.postMessage({ type: 'offers', id: to.id })
  }
  draw()
  if (to.is === 'list') {
    $('list').scrollTop = scrolled
    list.again()
  } else $('page').scrollTop = 0
}
const keep = () => kettu.postMessage({ type: 'look', look })

$('back').addEventListener('click', () => go(before.pop() ?? { is: 'list' }, true))
$('find').addEventListener('input', () => {
  query = $('find').value
  draw(true)
})
$('maker').addEventListener('change', () => {
  maker = $('maker').value
  draw(true)
})
$('kind').addEventListener('change', () => {
  look.kind = $('kind').value
  keep()
  draw(true)
})
$('sort').addEventListener('change', () => sortBy($('sort').value))
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && place.is !== 'list') $('back').click()
})

kettu.onMessage((message) => {
  if (message.type === 'look') {
    const was = message.look ?? {}
    look.needs = (was.needs ?? []).filter((need) => NEEDS[need])
    look.sort = SORTS[was.sort] ? was.sort : 'newest'
    look.kind = typeof was.kind === 'string' ? was.kind : 'chat'
    look.chosen = (was.chosen ?? []).slice(0, 4)
  } else if (message.type === 'models') {
    // It comes in parts, as one message cannot hold all; what was asked for later wins.
    if (message.part === 0) coming = { round: message.round, models: [] }
    if (message.round !== coming.round) return
    coming.models.push(...message.models)
    if (message.part + 1 < message.parts) return
    ;({ at, busy, failure } = message)
    models = coming.models.map((model) => ({ ...model, text: ` ${flat(`${model.name} ${model.id} ${model.by}`)}` }))
    byId = new Map(models.map((model) => [model.id, model]))
    if (models.length > 0) {
      look.chosen = look.chosen.filter((id) => byId.has(id))
      if (!models.some(({ kind }) => kind === look.kind)) look.kind = 'chat'
    }
    offers.clear()
    if (place.is === 'model') kettu.postMessage({ type: 'offers', id: place.id })
    draw()
  } else if (message.type === 'offers') {
    offers.set(message.id, message.offers)
    if (place.is === 'model' && place.id === message.id) draw()
  }
})
kettu.onLocale(() => draw())
addEventListener('resize', () => list.again())
draw()
kettu.postMessage({ type: 'open' })
