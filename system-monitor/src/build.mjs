import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const srcDir = dirname(fileURLToPath(import.meta.url))
const pluginDir = resolve(srcDir, '..')
const outDir = join(pluginDir, 'sh.kettu', 'ui')
mkdirSync(outDir, { recursive: true })

const result = await build({
  entryPoints: [join(srcDir, 'app.jsx')],
  bundle: true,
  format: 'iife',
  target: ['es2022', 'chrome120', 'safari17'],
  jsx: 'automatic',
  minify: true,
  metafile: true,
  outfile: join(outDir, 'workbench.js'),
  define: {
    'process.env.NODE_ENV': '"production"',
  },
})

const jsBytes = readFileSync(join(outDir, 'workbench.js')).byteLength
const cssBytes = readFileSync(join(outDir, 'workbench.css')).byteLength
console.log(`workbench.js: ${(jsBytes / 1024).toFixed(1)} KB`)
console.log(`workbench.css: ${(cssBytes / 1024).toFixed(1)} KB`)

writeFileSync(
  join(outDir, 'workbench.html'),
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

// Generate THIRD-PARTY-NOTICES.md from bundled packages
const pkgs = new Map()
for (const input of Object.keys(result.metafile.inputs)) {
  const m = input.match(/node_modules\/(@[^/]+\/[^/]+|[^/]+)\//)
  if (!m) continue
  const name = m[1]
  if (pkgs.has(name)) continue
  const pkgDir = join(srcDir, 'node_modules', name)
  try {
    const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
    let licenseText = ''
    for (const f of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license']) {
      try {
        licenseText = readFileSync(join(pkgDir, f), 'utf8').trim()
        break
      } catch {}
    }
    pkgs.set(name, { name: pkg.name || name, version: pkg.version || '', license: pkg.license || 'MIT', licenseText })
  } catch {}
}

const sections = [
  '# Third-Party Notices',
  '',
  'The bundled UI (`sh.kettu/ui/workbench.js` and `sh.kettu/ui/workbench.css`) includes the following open-source packages:',
  '',
]
for (const info of [...pkgs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
  sections.push(`## ${info.name} ${info.version} (${info.license})`, '')
  if (info.licenseText) sections.push('```text', info.licenseText, '```', '')
}
writeFileSync(join(pluginDir, 'THIRD-PARTY-NOTICES.md'), sections.join('\n'))
console.log(`Bundled: ${[...pkgs.values()].sort((a, b) => a.name.localeCompare(b.name)).map((p) => `${p.name} ${p.version}`).join(', ')}`)
