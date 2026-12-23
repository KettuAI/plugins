import assert from 'node:assert/strict'
import test from 'node:test'
import { loadPlugin } from '../test-support/harness.mjs'

const FETCH_LIMIT_BYTES = 256 * 1024

function createMockWebDav(opts = {}) {
  const basePath = (opts.basePath ?? '/dav/kettu-sync').replace(/\/+$/, '')
  const authMode = opts.authMode ?? 'basic'
  const username = opts.username ?? 'user@example.com'
  const password = opts.password ?? 'app-secret-密码-123'
  const dirMissing = opts.dirMissing ?? false
  const rejectMkcolAsUnsupported = opts.rejectMkcolAsUnsupported ?? false
  const rejectIfMatchWith501 = opts.rejectIfMatchWith501 ?? false
  let failNextIfMatchOnce = false
  /** What the server does with `If-None-Match`: 'checks', 'refuses' it, or 'ignores' it. */
  const createCondition = opts.createCondition ?? 'checks'

  const expectedAuth =
    authMode === 'bearer'
      ? `Bearer ${password}`
      : `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`

  /** Existing collections (normalized without trailing slash). */
  const dirs = new Set(opts.existingDirs ?? (dirMissing ? [] : [basePath]))
  /** @type {string[]} */
  const mkcolCalls = []
  /** @type {Map<string, { body: string; etag: string }>} */
  const files = new Map()
  let etagCounter = 1

  function respond(res) {
    const bodyText = typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? '')
    assert.ok(Buffer.byteLength(bodyText, 'utf8') <= FETCH_LIMIT_BYTES, 'Response exceeds 256 KiB fetch cap')
    return res
  }

  function fetch(req) {
    assert.equal(req.headers['authorization'], expectedAuth, 'Authorization header mismatch')
    assert.equal(req.headers['host'], undefined, 'Forbidden "host" header must not be passed')
    assert.ok(Buffer.byteLength(req.raw ?? '', 'utf8') <= FETCH_LIMIT_BYTES, 'Request exceeds 256 KiB fetch cap')

    const parsedUrl = new URL(req.url)
    const cleanPath = decodeURIComponent(parsedUrl.pathname).replace(/\/+$/, '')

    if (req.method === 'MKCOL') {
      if (rejectMkcolAsUnsupported) {
        throw new Error('The method must be one of GET, HEAD, POST, PUT, PATCH, DELETE')
      }
      mkcolCalls.push(cleanPath)
      if (dirMissing) return respond({ status: 403, body: 'Forbidden' })
      if (dirs.has(cleanPath)) return respond({ status: 405, body: 'Method Not Allowed (Already Exists)' })
      const parent = cleanPath.slice(0, cleanPath.lastIndexOf('/'))
      if (parent && !dirs.has(parent)) {
        return respond({ status: 409, body: 'Conflict: parent collection missing' })
      }
      dirs.add(cleanPath)
      return respond({ status: 201, body: '' })
    }

    assert.ok(
      decodeURIComponent(parsedUrl.pathname).startsWith(basePath + '/'),
      `Unexpected path: ${decodeURIComponent(parsedUrl.pathname)} (expected under ${basePath}/)`,
    )
    const rel = decodeURIComponent(parsedUrl.pathname).slice(basePath.length + 1)
    assert.ok(!rel.includes('/'), `Objects inside sync folder must stay flat: ${rel}`)

    if (req.method === 'GET') {
      if (!dirs.has(basePath)) return respond({ status: 404, body: 'Not Found' })
      const found = files.get(rel)
      if (!found) return respond({ status: 404, body: 'Not Found' })
      return respond({ status: 200, headers: { etag: found.etag }, body: found.body })
    }

    if (req.method === 'PUT') {
      if (!dirs.has(basePath)) {
        return respond({ status: 409, body: 'Conflict: parent collection does not exist' })
      }
      const ifMatch = req.headers['if-match']
      if (ifMatch !== undefined) {
        if (rejectIfMatchWith501) return respond({ status: 501, body: 'Not Implemented' })
        const current = files.get(rel)
        if (failNextIfMatchOnce) {
          failNextIfMatchOnce = false
          if (current) current.etag = `"dav-http-concurrent-${etagCounter++}"`
          return respond({ status: 412, body: 'Precondition Failed' })
        }
        if (!current || current.etag !== ifMatch) return respond({ status: 412, body: 'Precondition Failed' })
      }
      if (req.headers['if-none-match'] === '*' && createCondition !== 'ignores') {
        if (createCondition === 'refuses') return respond({ status: 501, body: 'Not Implemented' })
        if (files.has(rel)) return respond({ status: 412, body: 'Precondition Failed' })
      }
      const etag = `"dav-http-${etagCounter++}"`
      files.set(rel, { body: req.raw ?? '', etag })
      return respond({ status: 201, headers: { etag }, body: '' })
    }

    if (req.method === 'DELETE') {
      files.delete(rel)
      return respond({ status: 204, body: '' })
    }

    return respond({ status: 405, body: 'Method Not Allowed' })
  }

  return {
    dirs,
    mkcolCalls,
    files,
    fetch,
    credentials: { username, password },
    triggerNextIfMatch412() {
      failNextIfMatchOnce = true
    },
  }
}

