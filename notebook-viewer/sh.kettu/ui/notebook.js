// Reads a notebook of any version into one form, and picks what of an output to show.

const PROBLEMS = { empty: 'empty', broken: 'broken', other: 'other' }
export class Unreadable extends Error {
  constructor(kind, detail = '') {
    super(detail || kind)
    this.kind = PROBLEMS[kind]
    this.detail = detail
  }
}

/** Texts are kept whole or as a list of lines. */
const joined = (value) => (Array.isArray(value) ? value.filter((part) => typeof part === 'string').join('') : typeof value === 'string' ? value : '')
const objectOf = (value) => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {})
const listOf = (value) => (Array.isArray(value) ? value.map(objectOf) : [])
const isText = (type) => !/[/+]json$/.test(type)

/** What the outputs of version 3 call their types. */
const OLD_TYPES = {
  html: 'text/html', svg: 'image/svg+xml', png: 'image/png', jpeg: 'image/jpeg', latex: 'text/latex', json: 'application/json', javascript: 'application/javascript', text: 'text/plain',
}

function outputOf(raw, old) {
  const type = raw.output_type
  if (type === 'stream') return { kind: 'stream', name: raw.name ?? raw.stream ?? 'stdout', text: joined(raw.text) }
  if (type === 'error' || type === 'pyerr') return { kind: 'error', name: joined(raw.ename), value: joined(raw.evalue), trace: Array.isArray(raw.traceback) ? raw.traceback.filter((line) => typeof line === 'string').join('\n') : joined(raw.traceback) }
  const given = old ? Object.fromEntries(Object.entries(OLD_TYPES).flatMap(([short, long]) => (raw[short] === undefined ? [] : [[long, raw[short]]]))) : objectOf(raw.data)
  const data = Object.fromEntries(Object.entries(given).map(([mime, value]) => [mime, isText(mime) || typeof value === 'string' ? joined(value) : value]))
  return { kind: 'data', data, meta: objectOf(raw.metadata), result: type === 'execute_result' || type === 'pyout' }
}

/** What a program said in several goes is one text. */
function together(outputs) {
  const all = []
  for (const output of outputs) {
    const last = all.at(-1)
    if (output.kind === 'stream' && last?.kind === 'stream' && last.name === output.name) last.text += output.text
    else all.push(output)
  }
  return all
}

function cellOf(raw, old) {
  const meta = objectOf(raw.metadata)
  const hidden = objectOf(meta.jupyter)
  if (raw.cell_type === 'code') {
    return {
      kind: 'code',
      source: joined(old ? raw.input : raw.source),
      count: (old ? raw.prompt_number : raw.execution_count) ?? null,
      outputs: together(listOf(raw.outputs).map((output) => outputOf(output, old))),
      sourceHidden: hidden.source_hidden === true,
      outputsHidden: hidden.outputs_hidden === true || meta.collapsed === true || raw.collapsed === true,
    }
  }
  const source = joined(raw.source)
  if (raw.cell_type === 'heading') return { kind: 'markdown', source: `${'#'.repeat(Math.min(6, Math.max(1, raw.level || 1)))} ${source}`, attachments: {} }
  if (raw.cell_type === 'markdown') return { kind: 'markdown', source, attachments: objectOf(raw.attachments) }
  return { kind: 'raw', source }
}

/** @param {string} text the file */
export function readNotebook(text) {
  const clean = text.replace(/^\uFEFF/, '')
  if (clean.trim() === '') throw new Unreadable('empty')
  let file
  try {
    file = JSON.parse(clean)
  } catch (error) {
    throw new Unreadable('broken', error.message)
  }
  const old = Array.isArray(file?.worksheets)
  const cells = old ? file.worksheets.flatMap((sheet) => sheet?.cells ?? []) : file?.cells
  if (!Array.isArray(cells)) throw new Unreadable('other')
  const { kernelspec, language_info: info } = objectOf(file.metadata)
  const spec = objectOf(kernelspec)
  const language = objectOf(info).name ?? spec.language ?? (old ? 'python' : '')
  const name = String(language || 'python')
  const version = objectOf(info).version
  return {
    language: name.toLowerCase(),
    kernel: String(spec.display_name ?? [name[0].toUpperCase() + name.slice(1), version].filter(Boolean).join(' ')),
    cells: listOf(cells).map((cell) => cellOf(cell, old)),
  }
}

/** Whether HTML shows nothing before a script of it runs. */
const scriptsOnly = (html) => /<script/i.test(html) && !/<(?:table|img|svg|pre|ul|ol|h[1-6])\b/i.test(html) && html.replace(/<(script|style)\b[^]*?<\/\1\s*>/gi, '').replace(/<!--[^]*?-->|<[^>]*>/g, '').trim() === ''

const PICTURES = ['image/svg+xml', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp']
const TEXTS = ['text/markdown', 'text/latex']
const PLAIN = ['application/json', 'application/geo+json', 'text/plain']

/** The best form of an output that can be shown without running anything, and whether a better one is left out. */
export function pick({ data }) {
  const has = (mime) => data[mime] !== undefined && data[mime] !== ''
  const live = Object.keys(data).some((mime) => /^application\/(?:vnd\.|javascript)/.test(mime)) || (has('text/html') && scriptsOnly(data['text/html']))
  const html = has('text/html') && !scriptsOnly(data['text/html']) ? ['text/html'] : []
  const still = [...(live ? [...PICTURES, ...html] : [...html, ...TEXTS, ...PICTURES]), ...TEXTS].find(has)
  if (still) return { mime: still, value: data[still], live: false }
  const plain = PLAIN.find(has)
  return { mime: plain ?? null, value: plain ? data[plain] : '', live: live && !Object.keys(data).some((mime) => mime.includes('widget')) }
}
