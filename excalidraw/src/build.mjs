// Builds the editor into ../sh.kettu/ui, as a page with everything in it: a plugin's page may load
// nothing, start no worker and make no frame. Run `npm ci && npm run build` in this folder.
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
const out = path.join(here, '../sh.kettu/ui')

/** Changes one place of a file, and stops the build when a new version no longer has it. */
function change(text, from, to, file) {
  const count = text.split(from).length - 1
  if (count === 0) throw new Error(`${file} no longer has ${from}`)
  return text.split(from).join(to)
}

/** Texts, with those of another table where they have none. */
function merge(texts = {}, more) {
  const all = { ...texts }
  for (const [key, text] of Object.entries(more)) all[key] = typeof text === 'object' ? merge(all[key], text) : all[key] || text
  return all
}

const editor = {
  name: 'editor',
  setup({ onLoad, onResolve }) {
    // Texts of the two languages Kettu has.
    onResolve({ filter: /\/locales\/.*\.js$/ }, ({ path: file }) => (/\/(en|zh-CN)-\w+\.js$/.test(file) ? undefined : { path: file, namespace: 'empty' }))
    // What the Chinese texts still lack.
    onLoad({ filter: /\/locales\/zh-CN-\w+\.js$/ }, async ({ path: file }) => {
      const more = JSON.parse(await fs.readFile(path.join(here, 'zh-CN.json'), 'utf8'))
      return { contents: JSON.stringify(merge((await import(pathToFileURL(file).href)).default, more)), loader: 'json' }
    })
    // Mermaid is a megabyte of its own. Fonts are cut to size by WebAssembly, which a page may not
    // run: a drawing saved as SVG gets whole fonts then.
    onResolve({ filter: /^@excalidraw\/mermaid-to-excalidraw$|\/subset-(shared|worker)\.chunk\.js$/ }, ({ path: file }) => ({ path: file, namespace: 'missing' }))
    onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: 'export default {}' }))
    onLoad({ filter: /.*/, namespace: 'missing' }, () => ({
      contents: `const missing = async () => { throw new Error('Not in this build') }
        export { missing as parseMermaidToExcalidraw, missing as subsetToBase64, missing as subsetToBinary, missing as Commands }
        export default { parseMermaidToExcalidraw: missing }`,
    }))
    onLoad({ filter: /@excalidraw\/excalidraw\/dist\/prod\/.*\.js$/ }, async ({ path: file }) => {
      let text = await fs.readFile(file, 'utf8')
      const fonts = new Set(text.match(/"\.\/fonts\/[^"]+\.woff2"/g))
      for (const font of fonts) {
        const name = JSON.parse(font)
        // The font for Chinese is 12 MB: the computer's own is used in its place.
        const address = name.includes('/Xiaolai/') ? 'local:' : `data:font/woff2;base64,${await fs.readFile(path.join(path.dirname(file), name), 'base64')}`
        text = text.split(font).join(JSON.stringify(address))
      }
      // The keys and addresses of a service of the editor's own website, which nothing here asks.
      text = text.replace(/VITE_APP_FIREBASE_CONFIG:'[^']*'/g, () => 'VITE_APP_FIREBASE_CONFIG:"{}"')
      if (path.basename(file) === 'index.js') {
        // A website inside a drawing is a frame, also in a drawing somebody else made.
        const frame = /\((\w+)\((\w+)\)\?this\.props\.renderEmbeddable\?\.\(\2,this\.state\):null\)/
        text = change(text, frame.exec(text)?.[0] ?? 'the frame of an embedded website', `this.props.renderEmbeddable(${frame.exec(text)?.[2]},this.state)`, file)
        // Its buttons are not told that there is nothing to take back any more.
        const cleared = 'clear(){this.undoStack.length=0,this.redoStack.length=0'
        text = change(text, cleared, `${cleared},this.onHistoryChangedEmitter.trigger({isUndoStackEmpty:true,isRedoStackEmpty:true})`, file)
      }
      if (text.includes('import("pica")')) text = change(text, '["js","wasm"]', '["js"]', file)
      return { contents: text, loader: 'js' }
    })
  },
}

const result = await build({
  absWorkingDir: here,
  // Not what a tsconfig.json further up says, so the result is the same wherever it is built.
  tsconfigRaw: {},
  banner: { js: '"use strict";' },
  entryPoints: { app: 'app.jsx' },
  outdir: out,
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2022',
  jsx: 'automatic',
  conditions: ['production'],
  legalComments: 'none',
  loader: { '.woff2': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"production"', 'process.env.IS_PREACT': '"false"', 'import.meta.env': '{}' },
  plugins: [editor],
  metafile: true,
  logLevel: 'warning',
})

if (/AIza[\w-]{30}/.test(await fs.readFile(path.join(out, 'app.js'), 'utf8'))) throw new Error('app.js still has a key of the editor’s website')

// The licenses of what went in.
const folders = new Set(
  Object.keys(result.metafile.inputs)
    .map((file) => /^(?:.*node_modules\/)(?:@[^/]+\/)?[^/]+/.exec(file)?.[0])
    .filter(Boolean),
)
const parts = []
for (const folder of [...folders].sort()) {
  const { name, version, license, homepage } = JSON.parse(await fs.readFile(path.join(here, folder, 'package.json'), 'utf8'))
  const file = (await fs.readdir(path.join(here, folder))).find((entry) => /^licen[cs]e/i.test(entry))
  const text = file ? (await fs.readFile(path.join(here, folder, file), 'utf8')).trim() : `${license}${homepage ? `, see ${homepage}` : ''}`
  parts.push(`## ${name} ${version}\n\n${text}`)
}
const fonts = `## Fonts

- Excalifont, Virgil: Copyright The Excalidraw Authors, SIL Open Font License 1.1
- Assistant: Copyright The Assistant Project Authors, SIL Open Font License 1.1
- Cascadia Code: Copyright Microsoft Corporation, SIL Open Font License 1.1
- Comic Shanns: Copyright Shannon Miwa, MIT
- Liberation Sans: Copyright Google and Red Hat, SIL Open Font License 1.1
- Lilita One: Copyright Juan Montoreano, SIL Open Font License 1.1
- Nunito: Copyright The Nunito Project Authors, SIL Open Font License 1.1

The SIL Open Font License 1.1 is at https://openfontlicense.org.`
await fs.writeFile(path.join(here, '../THIRD-PARTY-NOTICES.md'), `# Third-party notices\n\nThe page of this plugin holds the following software.\n\n${[...parts, fonts].join('\n\n')}\n`)

for (const file of ['app.js', 'app.css']) console.log(file, (await fs.stat(path.join(out, file))).size)
console.log(parts.map((part) => part.split('\n')[0].slice(3)).join(', '))
