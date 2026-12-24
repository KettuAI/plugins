// Builds the Docker workbench (React 19 + Base UI + HugeIcons + react-resizable-panels) into
// ../sh.kettu/ui so the plugin page runs completely offline inside Kettu's sandboxed frame.
// Run `npm ci && npm run build` in this folder.
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
const out = path.join(here, '../sh.kettu/ui')

const result = await build({
  absWorkingDir: here,
  tsconfigRaw: {},
  banner: { js: '"use strict";' },
  entryPoints: { workbench: 'app.jsx' },
  outdir: out,
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2022',
  jsx: 'automatic',
  conditions: ['production'],
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
  metafile: true,
  logLevel: 'warning',
})

await fs.writeFile(
  path.join(out, 'workbench.html'),
  `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="stylesheet" href="./workbench.css" />
  </head>
  <body>
    <div id="root"></div>
    <script src="./workbench.js"></script>
  </body>
</html>
`,
)

// Collect third-party MIT/Apache notices for every bundled package (matches excalidraw's convention).
const folders = new Set(
  Object.keys(result.metafile.inputs)
    .map((file) => /^(?:.*node_modules\/)(?:@[^/]+\/)?[^/]+/.exec(file)?.[0])
    .filter(Boolean),
)
const notices = []
for (const folder of [...folders].sort()) {
  const { name, version, license, homepage } = JSON.parse(await fs.readFile(path.join(here, folder, 'package.json'), 'utf8'))
  const file = (await fs.readdir(path.join(here, folder))).find((entry) => /^licen[cs]e/i.test(entry))
  const text = file ? (await fs.readFile(path.join(here, folder, file), 'utf8')).trim() : `${license}${homepage ? `, see ${homepage}` : ''}`
  notices.push(`## ${name} ${version}\n\n${text}`)
}
await fs.writeFile(
  path.join(here, '../THIRD-PARTY-NOTICES.md'),
  `# Third-party notices\n\nThe workbench page of this plugin bundles the following open-source libraries.\n\n${notices.join('\n\n')}\n`,
)

for (const file of ['workbench.js', 'workbench.css']) {
  const { size } = await fs.stat(path.join(out, file))
  console.log(`${file}: ${(size / 1024).toFixed(1)} KB`)
}
console.log('Bundled:', notices.map((n) => n.split('\n')[0].slice(3)).join(', '))
