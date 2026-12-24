// The page: it asks for a tool's input, has main.js work out what comes of it, and draws that. The script
// keeps what was typed in memory until Kettu quits, because Kettu may close a page that is not on screen.
/* global TOOLS, AUTO, PASTE, TEXT, Wrong, defaults, detect, fits, toolOf */

const say = (en, zh) => (kettu.locale === 'zh-CN' ? zh : en)
const name = (label) => (typeof label === 'string' ? label : say(label.en, label.zh))
const $ = (id) => document.getElementById(id)
const [tools, pick, inputs, guesses, options, results] = ['tools', 'pick', 'inputs', 'guesses', 'options', 'results'].map($)

/** What is typed and chosen, by tool. `auto` has a text alone: the tool it turns out to be for has the options. */
const state = { tool: 'auto', values: {} }
/** In `auto`: the tool the user picked instead of the likeliest, and the options changed since. */
let chosen = null
let changed = {}
let drawnOptions = ''

/** Makes an element; text only ever becomes text. */
function make(tag, properties = {}, ...children) {
  const element = document.createElement(tag)
  for (const [key, value] of Object.entries(properties)) {
    if (key.startsWith('aria-')) element.setAttribute(key, value)
    else element[key] = value
  }
  element.append(...children.filter((child) => child !== null && child !== undefined))
  return element
}
const button = (label, onclick, className = 'button quiet') => make('button', { type: 'button', className, onclick }, label)

const own = (id) => (state.values[id] ??= {})
const inputsOf = (id) => (id === 'auto' ? [{ ...TEXT, label: PASTE }] : toolOf(id).inputs)

/** The tool at work and all it goes by, or null while there is nothing to guess from. */
function current() {
  if (state.tool !== 'auto') {
    const tool = toolOf(state.tool)
    return { tool, values: { ...defaults(tool), ...own(tool.id) }, found: [] }
  }
  const text = own('auto').text ?? ''
  const found = detect(text)
  const one = found.find(({ tool }) => tool === chosen) ?? found[0]
  if (!one) return null
  const tool = toolOf(one.tool)
  const set = Object.fromEntries(tool.options.flatMap(({ key }) => (own(tool.id)[key] === undefined ? [] : [[key, own(tool.id)[key]]])))
  return { tool, values: { ...defaults(tool), ...set, text, ...one.values, ...changed[tool.id] }, found }
}

function random(count) {
  return [...crypto.getRandomValues(new Uint8Array(count))]
}

/** Copies without the clipboard's own interface, which a page of a plugin does not have. */
function copy(value) {
  const before = document.activeElement
  const area = make('textarea', { value, className: 'away', readOnly: true })
  document.body.append(area)
  area.select()
  const done = document.execCommand('copy')
  area.remove()
  before?.focus()
  return done
}
function copyButton(value, label) {
  const made = button(say('Copy', '复制'), () => {
    made.textContent = copy(value) ? say('Copied', '已复制') : say('Not copied', '复制失败')
    setTimeout(() => (made.textContent = say('Copy', '复制')), 1200)
  })
  made.setAttribute('aria-label', `${say('Copy', '复制')}: ${label}`)
  return made
}

const draw = {
  note({ tone, text }) {
    const [first, ...rest] = text.split('\n')
    return make('div', { className: `message ${tone}` }, first, rest.length ? make('pre', {}, rest.join('\n')) : null)
  },
  text({ label, value }) {
    const next = value.length < 1_000_000 && state.tool !== 'id' ? button(say('Use as input', '作为输入'), () => take(value)) : null
    return make('section', { className: 'card' }, make('div', { className: 'head' }, make('span', {}, label), next, copyButton(value, label)), make('pre', {}, value))
  },
  rows({ label, rows }) {
    return make(
      'section',
      { className: 'card' },
      label ? make('div', { className: 'head' }, make('span', {}, label)) : null,
      ...rows.map((row) => make('div', { className: 'row' }, make('span', { className: 'label' }, row.label), make('span', { className: 'value' }, row.value, row.note ? make('span', { className: `note ${row.tone ?? ''}` }, row.note) : null), copyButton(row.value, row.label))),
    )
  },
  marks({ label, parts }) {
    return make('section', { className: 'card' }, make('div', { className: 'head' }, make('span', {}, label)), make('pre', {}, ...parts.map(({ text, mark }) => (mark ? make('mark', { className: mark }, text) : text))))
  },
  color({ value }) {
    const swatch = make('div', { className: 'swatch' })
    swatch.style.background = value
    return swatch
  },
}

