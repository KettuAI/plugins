// @ts-check
// Generates and Ed25519-signs the independent Tier 3 native plugin channel manifest (`manifest.json`,
// schemaVersion 2) for `sh.kettu.dynamic-island`, decoupled from Kettu's main app version.
//
// Signing rules (matching `kettu/src/main/native-plugins/manifest.ts`):
//   - Entry binary signature: sign("kettu-island\n" + binaryBytes, UPDATE_SIGNING_KEY)
//   - Channel manifest signature: sign("kettu-native-plugin-channel-v1\n" + canonicalJson(unsigned), UPDATE_SIGNING_KEY)

import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const CHANNEL_MANIFEST_SIGNING_DOMAIN = 'kettu-native-plugin-channel-v1\n'
export const CHANNEL_SCHEMA_VERSION = 2
export const DEFAULT_RELEASE_PUBLIC_KEY = 'mbjyfCLJHNberjr8TWr/k/YbSXQTTchNtEYaGqfS21I='
export const DEFAULT_MIRROR_BASE_URL = 'https://download.kettu.sh/native-plugins'
export const DEFAULT_GITHUB_RELEASES_BASE_URL = 'https://github.com/KettuAI/plugins/releases/download'
export const DEFAULT_SIGNING_IDENTITY = 'KettuAI · Team 5PY8L3B2PV'
const SAFE_VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]{1,64})?$/
const MAX_RETAINED_RELEASES = 8

/**
 * Recursive deterministic JSON serialization matching Kettu's client verifier byte-for-byte.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const entries = Object.entries(/** @type {Record<string, unknown>} */ (value))
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}

/** @param {string} rawBase64 */
function toEd25519PublicKey(rawBase64) {
  return createPublicKey({
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: Buffer.from(rawBase64, 'base64').toString('base64url'),
    },
    format: 'jwk',
  })
}

/**
 * Compares two semver strings (`a` vs `b`); returns -1, 0, or 1.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareSemver(a, b) {
  const ma = SAFE_VERSION_RE.exec(a)
  const mb = SAFE_VERSION_RE.exec(b)
  if (!ma || !mb) return a.localeCompare(b)
  for (let i = 1; i <= 3; i++) {
    const diff = Number(ma[i]) - Number(mb[i])
    if (diff !== 0) return Math.sign(diff)
  }
  const pa = ma[4]
  const pb = mb[4]
  if (pa === undefined && pb === undefined) return 0
  if (pa === undefined) return 1
  if (pb === undefined) return -1
  return pa < pb ? -1 : pa > pb ? 1 : 0
}

/**
 * @param {{
 *   metaPath?: string
 *   binaryPath: string
 *   privateKeyPem: string
 *   publicKeyRawBase64?: string
 *   version?: string
 *   releasedAt?: string
 *   notarized?: boolean
 *   signingIdentity?: string
 *   mirrorBaseUrl?: string
 *   githubBaseUrl?: string
 *   previousReleases?: Record<string, unknown>[]
 * }} options
 */