test('sync-webdav: default folder (kettu-sync) lifecycle, UTF-8 Basic Auth, conflict, and resetVault', async () => {
  const dav = createMockWebDav({ basePath: '/dav/kettu-sync', existingDirs: ['/dav'] })
  const plugin = loadPlugin('sync-webdav', {
    settings: {
      url: 'https://dav.jianguoyun.com/dav/',
      username: dav.credentials.username,
      authMode: 'basic',
    },
    secrets: { password: dav.credentials.password },
    fetch: dav.fetch,
  })

  const status0 = await plugin.hook('sync.getStatus', {})
  assert.deepEqual(status0, {
    generation: 1,
    nextRevision: 1,
    itemCount: 0,
    usedBytes: 0,
    quotaBytes: null,
  })

  const b64A = Buffer.from('webdav-ciphertext-A').toString('base64')
  const put1 = await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'appearance',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: b64A,
    deviceId: 'dev-1',
  })
  assert.equal(put1.ok, true)
  assert.equal(put1.revision, 1)
  assert.equal(dav.dirs.has('/dav/kettu-sync'), true)

  const dup = await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'appearance',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: b64A,
  })
  assert.deepEqual(dup, {
    ok: false,
    conflict: true,
    currentEtag: put1.etag,
    currentRevision: 1,
  })

  const b64B = Buffer.from('webdav-ciphertext-B-updated').toString('base64')
  const put2 = await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'appearance',
    generation: 1,
    expectedEtag: put1.etag,
    schemaVersion: 1,
    ciphertextBase64: b64B,
    deviceId: 'dev-2',
  })
  assert.equal(put2.ok, true)
  assert.equal(put2.revision, 2)

  const listed = await plugin.hook('sync.listItems', { sinceRevision: 0, limit: 10 })
  assert.equal(listed.items.length, 1)
  assert.equal(listed.items[0].revision, 2)

  const got = await plugin.hook('sync.getItem', { domain: 'settings', itemId: 'appearance' })
  assert.equal(got.ciphertextBase64, b64B)

  const del = await plugin.hook('sync.deleteItem', {
    domain: 'settings',
    itemId: 'appearance',
    generation: 1,
    expectedEtag: put2.etag,
  })
  assert.equal(del.ok, true)
  assert.equal(del.revision, 3)

  await plugin.hook('sync.putItem', {
    domain: 'skills',
    itemId: 'hello',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: b64A,
  })
  const reset = await plugin.hook('sync.resetVault', {})
  assert.equal(reset.generation, 2)
  assert.equal(reset.nextRevision, 1)
  assert.deepEqual([...dav.files.keys()], ['manifest.json'])
})

test('sync-webdav: auto-creates nested folder (including non-ASCII) via MKCOL and rejects path traversal', async () => {
  const dav = createMockWebDav({
    basePath: '/dav/同步/kettu',
    existingDirs: ['/dav'],
  })
  const plugin = loadPlugin('sync-webdav', {
    locale: 'zh-CN',
    settings: {
      url: 'https://dav.jianguoyun.com/dav/',
      folder: '/同步/kettu/',
      username: dav.credentials.username,
      authMode: 'basic',
    },
    secrets: { password: dav.credentials.password },
    fetch: dav.fetch,
  })

  const probe = await plugin.hook('view.action', { view: 'status', action: 'test', params: {}, locale: 'zh-CN' })
  assert.ok(probe.notice && probe.notice.includes('连接成功'))
  assert.equal(dav.dirs.has('/dav/同步'), true)
  assert.equal(dav.dirs.has('/dav/同步/kettu'), true)
  assert.deepEqual(dav.mkcolCalls, ['/dav/同步/kettu', '/dav/同步', '/dav/同步/kettu'])
  assert.equal(dav.files.size, 0, 'Temporary probe file must be removed')

  // Subsequent putItem reuses cached ensuredBaseUrl without sending extra MKCOL requests
  const mkcolCountBefore = dav.mkcolCalls.length
  const put = await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'theme',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('enc-theme').toString('base64'),
  })
  assert.equal(put.ok, true)
  assert.equal(dav.mkcolCalls.length, mkcolCountBefore)

  // Path traversal in folder setting is rejected
  const badPlugin = loadPlugin('sync-webdav', {
    settings: { url: 'https://dav.jianguoyun.com/dav/', folder: '../escape', username: 'u' },
    secrets: { password: 'p' },
    fetch: dav.fetch,
  })
  await assert.rejects(() => badPlugin.hook('sync.getStatus', {}), /\.\./)
})

