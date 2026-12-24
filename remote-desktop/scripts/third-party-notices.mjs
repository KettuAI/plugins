// Writes THIRD_PARTY_NOTICES.txt: every crate the released programs are built from, on macOS and on
// Windows, with its license and the text of the license files it ships. Run it after a change to
// Cargo.lock:
//
//   node scripts/third-party-notices.mjs

import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const TARGETS = ['aarch64-apple-darwin', 'x86_64-apple-darwin', 'x86_64-pc-windows-msvc']
const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright)([-._].*)?$/i
const RULE = '='.repeat(80)

/** The crates a target's program is linked from: no build scripts' own, no tests'. */
function linked(target) {
  const args = ['metadata', '--format-version', '1', '--locked', '--filter-platform', target]
  const meta = JSON.parse(
    execFileSync('cargo', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }),
  )
  const nodes = new Map(meta.resolve.nodes.map((node) => [node.id, node]))
  const packages = new Map(meta.packages.map((each) => [each.id, each]))
  const seen = new Set()
  const todo = [meta.resolve.root]
  while (todo.length > 0) {
    const id = todo.pop()
    if (seen.has(id)) continue
    seen.add(id)
    // A macro runs in the compiler and leaves none of its own code behind.
    if (packages.get(id).targets.some((each) => each.kind.includes('proc-macro'))) {
      seen.delete(id)
      continue
    }
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some(({ kind }) => kind === null)) todo.push(dep.pkg)
    }
  }
  return [...seen].map((id) => packages.get(id)).filter((each) => each.source !== null)
}

/** The license files of a crate, also of a library whose source it carries. */
function licenseFiles(dir, depth = 0) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isFile()) return LICENSE_FILE.test(entry.name) ? [path] : []
    return entry.isDirectory() && depth < 2 ? licenseFiles(path, depth + 1) : []
  })
}

const crates = new Map()
for (const target of TARGETS) {
  for (const each of linked(target)) crates.set(`${each.name} ${each.version}`, each)
}

/** Where each text is printed; most crates ship the same one. */
const printed = new Map()
const sections = [...crates]
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([name, each]) => {
    const dir = dirname(each.manifest_path)
    const files = licenseFiles(dir).sort()
    if (!each.license && files.length === 0) throw new Error(`${name} names no license`)
    return [
      RULE,
      name,
      `License: ${each.license ?? 'see below'}`,
      ...(each.repository ? [each.repository] : []),
      ...files.flatMap((file) => {
        const label = relative(dir, file).replaceAll('\\', '/')
        const text = readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trim()
        const first = printed.get(text)
        if (first) return [`\n--- ${label}: the same text as ${first}`]
        printed.set(text, `${name}, ${label}`)
        return [`\n--- ${label}\n`, text]
      }),
    ].join('\n')
  })

const head = `Kettu Remote Desktop is built from these packages by others.\n`
writeFileSync(join(root, 'THIRD_PARTY_NOTICES.txt'), `${[head, ...sections].join('\n\n')}\n`)
console.log(`${crates.size} crates`)
