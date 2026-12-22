// Controlled local execution & file inspection bridge running on the Local Machine (Host A).
// Enforces explicit execution policies (`off` | `safe` | `all`), strict cwd containment inside
// the authorized project directory, output caps, and timeouts.

import { execFile, spawn } from 'node:child_process'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { loadIgnoreMatcher, resolveContainedPath } from './ignore.mjs'

const execFileAsync = promisify(execFile)

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_TIMEOUT_MS = 600_000
const MAX_OUTPUT_BYTES = 512 * 1024 // 512 KiB per stream
const MAX_READ_BYTES = 512 * 1024

// Safe read-only / inspection / test command prefixes allowed under `policy: 'safe'`.
// Shell metacharacters are strictly forbidden in `safe` mode.
const SAFE_METACHAR_RE = /[;&|`$<>()\r\n]/
const SAFE_COMMAND_ALLOWLIST = [
  /^git\s+(?:status|diff|log|branch|show|rev-parse|ls-files)\b/,
  /^(?:ls|pwd|wc|uname|which)\b/,
  /^(?:rg|grep|find)\b/,
  /^(?:node|pnpm|npm|yarn|bun)\s+(?:--version|-v|test|run\s+(?:test|lint|typecheck|check|build))\b/,
  /^(?:pnpm|npx)\s+(?:vitest|tsc|eslint)\b/,
  /^(?:go)\s+(?:version|test|vet|build|list)\b/,
  /^(?:cargo)\s+(?:--version|test|check|clippy|build)\b/,
  /^(?:pytest|python3?\s+-m\s+(?:pytest|unittest))\b/,
  /^(?:swift)\s+(?:test|build|--version)\b/,
]

/**
 * Checks whether a command string is permitted under the active execution policy.
 * @param {string} command
 * @param {'off' | 'safe' | 'all'} policy
 */
export function checkExecPolicy(command, policy) {
  const trimmed = String(command ?? '').trim()
  if (!trimmed) return { allowed: false, reason: 'Command cannot be empty' }
  if (trimmed.length > 8192) return { allowed: false, reason: 'Command exceeds 8192 character limit' }

  if (policy === 'off') {
    return {
      allowed: false,
      reason:
        'Local command execution is disabled on the host. Restart serve with --exec-policy safe or --allow-exec to enable it.',
    }
  }
  if (policy === 'all') return { allowed: true }

  // `safe` policy: reject shell metacharacters and match explicit safe command prefixes.
  if (SAFE_METACHAR_RE.test(trimmed)) {
    return {
      allowed: false,
      reason: 'Shell metacharacters (;, &, |, $, `, <, >) are blocked under exec-policy "safe". Use --allow-exec for full shell commands.',
    }
  }
  if (SAFE_COMMAND_ALLOWLIST.some((rx) => rx.test(trimmed))) {
    return { allowed: true }
  }
  return {
    allowed: false,
    reason: `Command is not in the "safe" allowlist. Restart serve with --allow-exec to permit arbitrary local commands.`,
  }
}

/**
 * Splits a simple space-delimited command (without shell metacharacters) into `[program, ...args]`.
 */
function splitSafeArgs(command) {
  const args = []
  let cur = ''
  let quote = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote) {
      if (ch === quote) quote = null
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (cur) {
        args.push(cur)
        cur = ''
      }
    } else {
      cur += ch
    }
  }
  if (quote) throw new Error('Unterminated quote in command')
  if (cur) args.push(cur)
  return args
}

/**
 * How to hand a full shell command to the system shell.
 *
 * On Windows the command goes to `cmd.exe` untouched: Node would otherwise escape its quotes as
 * `\"`, which `cmd.exe` does not understand. `/s` makes `cmd.exe` remove only the outer pair of
 * quotes added here, so quoted program paths and arguments keep their own.
 * @param {string} command
 * @param {NodeJS.Platform} platform
 */