test('sync-webdav: transparent chunking for 650 KB payloads and PROPFIND-free GC', async () => {
  const dav = createMockWebDav({ basePath: '/dav/vault' })
  const plugin = loadPlugin('sync-webdav', {
    settings: {
      url: 'http://127.0.0.1:5244/dav',
      folder: 'vault',
      username: dav.credentials.username,
      authMode: 'basic',
    },
    secrets: { password: dav.credentials.password },
    fetch: dav.fetch,
  })

  const raw = Buffer.alloc(487_500)
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 19 + 7) & 0xff
  const largeB64 = raw.toString('base64')
  const expectedChunks = Math.ceil(largeB64.length / 180000)

  const put1 = await plugin.hook('sync.putItem', {
    domain: 'workflows',
    itemId: 'big-flow',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: largeB64,
  })
  assert.equal(put1.ok, true)
  assert.equal([...dav.files.keys()].filter((k) => k.startsWith('chunk-')).length, expectedChunks)

  const fetched = await plugin.hook('sync.getItem', { domain: 'workflows', itemId: 'big-flow' })
  assert.equal(fetched.ciphertextBase64, largeB64)

  const put2 = await plugin.hook('sync.putItem', {
    domain: 'workflows',
    itemId: 'big-flow',
    generation: 1,
    expectedEtag: put1.etag,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('now-small').toString('base64'),
  })
  assert.equal(put2.ok, true)
  assert.equal([...dav.files.keys()].filter((k) => k.startsWith('chunk-')).length, 0)

  await plugin.hook('sync.putItem', {
    domain: 'workflows',
    itemId: 'big-flow',
    generation: 1,
    expectedEtag: put2.etag,
    schemaVersion: 1,
    ciphertextBase64: largeB64,
  })
  await plugin.hook('sync.resetVault', {})
  assert.deepEqual([...dav.files.keys()], ['manifest.json'])
})

test('sync-webdav: empty folder uses URL directly, Bearer auth, MKCOL fallback, 404 hint, and 412/501', async () => {
  const dav = createMockWebDav({
    basePath: '/remote.php/dav/files/alice/custom-dir',
    authMode: 'bearer',
    password: 'bearer-tok-999',
  })
  const plugin = loadPlugin('sync-webdav', {
    locale: 'zh-CN',
    settings: {
      url: 'https://cloud.example.com/remote.php/dav/files/alice/custom-dir',
      folder: '',
      username: 'alice',
      authMode: 'bearer',
    },
    secrets: { password: 'bearer-tok-999' },
    fetch: dav.fetch,
  })

  const probe = await plugin.hook('view.action', { view: 'status', action: 'test', params: {}, locale: 'zh-CN' })
  assert.ok(probe.notice && probe.notice.includes('连接成功'))
  assert.equal(dav.files.size, 0, 'Temporary probe file must be removed')

  const view = await plugin.hook('view.data', { view: 'status', params: {}, locale: 'zh-CN' })
  assert.equal(view.title, 'WebDAV 云同步')
  assert.equal(view.badges[0].tone, 'success')
  assert.ok(view.body.includes('云与同步'))

  await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'k1',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('v1').toString('base64'),
  })
  dav.triggerNextIfMatch412()
  const after412 = await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'k2',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('v2').toString('base64'),
  })
  assert.equal(after412.ok, true)
  assert.equal(after412.revision, 2)

  // Older Kettu (< 0.1.61) rejecting MKCOL falls back cleanly when directory already exists
  const davOldKettu = createMockWebDav({
    basePath: '/dav/kettu-sync',
    rejectMkcolAsUnsupported: true,
    rejectIfMatchWith501: true,
  })
  const pluginOld = loadPlugin('sync-webdav', {
    settings: { url: 'http://127.0.0.1:8080/dav', username: davOldKettu.credentials.username },
    secrets: { password: davOldKettu.credentials.password },
    fetch: davOldKettu.fetch,
  })
  await pluginOld.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'a',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('one').toString('base64'),
  })
  const second501 = await pluginOld.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'b',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('two').toString('base64'),
  })
  assert.equal(second501.ok, true)

  // Jianguoyun read-only /dav/ root (when folder is cleared) surfaces actionable subfolder hint
  const plugin404 = loadPlugin('sync-webdav', {
    settings: { url: 'https://dav.jianguoyun.com/dav', folder: '', username: 'u@example.com' },
    secrets: { password: 'app-password' },
    fetch: (req) => {
      if (req.method === 'MKCOL') return { status: 405, body: 'Already exists' }
      return {
        status: 404,
        body: '<d:error xmlns:d="DAV:"><s:exception>ObjectNotFound</s:exception><s:message>The directory does not exist</s:message></d:error>',
      }
    },
  })
  const fail404 = await plugin404.hook('view.action', { view: 'status', action: 'test', params: {}, locale: 'en' })
  assert.ok(fail404.error && /404/.test(fail404.error) && /\/dav\/kettu/.test(fail404.error))
})