export function buildAndSignChannelManifest(options) {
  const metaPath =
    options.metaPath ?? fileURLToPath(new URL('../native-plugin.json', import.meta.url))
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
  const version = (options.version ?? meta.version).trim()
  if (!SAFE_VERSION_RE.test(version)) {
    throw new Error(`Invalid plugin semver: ${version}`)
  }

  const pem = options.privateKeyPem.trim()
  if (!pem) throw new Error('UPDATE_SIGNING_KEY is required')
  const privateKey = createPrivateKey(pem)
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('UPDATE_SIGNING_KEY must be an Ed25519 private key')
  }
  const publicKey = toEd25519PublicKey(options.publicKeyRawBase64 ?? DEFAULT_RELEASE_PUBLIC_KEY)

  const binaryBytes = readFileSync(options.binaryPath)
  if (binaryBytes.length === 0) throw new Error(`Empty binary: ${options.binaryPath}`)
  const sha256 = createHash('sha256').update(binaryBytes).digest('hex')
  const binaryName = meta.binaryName
  const assetName = meta.assetName
  const tag = `dynamic-island-v${version}`

  const binaryMessage = Buffer.concat([Buffer.from(`${binaryName}\n`, 'utf8'), binaryBytes])
  const binarySignature = sign(null, binaryMessage, privateKey)
  if (!verify(null, binaryMessage, publicKey, binarySignature)) {
    throw new Error('Release public key does not match UPDATE_SIGNING_KEY for binary signature')
  }

  const mirrorBase = (options.mirrorBaseUrl ?? DEFAULT_MIRROR_BASE_URL).replace(/\/+$/, '')
  const githubBase = (options.githubBaseUrl ?? DEFAULT_GITHUB_RELEASES_BASE_URL).replace(/\/+$/, '')

  const entry = {
    id: meta.id,
    name: meta.name,
    version,
    publisher: meta.publisher,
    official: meta.official,
    runtimeTier: 3,
    category: meta.category,
    platforms: meta.platforms,
    arches: meta.arches,
    binaryName,
    sizeBytes: binaryBytes.length,
    sha256,
    urls: {
      mirror: `${mirrorBase}/${encodeURIComponent(meta.id)}/v${encodeURIComponent(version)}/${encodeURIComponent(assetName)}`,
      github: `${githubBase}/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`,
    },
    minProtocolVersion: meta.minProtocolVersion,
    maxProtocolVersion: meta.maxProtocolVersion,
    ...(meta.minKettuVersion ? { minKettuVersion: meta.minKettuVersion } : {}),
    signature: binarySignature.toString('base64'),
    signingIdentity: options.signingIdentity ?? DEFAULT_SIGNING_IDENTITY,
    license: meta.license,
    notarized: options.notarized ?? true,
    locales: meta.locales,
    ...(meta.releaseNotes ? { releaseNotes: meta.releaseNotes } : {}),
  }

  // Retain previous releases from older protocol windows so older Kettu versions stay supported.
  const retained = new Map()
  for (const prev of options.previousReleases ?? []) {
    if (
      prev &&
      typeof prev === 'object' &&
      prev.id === meta.id &&
      typeof prev.version === 'string' &&
      prev.version !== version
    ) {
      retained.set(prev.version, prev)
    }
  }
  retained.set(version, entry)

  const releases = [...retained.values()]
    .sort((a, b) => compareSemver(String(b.version), String(a.version)))
    .slice(0, MAX_RETAINED_RELEASES)

  const unsigned = {
    schemaVersion: CHANNEL_SCHEMA_VERSION,
    pluginId: meta.id,
    releasedAt: options.releasedAt ?? new Date().toISOString(),
    releases,
  }

  const payload = Buffer.from(`${CHANNEL_MANIFEST_SIGNING_DOMAIN}${canonicalJson(unsigned)}`, 'utf8')
  const manifestSignature = sign(null, payload, privateKey)
  if (!verify(null, payload, publicKey, manifestSignature)) {
    throw new Error('Release public key does not match UPDATE_SIGNING_KEY for channel manifest')
  }

  return {
    ...unsigned,
    signature: manifestSignature.toString('base64url'),
  }
}

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {{ version?: string, binary?: string, meta?: string, previous?: string, out?: string, releasedAt?: string, publicKey?: string }} */
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--version') out.version = argv[++i]
    else if (arg === '--binary') out.binary = argv[++i]
    else if (arg === '--meta') out.meta = argv[++i]
    else if (arg === '--previous-manifest') out.previous = argv[++i]
    else if (arg === '--out') out.out = argv[++i]
    else if (arg === '--released-at') out.releasedAt = argv[++i]
    else if (arg === '--public-key') out.publicKey = argv[++i]
    else throw new Error(`Unknown argument: ${arg}`)
  }
  if (!out.binary || !out.out) {
    throw new Error(
      'Usage: node build-manifest.mjs --binary <path> --out <manifest.json> [--version <ver>] [--meta <sign-meta.json>] [--previous-manifest <old.json>]',
    )
  }
  return out
}

/**
 * Whether Node was started with this file. `import.meta.main` only exists since Node 22.18 and
 * 24.2, so older versions compare the real paths, which also covers a symlinked script.
 */
function isEntryPoint() {
  if (typeof import.meta.main === 'boolean') return import.meta.main
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isEntryPoint()) {
  try {
    const args = parseArgs(process.argv.slice(2))
    let notarized = true
    let signingIdentity = DEFAULT_SIGNING_IDENTITY
    if (args.meta && existsSync(args.meta)) {
      const signMeta = JSON.parse(readFileSync(args.meta, 'utf8'))
      if (typeof signMeta.notarized === 'boolean') notarized = signMeta.notarized
      if (typeof signMeta.signingIdentity === 'string' && signMeta.signingIdentity.trim()) {
        signingIdentity = signMeta.signingIdentity.trim()
      }
    }
    let previousReleases = []
    if (args.previous && existsSync(args.previous)) {
      try {
        const prev = JSON.parse(readFileSync(args.previous, 'utf8'))
        if (Array.isArray(prev.releases)) previousReleases = prev.releases
      } catch {
        // Ignore unreadable previous manifest
      }
    }

    const manifest = buildAndSignChannelManifest({
      binaryPath: resolve(args.binary),
      version: args.version,
      releasedAt: args.releasedAt,
      privateKeyPem: process.env.UPDATE_SIGNING_KEY ?? '',
      publicKeyRawBase64: args.publicKey,
      notarized,
      signingIdentity,
      previousReleases,
    })

    const outPath = resolve(args.out)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    console.log(
      `Generated and signed ${outPath} (pluginId=${manifest.pluginId}, releases=${manifest.releases.map((r) => r.version).join(', ')})`,
    )
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