export function shellInvocation(command, platform) {
  if (platform === 'win32') {
    return {
      file: 'cmd.exe',
      args: ['/s', '/c', `"${command}"`],
      options: { windowsVerbatimArguments: true },
    }
  }
  return { file: '/bin/sh', args: ['-lc', command], options: {} }
}

export class LocalExecBridge {
  /**
   * @param {{
   *   rootDir: string;
   *   execPolicy?: 'off' | 'safe' | 'all';
   *   includeSecrets?: boolean;
   *   extraIgnore?: string[];
   * }} options
   */
  constructor(options) {
    this.rootDir = path.resolve(options.rootDir)
    this.execPolicy = options.execPolicy ?? 'off'
    this.includeSecrets = options.includeSecrets === true
    this.extraIgnore = options.extraIgnore ?? []
  }

  /**
   * Executes a command strictly inside `rootDir` (or a contained subdirectory).
   */
  async exec({ command, cwd, timeoutMs }) {
    const verdict = checkExecPolicy(command, this.execPolicy)
    if (!verdict.allowed) {
      return {
        ok: false,
        denied: true,
        exitCode: null,
        stdout: '',
        stderr: verdict.reason,
        durationMs: 0,
      }
    }

    const rootReal = await fsp.realpath(this.rootDir)
    const targetCwd = await resolveContainedPath(rootReal, cwd ?? '', { allowRoot: true })
    const st = await fsp.stat(targetCwd)
    if (!st.isDirectory()) {
      throw new Error(`Working directory is not a folder: ${cwd}`)
    }

    const boundedTimeout = Math.max(
      1_000,
      Math.min(Number(timeoutMs) || DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS),
    )

    const started = Date.now()
    return new Promise((resolve) => {
      let child
      try {
        if (this.execPolicy === 'safe') {
          const [prog, ...args] = splitSafeArgs(command.trim())
          child = spawn(prog, args, {
            cwd: targetCwd,
            stdio: ['ignore', 'pipe', 'pipe'],
            shell: false,
          })
        } else {
          const { file, args, options } = shellInvocation(command, process.platform)
          child = spawn(file, args, {
            ...options,
            cwd: targetCwd,
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        }
      } catch (err) {
        resolve({
          ok: false,
          exitCode: null,
          stdout: '',
          stderr: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - started,
        })
        return
      }

      const outChunks = []
      const errChunks = []
      let outBytes = 0
      let errBytes = 0
      let outTruncated = false
      let errTruncated = false
      let timedOut = false

      const timer = setTimeout(() => {
        timedOut = true
        child.kill('SIGTERM')
        setTimeout(() => child.kill('SIGKILL'), 3_000).unref?.()
      }, boundedTimeout)

      child.stdout.on('data', (chunk) => {
        if (outBytes >= MAX_OUTPUT_BYTES) {
          outTruncated = true
          return
        }
        const remaining = MAX_OUTPUT_BYTES - outBytes
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
        if (chunk.length > remaining) outTruncated = true
        outChunks.push(slice)
        outBytes += slice.length
      })

      child.stderr.on('data', (chunk) => {
        if (errBytes >= MAX_OUTPUT_BYTES) {
          errTruncated = true
          return
        }
        const remaining = MAX_OUTPUT_BYTES - errBytes
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
        if (chunk.length > remaining) errTruncated = true
        errChunks.push(slice)
        errBytes += slice.length
      })

      child.on('error', (err) => {
        clearTimeout(timer)
        resolve({
          ok: false,
          exitCode: null,
          stdout: Buffer.concat(outChunks).toString('utf8'),
          stderr: err.message,
          durationMs: Date.now() - started,
        })
      })

      child.on('close', (code, signal) => {
        clearTimeout(timer)
        let stdout = Buffer.concat(outChunks).toString('utf8')
        let stderr = Buffer.concat(errChunks).toString('utf8')
        if (outTruncated) stdout += '\n...[stdout truncated at 512 KiB]'
        if (errTruncated) stderr += '\n...[stderr truncated at 512 KiB]'
        if (timedOut) stderr += `\n[command timed out after ${boundedTimeout}ms]`
        resolve({
          ok: !timedOut && code === 0,
          exitCode: code,
          signal: signal ?? null,
          timedOut,
          stdout,
          stderr,
          durationMs: Date.now() - started,
        })
      })
    })
  }

  /** Reads a file directly from the Local Machine (contained strictly inside rootDir). */
  async readFile({ relPath, startLine, endLine, maxBytes }) {
    const rootReal = await fsp.realpath(this.rootDir)
    const matcher = await loadIgnoreMatcher(rootReal, {
      extraPatterns: this.extraIgnore,
      includeSecrets: this.includeSecrets,
    })
    const abs = await resolveContainedPath(rootReal, relPath)
    const relNorm = path.relative(rootReal, abs).split(path.sep).join('/')
    // Block secret files unless explicitly opted-in.
    if (!this.includeSecrets && matcher(relNorm, false)) {
      const base = path.posix.basename(relNorm).toLowerCase()
      if (
        base === '.env' ||
        base.startsWith('.env.') ||
        base.endsWith('.pem') ||
        base.endsWith('.key')
      ) {
        throw new Error(`Reading secret file "${relNorm}" is blocked unless --include-secrets is enabled`)
      }
    }
    const st = await fsp.lstat(abs)
    if (!st.isFile() || st.isSymbolicLink()) {
      throw new Error(`Not a regular file: ${relPath}`)
    }
    const cap = Math.min(Number(maxBytes) || MAX_READ_BYTES, MAX_READ_BYTES)
    const buf = await fsp.readFile(abs)
    const truncated = buf.length > cap
    let text = buf.subarray(0, cap).toString('utf8')
    if (typeof startLine === 'number' || typeof endLine === 'number') {
      const lines = text.split('\n')
      const from = Math.max(1, Number(startLine) || 1)
      const to = Math.min(lines.length, Number(endLine) || lines.length)
      text = lines.slice(from - 1, to).join('\n')
      return { path: relNorm, size: buf.length, totalLines: lines.length, startLine: from, endLine: to, truncated, content: text }
    }
    return { path: relNorm, size: buf.length, truncated, content: text }
  }

  /** Lists directory contents directly on the Local Machine. */
  async listFiles({ subDir = '', maxEntries = 200 } = {}) {
    const rootReal = await fsp.realpath(this.rootDir)
    const target = await resolveContainedPath(rootReal, subDir, { allowRoot: true })
    const entries = await fsp.readdir(target, { withFileTypes: true })
    const limit = Math.max(1, Math.min(Number(maxEntries) || 200, 1000))
    const out = []
    for (const d of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= limit) break
      if (d.isSymbolicLink()) continue
      out.push({
        name: d.name,
        kind: d.isDirectory() ? 'dir' : d.isFile() ? 'file' : 'other',
      })
    }
    return { dir: subDir || '.', entries: out, truncated: entries.length > limit }
  }

  /** Inspects real Git status on the Local Machine without running a shell. */
  async gitStatus() {
    const rootReal = await fsp.realpath(this.rootDir)
    try {
      const [{ stdout: statusOut }, { stdout: headOut }] = await Promise.all([
        execFileAsync('git', ['status', '--porcelain=v1', '-b'], {
          cwd: rootReal,
          timeout: 10_000,
          maxBuffer: 256 * 1024,
        }),
        execFileAsync('git', ['rev-parse', '--short', 'HEAD'], {
          cwd: rootReal,
          timeout: 5_000,
          maxBuffer: 4096,
        }).catch(() => ({ stdout: '' })),
      ])
      return {
        isGitRepo: true,
        head: headOut.trim() || null,
        status: statusOut.trimEnd(),
      }
    } catch (err) {
      return {
        isGitRepo: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }
}