test('sync-webdav: versioned files preserve committed data on 412 conflict and clean up candidates', async () => {
  const dav = createMockWebDav({ basePath: '/dav/kettu-sync' })
  const baseOpts = {
    settings: {
      url: 'https://dav.jianguoyun.com/dav/',
      folder: 'kettu-sync',
      username: dav.credentials.username,
      authMode: 'basic',
    },
    secrets: { password: dav.credentials.password },
  }

  const deviceA = loadPlugin('sync-webdav', { ...baseOpts, fetch: dav.fetch })
  const put1 = await deviceA.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'shared',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('dav-v1').toString('base64'),
  })
  assert.equal(put1.ok, true)

  const b64V2A = Buffer.from('dav-v2-committed-A').toString('base64')
  const b64V2B = Buffer.from('dav-v2-uncommitted-B').toString('base64')
  let intercepted = false
  let put2A = null
  const deviceB = loadPlugin('sync-webdav', {
    ...baseOpts,
    fetch: async (req) => {
      if (!intercepted && req.method === 'PUT' && req.url.endsWith('/manifest.json')) {
        intercepted = true
        put2A = await deviceA.hook('sync.putItem', {
          domain: 'settings',
          itemId: 'shared',
          generation: 1,
          expectedEtag: put1.etag,
          schemaVersion: 1,
          ciphertextBase64: b64V2A,
        })
      }
      return dav.fetch(req)
    },
  })

  const conflictRes = await deviceB.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'shared',
    generation: 1,
    expectedEtag: put1.etag,
    schemaVersion: 1,
    ciphertextBase64: b64V2B,
  })
  assert.equal(put2A?.ok, true)
  assert.deepEqual(conflictRes, {
    ok: false,
    conflict: true,
    currentEtag: put2A.etag,
    currentRevision: 2,
  })

  const fetched = await deviceA.hook('sync.getItem', { domain: 'settings', itemId: 'shared' })
  assert.equal(fetched.etag, put2A.etag)
  assert.equal(fetched.ciphertextBase64, b64V2A)
  const itemFiles = [...dav.files.keys()].filter((k) => k.startsWith('item-'))
  assert.equal(itemFiles.length, 1, 'Only the committed item file should remain')
})

