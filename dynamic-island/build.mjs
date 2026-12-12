// @ts-check
// Standalone macOS builder for Kettu Dynamic Island (`kettu-island`).
// Compiles `Sources/*.swift` together with `Generated.swift` (produced from `assets/`)
// using Xcode / Command Line Tools `swiftc`, with zero dependency on the Kettu main repository.
//
// Usage:
//   node dynamic-island/build.mjs <destination directory> [--universal] [--name <filename>]

import { spawnSync } from 'node:child_process'
import console from 'node:console'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { generatedSwiftFromAssets } from './generate.mjs'

const NAME = 'kettu-island'
const MINIMUM_MACOS = '13.0'
const ARCHITECTURES = { arm64: 'arm64', x64: 'x86_64' }
const SAFE_BINARY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/**
 * @param {string[]} argv
 * @returns {{ destination: string, universal: boolean, outputName: string } | null}
 */
function parseArgs(argv) {
  /** @type {string | null} */
  let destination = null
  let universal = false
  let outputName = NAME

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--universal') {
      universal = true
    } else if (arg === '--name') {
      const next = argv[++i]
      if (!next || !SAFE_BINARY_NAME.test(next) || next.includes('..')) return null
      outputName = next
    } else if (arg.startsWith('--name=')) {
      const next = arg.slice('--name='.length)
      if (!next || !SAFE_BINARY_NAME.test(next) || next.includes('..')) return null
      outputName = next
    } else if (arg.startsWith('-')) {
      return null
    } else if (destination === null) {
      destination = arg
    } else {
      return null
    }
  }
  if (!destination) return null
  return { destination, universal, outputName }
}

/**
 * @param {string} arch
 * @param {string[]} sources
 * @param {string} output
 * @returns {number}
 */
function compileSlice(arch, sources, output) {
  const result = spawnSync(
    'xcrun',
    [
      '--sdk',
      'macosx',
      'swiftc',
      '-O',
      '-swift-version',
      '5',
      '-target',
      `${arch}-apple-macos${MINIMUM_MACOS}`,
      '-o',
      output,
      ...sources,
    ],
    { stdio: 'inherit' },
  )
  if (result.error) throw result.error
  if (result.status !== 0) {
    console.error(`${NAME}: swiftc failed for ${arch}`)
    return result.status ?? 1
  }
  return 0
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2))
  if (!parsed) {
    console.error('usage: node build.mjs <destination directory> [--universal] [--name <filename>]')
    return 2
  }
  const { destination, universal, outputName } = parsed
  if (process.platform !== 'darwin') {
    console.log(`${NAME}: macOS only, nothing to build on ${process.platform}`)
    return 0
  }
  const hostArch = ARCHITECTURES[/** @type {keyof typeof ARCHITECTURES} */ (process.arch)]
  if (!universal && !hostArch) {
    console.error(`${NAME}: no build for the ${process.arch} architecture`)
    return 1
  }

  const swiftc = spawnSync('xcrun', ['--sdk', 'macosx', '--find', 'swiftc'], { encoding: 'utf8' })
  if (swiftc.error || swiftc.status !== 0) {
    const detail = swiftc.error?.message ?? swiftc.stderr.trim()
    console.error(
      `${NAME}: the Swift toolchain was not found (${detail}). Install Xcode or the Command Line ` +
        'Tools with xcode-select --install.',
    )
    return 1
  }

  const here = dirname(fileURLToPath(import.meta.url))
  const sourceDir = join(here, 'Sources')
  const assetsDir = join(here, 'assets')
  const sources = readdirSync(sourceDir)
    .filter((name) => name.endsWith('.swift'))
    .sort()
    .map((name) => join(sourceDir, name))
  const work = mkdtempSync(join(tmpdir(), `${NAME}-`))
  try {
    const generated = join(work, 'Generated.swift')
    writeFileSync(generated, generatedSwiftFromAssets(assetsDir), 'utf8')
    sources.push(generated)
    const output = join(work, outputName)

    if (universal) {
      const arm64Out = join(work, `${NAME}-arm64`)
      const x64Out = join(work, `${NAME}-x86_64`)
      const armStatus = compileSlice('arm64', sources, arm64Out)
      if (armStatus !== 0) return armStatus
      const x64Status = compileSlice('x86_64', sources, x64Out)
      if (x64Status !== 0) return x64Status

      const lipo = spawnSync('lipo', ['-create', '-output', output, arm64Out, x64Out], {
        stdio: 'inherit',
      })
      if (lipo.error) throw lipo.error
      if (lipo.status !== 0) {
        console.error(`${NAME}: lipo failed`)
        return lipo.status ?? 1
      }
    } else {
      const status = compileSlice(hostArch, sources, output)
      if (status !== 0) return status
    }

    const target = join(resolve(destination), outputName)
    mkdirSync(dirname(target), { recursive: true })
    const fresh = `${target}.new`
    copyFileSync(output, fresh)
    chmodSync(fresh, 0o755)
    renameSync(fresh, target)
    console.log(`${NAME}: built ${target} (${universal ? 'universal: arm64+x86_64' : hostArch})`)
    return 0
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

process.exitCode = await main()
