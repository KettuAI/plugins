import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'
import { pieces } from '../notebook-viewer/sh.kettu/ui/code.js'
import { markdown } from '../notebook-viewer/sh.kettu/ui/markdown.js'
import { pick, readNotebook } from '../notebook-viewer/sh.kettu/ui/notebook.js'
import { parts, settled } from '../notebook-viewer/sh.kettu/ui/terminal.js'

const code = (source, outputs = [], more = {}) => ({ cell_type: 'code', metadata: {}, source, outputs, execution_count: 1, ...more })
const text = (source, more = {}) => ({ cell_type: 'markdown', metadata: {}, source, ...more })
const notebook = (...cells) => JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: { kernelspec: { display_name: 'Python 3', language: 'python' } }, cells })

/** The page's side: what the script says to what the page says. */
function open(file, files = {}) {
  const plugin = load('notebook-viewer', { files: { projects: { app: files } } })
  const subject = { slot: 'file.preview', id: 'notebook', file: { name: 'a.ipynb', path: 'work/a.ipynb', size: 1, ...file } }
  const ask = async (message, locale = 'en') => {
    const before = plugin.posted.length
    await plugin.emit('ui.message', { view: 'notebook', frame: 'f', params: {}, locale, message, subject })
    return plugin.posted.slice(before).map((said) => said.message)
  }
  return { plugin, ask, view: (locale = 'en') => plugin.hook('view.data', { view: 'cells', params: {}, locale, subject }) }
}
const at = { project: 'app', path: 'work/a.ipynb' }

test('hands the page the whole notebook, from what Kettu gave or in parts from the disk', async () => {
  const whole = notebook(text('# 标题 🎉'), code('x = 1', [{ output_type: 'stream', name: 'stdout', text: 'é'.repeat(700_000) }]))
  const near = await open({ text: whole }).ask({ type: 'open' })
  assert.equal(near.map((part) => part.text).join(''), whole)
  const far = await open({ size: Buffer.byteLength(whole), at }, { 'work/a.ipynb': whole }).ask({ type: 'open' })
  assert.ok(far.length > 2)
  assert.equal(far.map((part) => part.text).join(''), whole)
  for (const said of [near, far]) {
    assert.deepEqual(said.map(({ first, last }) => [first, last]), said.map((_part, index) => [index === 0, index === said.length - 1]))
    for (const part of said) assert.ok(JSON.stringify(part).length < 1024 * 1024 - 4096)
  }
})

test('says why a notebook cannot be shown', async () => {
  const said = async (file, locale) => (await open(file).ask({ type: 'open' }, locale)).at(-1)
  assert.match((await said({ size: 3e6 })).text, /0\.1\.103/)
  assert.match((await said({ size: 3e6 }, 'zh-CN')).text, /超过 1 MB/)
  assert.match((await said({ size: 3e8, at })).text, /larger than 100 MB/)
  assert.match((await said({ size: 9, base64: 'AAAA' })).text, /no text/)
  assert.deepEqual(await said({ size: 0, base64: '' }), { type: 'part', text: '', first: true, last: true })
})

test('keeps where the reader was when the notebook is saved and the page starts over', async () => {
  const { ask } = open({ text: notebook(text('a')), at })
  assert.equal((await ask({ type: 'open' }))[0].place, null)
  await ask({ type: 'place', place: { cell: 12, code: false, outline: true } })
  assert.deepEqual((await ask({ type: 'open' }))[0].place, { cell: 12, code: false, outline: true })
  await ask({ type: 'place', place: { cell: 'x', outline: 3 } })
  assert.deepEqual((await ask({ type: 'open' }))[0].place, { cell: 0, code: true, outline: null })
})