test('sync-webdav: enforces generation, weak ETags, MKCOL 403 tolerance, manifest/envelope checks, and auth validation', async () => {
  const dav = createMockWebDav({ basePath: '/dav/kettu-sync' })
  const plugin = loadPlugin('sync-webdav', {
    settings: {
      url: 'https://dav.jianguoyun.com/dav/',
      folder: 'kettu-sync',
      username: dav.credentials.username,
      authMode: 'basic',
    },
    secrets: { password: dav.credentials.password },
    fetch: dav.fetch,
  })

  const p1 = await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'k1',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('one').toString('base64'),
  })
  assert.equal(p1.ok, true)

  // Generation mismatch after resetVault rejects stale writes & deletes
  const reset = await plugin.hook('sync.resetVault', {})
  assert.equal(reset.generation, 2)
  await assert.rejects(
    () =>
      plugin.hook('sync.putItem', {
        domain: 'settings',
        itemId: 'stale',
        generation: 1,
        expectedEtag: null,
        schemaVersion: 1,
        ciphertextBase64: Buffer.from('stale').toString('base64'),
      }),
    /generation mismatch/i,
  )
  assert.equal(
    (await plugin.hook('sync.deleteItem', {
        domain: 'settings',
        itemId: 'k1',
        generation: 1,
        expectedEtag: p1.etag,
      })).reason,
    'vault_generation_mismatch',
  )

  // Weak HTTP ETag on manifest.json skips If-Match without failing 412 loop
  const manifestObj = dav.files.get('manifest.json')
  manifestObj.etag = 'W/"synology-weak-1"'
  const p2 = await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'weak-ok',
    generation: 2,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('weak-ok').toString('base64'),
  })
  assert.equal(p2.ok, true)

  // Tampered item envelope rejected (ETag mismatch + out-of-range chunkCount)
  const itemFile = [...dav.files.keys()].find((k) => k.startsWith('item-'))
  const orig = dav.files.get(itemFile)
  dav.files.set(itemFile, {
    ...orig,
    body: JSON.stringify({ ...JSON.parse(orig.body), etag: '"wrong"' }),
  })
  await assert.rejects(() => plugin.hook('sync.getItem', { domain: 'settings', itemId: 'weak-ok' }), /ETag mismatch/)

  dav.files.set(itemFile, {
    ...orig,
    body: JSON.stringify({
      v: 1,
      domain: 'settings',
      itemId: 'weak-ok',
      etag: p2.etag,
      chunked: true,
      etagTag: '0123456789abcdef',
      chunkCount: 500000,
    }),
  })
  await assert.rejects(() => plugin.hook('sync.getItem', { domain: 'settings', itemId: 'weak-ok' }), /Invalid chunk/)

  // Corrupt/captive-portal {} manifest rejected
  dav.files.set('manifest.json', { body: '{}', etag: '"portal"' })
  await assert.rejects(() => plugin.hook('sync.getStatus', {}), /Corrupt WebDAV sync manifest/)

  // MKCOL 403 on an existing directory is non-fatal so PUT succeeds
  const davMkcol403 = createMockWebDav({ basePath: '/dav/kettu-sync' })
  const pluginMkcol403 = loadPlugin('sync-webdav', {
    settings: {
      url: 'https://dav.jianguoyun.com/dav/',
      folder: 'kettu-sync',
      username: davMkcol403.credentials.username,
      authMode: 'basic',
    },
    secrets: { password: davMkcol403.credentials.password },
    fetch: (req) => {
      if (req.method === 'MKCOL') return { status: 403, body: 'MKCOL disabled' }
      return davMkcol403.fetch(req)
    },
  })
  const ok403 = await pluginMkcol403.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'precreated',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('works').toString('base64'),
  })
  assert.equal(ok403.ok, true)

  // Auth & URL validation
  const missingBasicUser = loadPlugin('sync-webdav', {
    settings: { url: 'https://dav.jianguoyun.com/dav/', authMode: 'basic' },
    secrets: { password: 'secret' },
    fetch: dav.fetch,
  })
  await assert.rejects(() => missingBasicUser.hook('sync.getStatus', {}), /username is not configured/i)

  const davBearerNoUser = createMockWebDav({
    basePath: '/dav/kettu-sync',
    authMode: 'bearer',
    password: 'bearer-no-user-tok',
  })
  const bearerNoUser = loadPlugin('sync-webdav', {
    settings: { url: 'https://dav.jianguoyun.com/dav/', authMode: 'bearer' },
    secrets: { password: 'bearer-no-user-tok' },
    fetch: davBearerNoUser.fetch,
  })
  const bearerView = await bearerNoUser.hook('view.data', { view: 'status', params: {}, locale: 'en' })
  assert.equal(bearerView.badges[0].tone, 'info')
  const bearerStatus = await bearerNoUser.hook('sync.getStatus', {})
  assert.equal(bearerStatus.generation, 1)

  const badBasic = loadPlugin('sync-webdav', {
    settings: { url: 'https://dav.jianguoyun.com/dav/', username: 'bad:user', authMode: 'basic' },
    secrets: { password: 'secret' },
    fetch: dav.fetch,
  })
  await assert.rejects(() => badBasic.hook('sync.getStatus', {}), /":"/)

  const badBearer = loadPlugin('sync-webdav', {
    settings: { url: 'https://dav.jianguoyun.com/dav/', username: 'u', authMode: 'bearer' },
    secrets: { password: 'tok\r\nInject: 1' },
    fetch: dav.fetch,
  })
  await assert.rejects(() => badBearer.hook('sync.getStatus', {}), /Bearer token/)

  const badUrl = loadPlugin('sync-webdav', {
    settings: { url: 'https://dav.jianguoyun.com:0443/dav/', username: 'u', authMode: 'basic' },
    secrets: { password: 'secret' },
    fetch: dav.fetch,
  })
  await assert.rejects(() => badUrl.hook('sync.getStatus', {}), /Invalid port/)
})

