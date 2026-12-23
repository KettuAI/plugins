import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const ROOT = path.resolve(import.meta.dirname, '..')

// Takes `import.meta.main` away from the scripts, as on Node before 22.18.
const hook = `export async function load(url, context, next) {
  const loaded = await next(url, context)
  if (!/\\/scripts\\/[^/]+\\.mjs$/.test(url)) return loaded
  return { ...loaded, source: 'import.meta.main = undefined;' + Buffer.from(loaded.source).toString('utf8') }
}`
const asUrl = (code) => `data:text/javascript,${encodeURIComponent(code)}`
const register = asUrl(`import { register } from 'node:module'; register(${JSON.stringify(asUrl(hook))})`)

// Throwaway key for a fake binary. Without MAC_SIGNED and the credentials, nothing real is signed.
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const env = { ...process.env, UPDATE_SIGNING_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString() }
for (const key of Object.keys(env)) if (/^(MAC_SIGNED|CSC_|APPLE_)/.test(key)) delete env[key]
const rawPublicKey = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64')

/** Each script's arguments for a fake binary, and what the file it writes must hold. */
const SCRIPTS = {
  'remote-desktop/scripts/sign-mac.mjs': {
    args: (binary, out) => [binary, '--meta', out],
    check: (meta) => assert.equal(meta.notarized, false),
  },
  'dynamic-island/scripts/sign-mac.mjs': {
    args: (binary, out) => [binary, '--meta', out],
    check: (meta) => assert.equal(meta.notarized, false),
  },
  'remote-desktop/scripts/build-manifest.mjs': {
    args: (binary, out) => ['--darwin-binary', binary, '--out', out, '--public-key', rawPublicKey],
    check: (manifest) => assert.equal(manifest.pluginId, 'sh.kettu.remote-desktop'),
  },
  'dynamic-island/scripts/build-manifest.mjs': {
    args: (binary, out) => ['--binary', binary, '--out', out, '--public-key', rawPublicKey],
    check: (manifest) => assert.equal(manifest.pluginId, 'sh.kettu.dynamic-island'),
  },
}

for (const [name, want] of Object.entries(SCRIPTS)) {
  test(`${name} runs when started directly, on Node with and without import.meta.main`, () => {
    const run = (flags, ...args) => spawnSync(process.execPath, [...flags, ...args], { encoding: 'utf8', env })
    const dir = mkdtempSync(path.join(tmpdir(), 'kettu-release-scripts-'))
    try {
      const script = path.join(ROOT, name)
      const linkedDir = path.join(dir, 'linked dir')
      symlinkSync(path.dirname(script), linkedDir, 'junction')
      const importer = path.join(dir, 'importer.mjs')
      writeFileSync(importer, `await import(${JSON.stringify(pathToFileURL(script).href)})\nconsole.log('imported')\n`)
      const binary = path.join(dir, 'fake-binary')
      writeFileSync(binary, 'fake-binary-bytes')

      for (const [node, flags] of [
        ['as is', []],
        ['without import.meta.main', ['--import', register]],
      ]) {
        for (const entry of [script, path.join(linkedDir, path.basename(script))]) {
          const bare = run(flags, entry)
          assert.equal(bare.status, 1, `${node}: ${entry}\n${bare.stderr}`)
          assert.match(bare.stderr, /^Usage: node /m)
        }

        const out = path.join(dir, `${flags.length}.json`)
        const res = run(flags, script, ...want.args(binary, out))
        assert.equal(res.status, 0, `${node}: ${res.stderr}`)
        want.check(JSON.parse(readFileSync(out, 'utf8')))

        const imported = run(flags, importer)
        assert.equal(imported.status, 0, imported.stderr)
        assert.equal(imported.stdout.trim(), 'imported', `${node}: importing the script must not run it`)
        assert.equal(imported.stderr, '')
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}