test('reads only pictures beside the notebook, and opens only web addresses', async () => {
  const picture = Buffer.alloc(500_000, 7)
  const files = { 'work/a.ipynb': '{}', 'work/plot.png': picture, 'logo.svg': '<svg/>', 'work/secret.txt': 'no' }
  const { ask, plugin } = open({ text: '{}', at }, files)
  const parts_ = await ask({ type: 'image', path: 'plot.png' })
  assert.equal(parts_.at(-1).mime, 'image/png')
  assert.ok(parts_.length > 1 && parts_.at(-1).last)
  assert.deepEqual(Buffer.from(parts_.map(({ base64 }) => base64).join(''), 'base64'), picture)
  assert.equal((await ask({ type: 'image', path: '../logo.svg' }))[0].mime, 'image/svg+xml')
  for (const path of ['secret.txt', '../../out.png', '/etc/x.png', 'missing.png', 'work']) assert.deepEqual(await ask({ type: 'image', path }), [{ type: 'image', path, last: true }], path)
  await ask({ type: 'link', url: 'https://example.com/a' })
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'vscode://x', 4]) await ask({ type: 'link', url })
  assert.deepEqual(plugin.opened, [{ kind: 'url', url: 'https://example.com/a' }])
})

test('reads notebooks of every version into one form', () => {
  const { cells, language, kernel } = readNotebook(
    notebook(
      text(['# A\n', 'b'], { attachments: { 'p.png': { 'image/png': 'AA' } } }),
      code('1/0', [{ output_type: 'stream', name: 'stdout', text: ['a\n'] }, { output_type: 'stream', name: 'stdout', text: 'b' }, { output_type: 'error', ename: 'E', evalue: 'v', traceback: ['x', 'y'] }], { metadata: { jupyter: { source_hidden: true } } }),
      { cell_type: 'raw', source: 'r' },
    ),
  )
  assert.deepEqual([language, kernel, cells.map(({ kind }) => kind)], ['python', 'Python 3', ['markdown', 'code', 'raw']])
  assert.deepEqual([cells[0].source, cells[1].sourceHidden, cells[1].outputs], ['# A\nb', true, [{ kind: 'stream', name: 'stdout', text: 'a\nb' }, { kind: 'error', name: 'E', value: 'v', trace: 'x\ny' }]])
  const old = readNotebook(JSON.stringify({ nbformat: 3, metadata: {}, worksheets: [{ cells: [{ cell_type: 'heading', level: 2, source: 'T' }, { cell_type: 'code', input: ['x'], prompt_number: 4, outputs: [{ output_type: 'pyout', png: 'AAAA', text: ['fig'] }] }] }] }))
  assert.deepEqual([old.cells[0].source, old.cells[1].source, old.cells[1].count, pick(old.cells[1].outputs[0]).mime], ['## T', 'x', 4, 'image/png'])
  for (const [file, kind] of [['', 'empty'], ['{"cells": [', 'broken'], ['{}', 'other'], ['null', 'other'], ['[1]', 'other']]) assert.throws(() => readNotebook(file), { kind })
})

test('picks what of a result can be shown without running it', () => {
  const of = (data) => pick({ data })
  assert.equal(of({ 'text/plain': 'x', 'text/html': '<table></table>', 'image/png': 'A' }).mime, 'text/html')
  assert.deepEqual(of({ 'text/html': '<div id="p"></div><script>draw()</script>', 'image/png': 'A' }), { mime: 'image/png', value: 'A', live: false })
  assert.deepEqual(of({ 'text/html': '<div></div><script>draw()</script>', 'text/plain': 'Figure()' }), { mime: 'text/plain', value: 'Figure()', live: true })
  assert.deepEqual(of({ 'application/vnd.plotly.v1+json': {} }), { mime: null, value: '', live: true })
  assert.equal(of({ 'application/vnd.jupyter.widget-view+json': {}, 'text/plain': ' 50%' }).live, false)
})