/** Puts a result where the input was, for the next tool. */
function take(text) {
  state.tool = 'auto'
  state.values.auto = { text }
  chosen = null
  build()
}

function show() {
  const now = current()
  guesses.hidden = !now || now.found.length < 2
  if (!guesses.hidden) {
    guesses.replaceChildren(
      make('span', {}, say('Read as', '识别为')),
      ...now.found.map(({ tool: id }) => {
        const made = button(name(toolOf(id).title), () => {
          chosen = id
          show()
          guesses.querySelector('[aria-pressed=true]')?.focus()
        }, 'button')
        made.setAttribute('aria-pressed', String(id === now.tool.id))
        return made
      }),
    )
  }
  const useful = now ? now.tool.options.filter((option) => fits(option, now.values)) : []
  const which = useful.length ? [now.tool.id, ...useful.map(({ key }) => key)].join() : ''
  options.hidden = !which
  if (which !== drawnOptions) {
    const focused = document.activeElement?.name
    options.replaceChildren(...useful.map((option) => optionOf(now.tool, option, now.values[option.key])))
    if (focused) options.querySelector(`[name="${focused}"]`)?.focus()
  }
  else if (which) for (const field of options.querySelectorAll('[name]')) if (field !== document.activeElement) set(field, now.values[field.name])
  drawnOptions = which

  let sections = []
  try {
    // A tool with nothing in it says so with its input alone; the time then is now.
    if (now && (now.tool.again || now.tool.id === 'time' || now.tool.inputs.some(({ key }) => now.values[key]))) sections = now.tool.run(now.values, { say, now: Date.now(), random })
  } catch (error) {
    if (!(error instanceof Wrong)) console.error(error)
    sections = [{ kind: 'note', tone: 'warning', text: error instanceof Wrong ? error.message : say(`This did not work: ${error.message}`, `出错了：${error.message}`) }]
  }
  results.replaceChildren(...sections.map((section) => draw[section.kind](section)))
  if (!now) results.replaceChildren(make('p', { className: 'empty' }, say('JSON, Base64, a token, a timestamp, a color, a schedule, an address: it is recognized as you paste. Nothing leaves this computer.', '粘贴 JSON、Base64、令牌、时间戳、颜色、Cron 或网址，会自动识别。内容不会离开这台电脑。')))
}

const set = (field, value) => (field.type === 'checkbox' ? (field.checked = value === '1') : (field.value = value))
function optionOf(tool, { key, label, choices, number }, value) {
  const field = choices
    ? make('select', { className: 'field', name: key }, ...choices.map(([one, text]) => make('option', { value: one }, name(text))))
    : number
      ? make('input', { type: 'number', className: 'field', name: key, min: number[0], max: number[1] })
      : make('input', { type: 'checkbox', name: key })
  set(field, value)
  field.oninput = () => {
    const next = field.type === 'checkbox' ? (field.checked ? '1' : '') : field.value
    own(tool.id)[key] = next
    if (state.tool === 'auto') changed[tool.id] = { ...changed[tool.id], [key]: next }
    show()
    keep()
  }
  return make('label', {}, ...(field.type === 'checkbox' ? [field, name(label)] : [name(label), field]))
}

