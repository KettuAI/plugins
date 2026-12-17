import assert from 'node:assert/strict'
import { generateKeyPairSync, verify } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { generatedSwiftFromAssets } from '../dynamic-island/generate.mjs'
import {
  buildAndSignChannelManifest,
  CHANNEL_MANIFEST_SIGNING_DOMAIN,
  CHANNEL_SCHEMA_VERSION,
  canonicalJson,
} from '../dynamic-island/scripts/build-manifest.mjs'
import { resolveNotaryKeyPath } from '../dynamic-island/scripts/sign-mac.mjs'

const ISLAND_DIR = path.resolve(import.meta.dirname, '..', 'dynamic-island')

test('dynamic-island native-plugin.json and Swift helperVersion stay in sync', () => {
  const meta = JSON.parse(readFileSync(path.join(ISLAND_DIR, 'native-plugin.json'), 'utf8'))
  assert.equal(meta.id, 'sh.kettu.dynamic-island')
  assert.equal(meta.runtimeTier, 3)
  assert.match(meta.version, /^\d+\.\d+\.\d+$/)
  assert.deepEqual(meta.platforms, ['darwin'])
  assert.equal(meta.binaryName, 'kettu-island')
  assert.equal(meta.assetName, 'kettu-island-darwin-universal')
  assert.equal(typeof meta.minProtocolVersion, 'number')
  assert.equal(typeof meta.maxProtocolVersion, 'number')
  assert.ok(meta.minProtocolVersion <= meta.maxProtocolVersion)
  assert.equal(meta.license, 'AGPL-3.0')
  const licenseText = readFileSync(path.join(ISLAND_DIR, 'LICENSE'), 'utf8')
  assert.ok(licenseText.includes('GNU AFFERO GENERAL PUBLIC LICENSE'), 'dynamic-island must include AGPL-3.0 LICENSE')
  assert.deepEqual(Object.keys(meta.locales).sort(), ['en', 'zh-CN'])

  const protocolSwift = readFileSync(path.join(ISLAND_DIR, 'Sources', 'Protocol.swift'), 'utf8')
  const verMatch = /let\s+helperVersion\s*=\s*"([^"]+)"/.exec(protocolSwift)
  assert.ok(verMatch, 'Protocol.swift must define helperVersion')
  assert.equal(verMatch[1], meta.version, 'Protocol.swift helperVersion must match native-plugin.json')

  const protoMatch = /let\s+islandProtocol\s*=\s*(\d+)/.exec(protocolSwift)
  assert.ok(protoMatch, 'Protocol.swift must define islandProtocol')
  const proto = Number(protoMatch[1])
  assert.ok(
    proto >= meta.minProtocolVersion && proto <= meta.maxProtocolVersion,
    `islandProtocol ${proto} must fall within [${meta.minProtocolVersion}, ${meta.maxProtocolVersion}]`,
  )
})

test('dynamic-island static asset snapshot generates valid Swift tables without Kettu main repo', () => {
  const assetsDir = path.join(ISLAND_DIR, 'assets')
  assert.ok(existsSync(path.join(assetsDir, 'tokens.json')))
  assert.ok(existsSync(path.join(assetsDir, 'brand-fox.png')))
  const swift = generatedSwiftFromAssets(assetsDir)
  assert.ok(swift.includes('let markSVG: [String: String] = ['))
  assert.ok(swift.includes('let markPNG: [String: String] = ['))
  assert.ok(swift.includes('let agentDotHex: [String: String] = ['))
  assert.ok(swift.includes('let tokenHex: [String: String] = ['))
  assert.ok(swift.includes('let brandFoxPNG = "'))
  assert.ok(swift.includes('"claude-code":'))
  assert.ok(swift.includes('"codex":'))
})

test('dynamic-island channel manifest builder signs with Ed25519 and retains prior releases', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const privateKeyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
  const rawPubBase64 = Buffer.from(
    /** @type {{ x: string }} */ (publicKey.export({ format: 'jwk' })).x,
    'base64url',
  ).toString('base64')

  const work = mkdtempSync(path.join(tmpdir(), 'kettu-di-manifest-'))
  try {
    const binPath = path.join(work, 'kettu-island-darwin-universal')
    const binBytes = Buffer.from('fake-universal-mach-o-binary')
    writeFileSync(binPath, binBytes)

    const v1 = buildAndSignChannelManifest({
      binaryPath: binPath,
      version: '1.0.0',
      privateKeyPem,
      publicKeyRawBase64: rawPubBase64,
      releasedAt: '2026-12-13T00:00:00Z',
      notarized: true,
    })
    assert.equal(v1.schemaVersion, CHANNEL_SCHEMA_VERSION)
    assert.equal(v1.pluginId, 'sh.kettu.dynamic-island')
    assert.equal(v1.releases.length, 1)
    assert.equal(v1.releases[0].version, '1.0.0')
    assert.equal(
      v1.releases[0].urls.mirror,
      'https://download.kettu.sh/native-plugins/sh.kettu.dynamic-island/v1.0.0/kettu-island-darwin-universal',
    )
    assert.equal(
      v1.releases[0].urls.github,
      'https://github.com/KettuAI/plugins/releases/download/dynamic-island-v1.0.0/kettu-island-darwin-universal',
    )

    // Verify channel signature using the same domain prefix Kettu client verifies.
    const { signature, ...unsigned } = v1
    const payload = Buffer.from(`${CHANNEL_MANIFEST_SIGNING_DOMAIN}${canonicalJson(unsigned)}`, 'utf8')
    assert.equal(verify(null, payload, publicKey, Buffer.from(signature, 'base64url')), true)

    // Verify retaining previous release when publishing 1.1.0.
    const v2 = buildAndSignChannelManifest({
      binaryPath: binPath,
      version: '1.1.0',
      privateKeyPem,
      publicKeyRawBase64: rawPubBase64,
      releasedAt: '2026-12-14T00:00:00Z',
      previousReleases: v1.releases,
    })
    assert.deepEqual(
      v2.releases.map((r) => r.version),
      ['1.1.0', '1.0.0'],
    )
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('dynamic-island sign-mac resolves raw PEM, base64 PEM, and file paths for notarytool', () => {
  const work = mkdtempSync(path.join(tmpdir(), 'kettu-di-p8-'))
  try {
    const samplePem = '-----BEGIN PRIVATE KEY-----\nTESTKEYDATA\n-----END PRIVATE KEY-----'

    const fromRaw = resolveNotaryKeyPath(samplePem, work)
    assert.equal(fromRaw, path.join(work, 'notarization-key.p8'))
    assert.equal(readFileSync(fromRaw, 'utf8'), `${samplePem}\n`)

    const fromBase64 = resolveNotaryKeyPath(Buffer.from(samplePem, 'utf8').toString('base64'), work)
    assert.equal(fromBase64, path.join(work, 'notarization-key.p8'))
    assert.equal(readFileSync(fromBase64, 'utf8'), `${samplePem}\n`)

    const existing = path.join(work, 'existing.p8')
    writeFileSync(existing, samplePem)
    assert.equal(resolveNotaryKeyPath(existing, work), existing)

    assert.throws(() => resolveNotaryKeyPath('not-a-valid-path-or-pem', work))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})