test('writes Markdown with formulas as HTML', () => {
  const html = (source) => markdown(source).html
  const tex = (source) => markdown(source).formulas.map(({ tex: formula, display }) => [formula.trim(), display])
  assert.deepEqual(tex('Let $x_1 * y$ and `$no$`, $$\nx\n= y\n- z\n$$'), [['x_1 * y', false], ['x\n= y\n- z', true]])
  assert.deepEqual(tex('\\begin{align}\na &= b \\\\\n- c\n\\end{align}'), [['\\begin{align}\na &= b \\\\\n- c\n\\end{align}', true]])
  assert.deepEqual(tex('costs \\$5 and \\$6'), [])
  assert.equal(html('# A **b**'), '<h1 id="A-b">A <strong>b</strong></h1>')
  assert.equal(html('- a\n  - b\n- c').replace(/\n/g, ''), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>')
  assert.equal(html('1. one\n\n   more\n2. two').match(/<li>/g).length, 2)
  assert.match(html('| a | b |\n|--|:-:|\n| `x|y` | $|z|$ |'), /<td><code>x\|y<\/code><\/td><td align="center"><span data-formula="0"><\/span><\/td>/)
  assert.equal(html('a < b & `c < d` snake_case_name'), '<p>a &lt; b &amp; <code>c &lt; d</code> snake_case_name</p>')
  assert.match(html('```python\n# no heading\n```'), /^<pre data-language="python"><code># no heading<\/code><\/pre>$/)
  assert.match(html('[l](http://x.y/a_(b)) ![p](a%20b.png)'), /href="http:\/\/x\.y\/a_\(b\)".*src="a%20b\.png"/)
  // Text that looks for an end in vain must not take long.
  const started = Date.now()
  for (const sign of ['*a ', '[', '<a ', '$a ', '`a ', '![', '_a ', '| ', '> ', '<a b=']) html(sign.repeat(5000))
  assert.ok(Date.now() - started < 10_000, `${Date.now() - started} ms`)
})

test('shows a terminal as it stood in the end, with its colours', () => {
  assert.equal(settled(' 10%|#   |\r 50%|##  |\r100%|####|\nnext\r\n'), '100%|####|\nnext\n')
  assert.equal(settled('done\r'), 'done')
  assert.deepEqual(parts('a\x1b[1;31mb\x1b[0mc\x1b[38;5;28md\x1b[48;2;1;2;3me\x1b[2K'), [
    { text: 'a' }, { text: 'b', bold: true, fg: { name: 'red' } }, { text: 'c' }, { text: 'd', fg: { rgb: [0, 135, 0] } }, { text: 'e', fg: { rgb: [0, 135, 0] }, bg: { rgb: [1, 2, 3] } },
  ])
})

test('colours code and loses none of it', () => {
  const kinds = (source, language = 'python') => pieces(source, language).filter(({ kind }) => kind).map(({ text: piece, kind }) => `${kind} ${piece}`)
  assert.deepEqual(kinds('%matplotlib inline\n@cached\ndef f(x):  # why\n    return "a#b" + x.if_ * 1.5e3'), ['magic %matplotlib inline', 'mark @cached', 'word def', 'call f', 'comment # why', 'word return', 'text "a#b"', 'number 1.5e3'])
  assert.deepEqual(kinds('%%sql\nselect 1 -- x'), ['magic %%sql\n', 'word select', 'number 1', 'comment -- x'])
  for (const language of ['python', 'r', 'julia', 'sql', 'bash', 'c++', 'nothing']) {
    const source = `x = "open\n'''doc\n%time f(1)\n!ls /* a\n@b 0x1F \`q\n#= z`
    assert.equal(pieces(source, language).map((piece) => piece.text).join(''), source, language)
  }
})

test('shows the cells in blocks where an app draws no page', async () => {
  const png = 'iVBORw0KGgo='
  const { blocks } = await open({
    text: notebook(text('# Hi'), code('plot()', [{ output_type: 'display_data', data: { 'image/png': png, 'text/plain': 'fig' } }, { output_type: 'stream', text: '\x1b[31mred\x1b[0m' }, { output_type: 'error', ename: 'E', evalue: 'bad' }])),
  }).view()
  assert.deepEqual(blocks.map(({ type }) => type), ['text', 'code', 'image', 'code', 'notice'])
  assert.deepEqual([blocks[1].title, blocks[1].language, blocks[2].src, blocks[3].code, blocks[4].title], ['[1]', 'python', `data:image/png;base64,${png}`, 'red', 'E'])
  const long = await open({ text: notebook(...Array.from({ length: 400 }, (_none, index) => text(`cell ${index}`))) }).view()
  assert.ok(long.blocks.length <= 300)
  assert.match(long.blocks.at(-1).text, /more cells/)
  assert.equal((await open({ text: '', size: 0 }).view('zh-CN')).blocks[0].text, '这个 Notebook 还是空的')
  await assert.rejects(open({ text: '{"cells"' }).view(), /not a complete notebook/)
})