/** Builds the page for the tool at work. What is typed never does: that would take the field away. */
function build() {
  const all = [{ id: 'auto', title: AUTO }, ...TOOLS]
  tools.setAttribute('aria-label', say('Tools', '工具'))
  tools.replaceChildren(...all.map(({ id, title }) => make('button', { type: 'button', 'aria-current': String(id === state.tool), onclick: () => go(id) }, name(title))))
  pick.setAttribute('aria-label', say('Tool', '工具'))
  pick.replaceChildren(...all.map(({ id, title }) => make('option', { value: id }, name(title))))
  pick.value = state.tool
  const tool = toolOf(state.tool)
  const list = inputsOf(state.tool)
  inputs.className = `inputs${list.filter(({ lines }) => lines).length > 1 ? ' side' : ''}`
  const fields = list.map((input, n) => {
    const field = make(input.lines ? 'textarea' : 'input', { className: 'field', id: `input-${input.key}`, value: own(state.tool)[input.key] ?? '', placeholder: input.hint ? name(input.hint) : '', spellcheck: false, autocapitalize: 'off', autocomplete: 'off' })
    field.oninput = () => {
      own(state.tool)[input.key] = field.value
      soon(field.value.length)
      keep()
    }
    const last = n === 0
    return make('div', {}, make('div', { className: 'head' }, make('label', { htmlFor: field.id }, name(input.label)), last && tool && Object.keys(tool.sample).length ? button(say('Example', '示例'), () => fill(tool.sample)) : null, last ? button(say('Clear', '清空'), () => fill(Object.fromEntries(list.map(({ key }) => [key, ''])))) : null), field)
  })
  inputs.replaceChildren(...fields, ...(tool?.again ? [make('div', {}, button(say('Generate', '重新生成'), show, 'button primary'))] : []))
  inputs.hidden = inputs.childElementCount === 0
  drawnOptions = ''
  show()
}
function fill(values) {
  Object.assign(own(state.tool), values)
  build()
  keep()
  inputs.querySelector('.field')?.focus()
}
function go(id) {
  // The text goes along to a tool that can take it.
  const { text } = own(state.tool)
  if (id !== 'auto' && text && toolOf(id).inputs.some(({ key, lines }) => key === 'text' && (lines || detect(text).some(({ tool }) => tool === id)))) own(id).text = text
  if (id === 'auto' && text) own('auto').text = text
  state.tool = id
  chosen = null
  changed = {}
  build()
  keep()
  tools.querySelector('[aria-current=true]')?.focus()
}
pick.onchange = () => {
  go(pick.value)
  pick.focus()
}

let drawing = 0
/** Draws at once, and for a long text once the typing stops. */
function soon(length) {
  clearTimeout(drawing)
  if (length < 20_000) show()
  else drawing = setTimeout(show, 250)
}
let keeping = 0
function keep() {
  clearTimeout(keeping)
  keeping = setTimeout(() => {
    // The tool at work with what is in it, and in `auto` the options of the one it turned out to be for.
    const values = Object.fromEntries([state.tool, current()?.tool.id ?? state.tool].map((id) => [id, Object.fromEntries(Object.entries(own(id)).filter(([, value]) => String(value).length <= 100_000))]))
    kettu.postMessage({ type: 'keep', tool: state.tool, values })
  }, 400)
}

kettu.onMessage((message) => {
  if (message?.type !== 'state') return
  state.tool = message.tool === 'auto' || toolOf(message.tool) ? message.tool : 'auto'
  for (const [id, values] of Object.entries(message.values ?? {})) state.values[id] = { ...state.values[id], ...values }
  chosen = null
  changed = {}
  build()
})
kettu.onLocale(build)
// The time goes on while it is shown, unless somebody is selecting it.
setInterval(() => {
  if (state.tool === 'time' && !own('time').text && !document.hidden && !String(document.getSelection()) && !results.contains(document.activeElement)) show()
}, 1000)
build()
kettu.postMessage({ type: 'open' })
