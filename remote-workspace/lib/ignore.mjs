// Workspace ignore rules and strict path containment.
// Prevents syncing massive dependency/build directories or sensitive key files by default,
// parses root .gitignore patterns, and blocks any path traversal or symlink escape outside root.

import fs from 'node:fs/promises'
import path from 'node:path'

export const DEFAULT_IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  '.pnpm-store',
  'target',
  'DerivedData',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.gradle',
  'Pods',
  'dist',
  'build',
  'out',
  '.kettu-rw-tmp',
])

export const DEFAULT_IGNORE_FILES = new Set([
  '.DS_Store',
  'Thumbs.db',
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
])

const SECRET_EXTENSIONS = ['.pem', '.key', '.p12', '.p8', '.jks', '.keystore']
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

/** Converts a simple gitignore glob pattern into a RegExp. */
function compileGlob(pattern) {
  let neg = false
  let pat = pattern.trim()
  if (!pat || pat.startsWith('#')) return null
  if (pat.startsWith('!')) {
    neg = true
    pat = pat.slice(1)
  }
  const dirOnly = pat.endsWith('/')
  if (dirOnly) pat = pat.slice(0, -1)
  const anchored = pat.startsWith('/')
  if (anchored) pat = pat.slice(1)
  if (!pat) return null

  const hasSlash = pat.includes('/')
  let rx = ''
  for (let i = 0; i < pat.length; i++) {
    const ch = pat[i]
    if (ch === '*') {
      if (pat[i + 1] === '*') {
        if (pat[i + 2] === '/') {
          rx += '(?:.*/)?'
          i += 2
        } else {
          rx += '.*'
          i += 1
        }
      } else {
        rx += '[^/]*'
      }
    } else if (ch === '?') {
      rx += '[^/]'
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      rx += `\\${ch}`
    } else {
      rx += ch
    }
  }

  const prefix = anchored || hasSlash ? '^' : '(?:^|/)'
  const suffix = dirOnly ? '(?:/.*)?$' : '(?:/.*)?$'
  return { neg, dirOnly, regex: new RegExp(`${prefix}${rx}${suffix}`) }
}

/**
 * Creates a fast ignore matcher for a workspace directory.
 * @param {{
 *   extraPatterns?: string[];
 *   gitignoreText?: string;
 *   includeSecrets?: boolean;
 * }} [options]
 */
export function createIgnoreMatcher(options = {}) {
  const includeSecrets = options.includeSecrets === true
  const rules = []
  for (const line of String(options.gitignoreText ?? '').split(/\r?\n/)) {
    const rule = compileGlob(line)
    if (rule) rules.push(rule)
  }
  for (const line of options.extraPatterns ?? []) {
    const rule = compileGlob(line)
    if (rule) rules.push(rule)
  }

  /**
   * @param {string} relPosixPath - POSIX relative path (no leading slash)
   * @param {boolean} [isDir]
   */
  return function isIgnored(relPosixPath, isDir = false) {
    if (!relPosixPath) return false
    const parts = relPosixPath.split('/')
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i]
      if (!seg) return true
      if (seg.startsWith('.kettu-rw-tmp-')) return true
      if (i < parts.length - 1 || isDir) {
        if (DEFAULT_IGNORE_DIRS.has(seg)) return true
      }
    }
    const base = parts[parts.length - 1]
    if (!isDir) {
      if (DEFAULT_IGNORE_FILES.has(base)) {
        if (!includeSecrets || base === '.DS_Store' || base === 'Thumbs.db') return true
      }
      if (!includeSecrets) {
        const lower = base.toLowerCase()
        if (SECRET_EXTENSIONS.some((ext) => lower.endsWith(ext))) return true
      }
    }

    let ignored = false
    for (const rule of rules) {
      if (rule.dirOnly && !isDir && !relPosixPath.includes('/')) continue
      if (rule.regex.test(relPosixPath)) {
        ignored = !rule.neg
      }
    }
    return ignored
  }
}

/**
 * Loads `.gitignore` from `rootDir` (if present) and constructs a workspace matcher.
 */
export async function loadIgnoreMatcher(rootDir, options = {}) {
  let gitignoreText = ''
  try {
    gitignoreText = await fs.readFile(path.join(rootDir, '.gitignore'), 'utf8')
  } catch {
    // No .gitignore present
  }
  return createIgnoreMatcher({ ...options, gitignoreText })
}

/**
 * Validates and normalizes a POSIX relative path for sync/file RPCs.
 * Rejects absolute paths, `..`, backslashes, NUL bytes, and Windows reserved names.
 */
export function normalizeRelPath(raw) {
  if (typeof raw !== 'string') throw new Error('Relative path must be a string')
  const trimmed = raw.replace(/^\/+/, '').replace(/\/+$/, '')
  if (!trimmed || trimmed.length > 1024) throw new Error('Invalid relative path length')
  if (raw.startsWith('/') || raw.startsWith('\\') || raw.includes('\\') || raw.includes('\0')) {
    throw new Error(`Unsafe path: ${raw}`)
  }
  const parts = trimmed.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || WINDOWS_RESERVED.test(part)) {
      throw new Error(`Unsafe path segment: ${raw}`)
    }
  }
  return parts.join('/')
}

/**
 * Resolves `relPosixPath` strictly inside `rootRealPath`, refusing symlink escapes on any
 * existing ancestor or target component.
 *
 * @param {string} rootRealPath - Already resolved via `fs.realpath`
 * @param {string} relPosixPath - POSIX relative path (or empty string / '.' for root itself)
 * @param {{ allowRoot?: boolean }} [options]
 * @returns {Promise<string>}
 */
export async function resolveContainedPath(rootRealPath, relPosixPath, options = {}) {
  const cleanRoot = path.resolve(rootRealPath)
  if (options.allowRoot && (!relPosixPath || relPosixPath === '.')) {
    return cleanRoot
  }
  const norm = normalizeRelPath(relPosixPath)
  const segments = norm.split('/')
  let current = cleanRoot

  for (let i = 0; i < segments.length; i++) {
    const next = path.join(current, segments[i])
    const rel = path.relative(cleanRoot, next)
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`Path escapes workspace root: ${relPosixPath}`)
    }
    try {
      const st = await fs.lstat(next)
      if (st.isSymbolicLink()) {
        throw new Error(`Symlink access refused inside workspace: ${relPosixPath}`)
      }
      const real = await fs.realpath(next)
      const relReal = path.relative(cleanRoot, real)
      if (relReal.startsWith('..') || path.isAbsolute(relReal)) {
        throw new Error(`Resolved path escapes workspace root: ${relPosixPath}`)
      }
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        // Non-existent suffix is safe once all existing parents are verified inside root.
        return path.join(cleanRoot, ...segments)
      }
      throw err
    }
    current = next
  }
  return current
}