/** Two computers with the same empty storage. A test can act around the next manifest upload. */
function twoDevices(createCondition) {
  const store = createMockWebDav({ createCondition })
  let race = null
  const load = () =>
    loadPlugin('sync-webdav', {
      settings: { url: 'https://dav.example.com/dav/', username: store.credentials.username, authMode: 'basic' },
      secrets: { password: store.credentials.password },
      fetch: async (req) => {
        const act = race
        const refused = createCondition === 'refuses' && req.headers['if-none-match'] !== undefined
        const uploads = req.method === 'PUT' && new URL(req.url).pathname.endsWith('/manifest.json')
        if (!act || !uploads || refused) return store.fetch(req)
        race = null
        return act(() => store.fetch(req))
      },
    })
  return { a: load(), b: load(), onNextManifest: (act) => void (race = act) }
}

const upload = (itemId, text) => ({
  domain: 'settings',
  itemId,
  generation: 1,
  expectedEtag: null,
  ifNoneMatch: '*',
  schemaVersion: 1,
  ciphertextBase64: Buffer.from(text).toString('base64'),
})

for (const createCondition of ['checks', 'refuses', 'ignores']) {
  test(`sync-webdav: the first uploads of two computers both stay (server ${createCondition} If-None-Match)`, async () => {
    for (const sameItem of [true, false]) {
      const { a, b, onNextManifest } = twoDevices(createCondition)
      let second
      // Both have read that nothing is there. The first upload lands, then the second one, and only
      // then does the first computer go on.
      onNextManifest(async (sendFirst) => {
        let landed
        const both = new Promise((resolve) => (landed = resolve))
        onNextManifest(async (sendSecond) => {
          const answer = await sendFirst()
          const late = await sendSecond()
          landed(answer)
          return late
        })
        second = b.hook('sync.putItem', upload(sameItem ? 'theme' : 'other', 'from b'))
        return both
      })
      const first = await a.hook('sync.putItem', upload('theme', 'from a'))
      second = await second
      const theme = await a.hook('sync.getItem', { domain: 'settings', itemId: 'theme' })
      const { items } = await a.hook('sync.listItems', { sinceRevision: 0 })
      if (sameItem) {
        // Exactly one of them is stored, and the other computer knows.
        assert.equal([first, second].filter((put) => put.ok).length, 1)
        assert.equal(theme.etag, (first.ok ? first : second).etag)
      } else {
        assert.deepEqual([first.ok, second.ok], [true, true])
        assert.deepEqual(items.map((item) => item.itemId).sort(), ['other', 'theme'])
      }
    }
  })
}

test('sync-webdav: refuses to create over a live item and names why it did not delete', async () => {
  const { a } = twoDevices('checks')
  const put = await a.hook('sync.putItem', upload('theme', 'v1'))
  const over = { ...upload('theme', 'v2'), expectedEtag: put.etag }
  assert.equal((await a.hook('sync.putItem', over)).ok, false)
  const about = { domain: 'settings', itemId: 'theme', generation: 1, expectedEtag: '"other"' }
  const changed = await a.hook('sync.deleteItem', about)
  assert.deepEqual([changed.ok, changed.conflict, changed.reason], [false, true, 'etag_mismatch'])
  const reset = await a.hook('sync.deleteItem', { ...about, generation: 7, expectedEtag: put.etag })
  assert.deepEqual(reset, {
    ok: false,
    conflict: true,
    currentEtag: '',
    currentRevision: 0,
    reason: 'vault_generation_mismatch',
    currentGeneration: 1,
  })
  assert.equal((await a.hook('sync.deleteItem', { ...about, expectedEtag: put.etag })).ok, true)
  // Deleted, so it may be created again.
  assert.equal((await a.hook('sync.putItem', upload('theme', 'v3'))).ok, true)
})
