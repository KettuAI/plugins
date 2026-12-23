import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import test from 'node:test'
import { loadPlugin } from '../test-support/harness.mjs'

const FETCH_LIMIT_BYTES = 256 * 1024

function sha256Node(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function hmacNode(key, msg) {
  return createHmac('sha256', key).update(msg, 'utf8').digest()
}

function awsEncodeNode(str, encodeSlash) {
  return encodeURIComponent(str)
    .replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%2F/g, encodeSlash ? '%2F' : '/')
}

/**
 * Verifies an incoming AWS SigV4 Authorization header against Node's native node:crypto
 * and asserts Kettu's sandbox transport limits (no forbidden host header, <= 256 KiB body).
 */
function verifySigV4(req, { accessKeyId, secretAccessKey, region, sessionToken }) {
  const auth = req.headers['authorization']
  assert.ok(auth, 'Missing Authorization header')
  assert.equal(req.headers['host'], undefined, 'Forbidden "host" header must not be passed to network.fetch')

  const rawBody = req.raw ?? ''
  assert.ok(
    Buffer.byteLength(rawBody, 'utf8') <= FETCH_LIMIT_BYTES,
    `Request body exceeds Kettu 256 KiB fetch cap (${Buffer.byteLength(rawBody, 'utf8')} bytes)`,
  )

  const match =
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(
      auth,
    )
  assert.ok(match, `Invalid Authorization header format: ${auth}`)
  const [, ak, dateStamp, reqRegion, signedHeadersStr, sig] = match
  assert.equal(ak, accessKeyId, 'AccessKeyId mismatch')
  assert.equal(reqRegion, region, 'Signing region mismatch')

  const amzDate = req.headers['x-amz-date']
  assert.ok(amzDate && amzDate.startsWith(dateStamp + 'T'), 'x-amz-date must match credential dateStamp')
  const payloadHash = sha256Node(rawBody)
  assert.equal(req.headers['x-amz-content-sha256'], payloadHash, 'Payload SHA-256 mismatch')

  if (sessionToken) {
    assert.equal(req.headers['x-amz-security-token'], sessionToken, 'STS token header mismatch')
  }

  const parsed = new URL(req.url)
  const canonicalUri = parsed.pathname
    .split('/')
    .map((seg) => awsEncodeNode(decodeURIComponent(seg), true))
    .join('/')

  const queryPairs = []
  for (const [k, v] of parsed.searchParams.entries()) {
    queryPairs.push([awsEncodeNode(k, true), awsEncodeNode(v, true)])
  }
  queryPairs.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])))
  const canonicalQuery = queryPairs.map(([k, v]) => `${k}=${v}`).join('&')

  const signedHeaders = signedHeadersStr.split(';')
  assert.ok(signedHeaders.includes('host'), 'SigV4 SignedHeaders must include host')
  assert.ok(signedHeaders.includes('x-amz-date'), 'SigV4 SignedHeaders must include x-amz-date')
  assert.ok(signedHeaders.includes('x-amz-content-sha256'), 'SigV4 SignedHeaders must include x-amz-content-sha256')

  const canonicalHeaders =
    signedHeaders
      .map((name) => {
        const val = name === 'host' ? parsed.host : req.headers[name]
        assert.notEqual(val, undefined, `Signed header "${name}" missing`)
        return `${name}:${String(val).trim().replace(/\s+/g, ' ')}`
      })
      .join('\n') + '\n'

  const canonicalRequest = [
    req.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeadersStr,
    payloadHash,
  ].join('\n')

  const scope = `${dateStamp}/${region}/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Node(canonicalRequest)].join('\n')

  const kDate = hmacNode(Buffer.from('AWS4' + secretAccessKey, 'utf8'), dateStamp)
  const kRegion = hmacNode(kDate, region)
  const kService = hmacNode(kRegion, 's3')
  const kSigning = hmacNode(kService, 'aws4_request')
  const expectedSig = hmacNode(kSigning, stringToSign).toString('hex')

  assert.equal(sig, expectedSig, 'AWS SigV4 signature verification failed')
}

function createMockS3(opts = {}) {
  const bucket = opts.bucket ?? 'kettu-vault'
  const style = opts.style ?? 'path'
  const accessKeyId = opts.accessKeyId ?? 'AKIA_TEST_KEY_12345'
  const secretAccessKey = opts.secretAccessKey ?? 'SECRET_TEST_KEY_abc/123+xyz='
  const region = opts.region ?? 'auto'
  const sessionToken = opts.sessionToken ?? null
  const bucketMissing = opts.bucketMissing ?? false
  const rejectIfMatchWith501 = opts.rejectIfMatchWith501 ?? false
  let failNextIfMatchOnce = opts.failNextIfMatchOnce ?? false
  /** What the server does with `If-None-Match`: 'checks', 'refuses' it, or 'ignores' it. */
  const createCondition = opts.createCondition ?? 'checks'

  /** @type {Map<string, { body: string; etag: string }>} */
  const objects = new Map()
  let etagCounter = 1

  const escapeXml = (str) =>
    str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')

  function extractKey(parsedUrl) {
    const rawPath = decodeURIComponent(parsedUrl.pathname).replace(/^\/+/, '')
    if (style === 'virtual-hosted') return { reqBucket: bucket, key: rawPath }
    const slash = rawPath.indexOf('/')
    if (slash === -1) return { reqBucket: rawPath, key: '' }
    return { reqBucket: rawPath.slice(0, slash), key: rawPath.slice(slash + 1) }
  }

  function respond(res) {
    const bodyText = typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? '')
    assert.ok(
      Buffer.byteLength(bodyText, 'utf8') <= FETCH_LIMIT_BYTES,
      `Response body exceeds Kettu 256 KiB fetch cap (${Buffer.byteLength(bodyText, 'utf8')} bytes)`,
    )
    return res
  }

  function fetch(req) {
    verifySigV4(req, { accessKeyId, secretAccessKey, region, sessionToken })
    const parsedUrl = new URL(req.url)
    const { reqBucket, key } = extractKey(parsedUrl)

    if (bucketMissing || reqBucket !== bucket) {
      return respond({
        status: 404,
        body: '<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist</Message></Error>',
      })
    }

    if (req.method === 'GET' && key === '' && parsedUrl.searchParams.get('list-type') === '2') {
      const prefix = parsedUrl.searchParams.get('prefix') ?? ''
      const maxKeys = Math.max(1, Number(parsedUrl.searchParams.get('max-keys') ?? '100'))
      const token = parsedUrl.searchParams.get('continuation-token')
      const allKeys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort()
      const start = token ? Number(token) : 0
      const page = allKeys.slice(start, start + maxKeys)
      const isTruncated = start + page.length < allKeys.length
      const nextToken = isTruncated ? String(start + page.length) : ''
      const contents = page.map((k) => `<Contents><Key>${escapeXml(k)}</Key></Contents>`).join('')
      const xml =
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<ListBucketResult>` +
        `<Name>${escapeXml(bucket)}</Name>` +
        `<IsTruncated>${isTruncated ? 'true' : 'false'}</IsTruncated>` +
        (isTruncated ? `<NextContinuationToken>${nextToken}</NextContinuationToken>` : '') +
        contents +
        `</ListBucketResult>`
      return respond({ status: 200, headers: { 'content-type': 'application/xml' }, body: xml })
    }

    if (req.method === 'GET') {
      const found = objects.get(key)
      if (!found) {
        return respond({
          status: 404,
          body: '<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>',
        })
      }
      return respond({ status: 200, headers: { etag: found.etag }, body: found.body })
    }

    if (req.method === 'PUT') {
      const ifMatch = req.headers['if-match']
      if (ifMatch !== undefined) {
        if (rejectIfMatchWith501) {
          return respond({
            status: 501,
            body: '<?xml version="1.0" encoding="UTF-8"?><Error><Code>NotImplemented</Code><Message>If-Match is not implemented</Message></Error>',
          })
        }
        const current = objects.get(key)
        if (failNextIfMatchOnce) {
          failNextIfMatchOnce = false
          if (current) current.etag = `"http-etag-concurrent-${etagCounter++}"`
          return respond({
            status: 412,
            body: '<?xml version="1.0" encoding="UTF-8"?><Error><Code>PreconditionFailed</Code><Message>Precondition failed</Message></Error>',
          })
        }
        if (!current || current.etag !== ifMatch) {
          return respond({
            status: 412,
            body: '<?xml version="1.0" encoding="UTF-8"?><Error><Code>PreconditionFailed</Code><Message>ETag mismatch</Message></Error>',
          })
        }
      }
      if (req.headers['if-none-match'] === '*' && createCondition !== 'ignores') {
        if (createCondition === 'refuses') {
          return respond({
            status: 501,
            body: '<Error><Code>NotImplemented</Code><Message>If-None-Match is not implemented</Message></Error>',
          })
        }
        if (objects.has(key)) {
          return respond({ status: 412, body: '<Error><Code>PreconditionFailed</Code></Error>' })
        }
      }
      const etag = `"http-etag-${etagCounter++}"`
      objects.set(key, { body: req.raw ?? '', etag })
      return respond({ status: 200, headers: { etag }, body: '' })
    }

    if (req.method === 'DELETE') {
      objects.delete(key)
      return respond({ status: 204, body: '' })
    }

    return respond({ status: 405, body: 'MethodNotAllowed' })
  }

  return {
    objects,
    fetch,
    credentials: { accessKeyId, secretAccessKey, sessionToken },
    triggerNextIfMatch412() {
      failNextIfMatchOnce = true
    },
  }
}

test('sync-s3: empty bucket status, put/get/list/delete lifecycle, optimistic concurrency, and resetVault', async () => {
  const s3 = createMockS3({ bucket: 'kettu-vault', region: 'auto', style: 'path' })
  const plugin = loadPlugin('sync-s3', {
    settings: {
      endpoint: 'https://acc123.r2.cloudflarestorage.com',
      bucket: 'kettu-vault',
      region: 'auto',
      prefix: '/kettu-sync/',
      addressStyle: 'auto',
    },
    secrets: {
      accessKeyId: s3.credentials.accessKeyId,
      secretAccessKey: s3.credentials.secretAccessKey,
    },
    fetch: s3.fetch,
  })

  const initial = await plugin.hook('sync.getStatus', {})
  assert.deepEqual(initial, {
    generation: 1,
    nextRevision: 1,
    itemCount: 0,
    usedBytes: 0,
    quotaBytes: null,
  })

  const b64A = Buffer.from('ciphertext-settings-payload-A').toString('base64')
  const put1 = await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'general',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: b64A,
    deviceId: 'dev-win',
  })
  assert.equal(put1.ok, true)
  assert.equal(put1.revision, 1)
  assert.equal(put1.sizeBytes, Buffer.from('ciphertext-settings-payload-A').length)

  const dup = await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'general',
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

  const b64B = Buffer.from('ciphertext-settings-payload-B-updated').toString('base64')
  const put2 = await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'general',
    generation: 1,
    expectedEtag: put1.etag,
    schemaVersion: 1,
    ciphertextBase64: b64B,
    deviceId: 'dev-mac',
  })
  assert.equal(put2.ok, true)
  assert.equal(put2.revision, 2)

  const b64Skill = Buffer.from('ciphertext-skill-payload').toString('base64')
  const putSkill = await plugin.hook('sync.putItem', {
    domain: 'skills',
    itemId: 'review/SKILL.md',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 2,
    ciphertextBase64: b64Skill,
    deviceId: 'dev-mac',
  })
  assert.equal(putSkill.ok, true)
  assert.equal(putSkill.revision, 3)

  const page1 = await plugin.hook('sync.listItems', { sinceRevision: 0, limit: 1 })
  assert.equal(page1.hasMore, true)
  assert.equal(page1.items.length, 1)
  assert.equal(page1.latestRevision, 2)

  const page2 = await plugin.hook('sync.listItems', { sinceRevision: page1.latestRevision, limit: 10 })
  assert.equal(page2.hasMore, false)
  assert.equal(page2.items.length, 1)
  assert.equal(page2.items[0].itemId, 'review/SKILL.md')

  const fetched = await plugin.hook('sync.getItem', { domain: 'skills', itemId: 'review/SKILL.md' })
  assert.equal(fetched.ciphertextBase64, b64Skill)

  const missingAnswers = await plugin.emit('sync.getItem', { domain: 'skills', itemId: 'missing' })
  assert.deepEqual(missingAnswers, [null])

  const delOk = await plugin.hook('sync.deleteItem', {
    domain: 'skills',
    itemId: 'review/SKILL.md',
    generation: 1,
    expectedEtag: putSkill.etag,
  })
  assert.equal(delOk.ok, true)
  assert.equal(delOk.revision, 4)

  const deletedObj = await plugin.hook('sync.getItem', { domain: 'skills', itemId: 'review/SKILL.md' })
  assert.equal(deletedObj.deleted, true)
  assert.equal(deletedObj.ciphertextBase64, '')

  const reset = await plugin.hook('sync.resetVault', {})
  assert.equal(reset.generation, 2)
  assert.equal(reset.nextRevision, 1)
  assert.deepEqual([...s3.objects.keys()], ['kettu-sync/manifest.json'])
})

test('sync-s3: transparent chunking supports 650 KB Base64 payloads under 256 KiB fetch cap', async () => {
  const s3 = createMockS3({ bucket: 'big-bucket', region: 'us-east-1', style: 'path' })
  const plugin = loadPlugin('sync-s3', {
    settings: {
      endpoint: 'http://127.0.0.1:9000',
      bucket: 'big-bucket',
      region: 'us-east-1',
      prefix: 'vault',
      addressStyle: 'path',
    },
    secrets: {
      accessKeyId: s3.credentials.accessKeyId,
      secretAccessKey: s3.credentials.secretAccessKey,
    },
    fetch: s3.fetch,
  })

  const rawBytes = Buffer.alloc(487_500)
  for (let i = 0; i < rawBytes.length; i++) rawBytes[i] = (i * 31 + 17) & 0xff
  const largeB64 = rawBytes.toString('base64')

  const put = await plugin.hook('sync.putItem', {
    domain: 'workflows',
    itemId: 'huge-bundle',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: largeB64,
  })
  assert.equal(put.ok, true)
  assert.equal(put.sizeBytes, rawBytes.length)

  const chunkKeys = [...s3.objects.keys()].filter((k) => k.startsWith('vault/chunks/'))
  assert.equal(chunkKeys.length, Math.ceil(largeB64.length / 180000))

  const fetched = await plugin.hook('sync.getItem', { domain: 'workflows', itemId: 'huge-bundle' })
  assert.equal(fetched.ciphertextBase64, largeB64)

  const del = await plugin.hook('sync.deleteItem', {
    domain: 'workflows',
    itemId: 'huge-bundle',
    generation: 1,
    expectedEtag: put.etag,
  })
  assert.equal(del.ok, true)
  assert.equal([...s3.objects.keys()].filter((k) => k.startsWith('vault/chunks/')).length, 0)
})

test('sync-s3: Virtual-Hosted Style auto-detection, STS token, 412 retry, 501 fallback, and NoSuchBucket', async () => {
  const s3 = createMockS3({
    bucket: 'my-kettu-bucket',
    region: 'oss-cn-hangzhou',
    style: 'virtual-hosted',
    sessionToken: 'STS_SESSION_TOKEN_XYZ',
  })
  const plugin = loadPlugin('sync-s3', {
    locale: 'zh-CN',
    settings: {
      endpoint: 'https://my-kettu-bucket.oss-cn-hangzhou.aliyuncs.com',
      bucket: 'my-kettu-bucket',
      region: 'oss-cn-hangzhou',
      prefix: 'kettu',
      addressStyle: 'auto',
    },
    secrets: {
      accessKeyId: s3.credentials.accessKeyId,
      secretAccessKey: s3.credentials.secretAccessKey,
      sessionToken: s3.credentials.sessionToken,
    },
    fetch: s3.fetch,
  })

  const actionRes = await plugin.hook('view.action', { view: 'status', action: 'test', params: {}, locale: 'zh-CN' })
  assert.ok(actionRes.notice && actionRes.notice.includes('连接成功'))
  assert.ok(plugin.requests[0].url.startsWith('https://my-kettu-bucket.oss-cn-hangzhou.aliyuncs.com/?'))

  const viewData = await plugin.hook('view.data', { view: 'status', params: {}, locale: 'zh-CN' })
  assert.equal(viewData.title, 'S3 对象存储同步')
  assert.equal(viewData.badges[0].tone, 'success')
  assert.equal(viewData.fields.find((f) => f.label === '寻址风格').value, '虚拟主机风格（自动）')

  // 412 manifest retry
  await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'a',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('one').toString('base64'),
  })
  s3.triggerNextIfMatch412()
  const after412 = await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'b',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('two').toString('base64'),
  })
  assert.equal(after412.ok, true)
  assert.equal(after412.revision, 2)

  // 501 fallback
  const s3NoCond = createMockS3({
    bucket: 'legacy-bucket',
    region: 'us-east-1',
    style: 'path',
    rejectIfMatchWith501: true,
  })
  const plugin501 = loadPlugin('sync-s3', {
    settings: { endpoint: 'https://s3.us-east-1.amazonaws.com', bucket: 'legacy-bucket', region: 'us-east-1' },
    secrets: {
      accessKeyId: s3NoCond.credentials.accessKeyId,
      secretAccessKey: s3NoCond.credentials.secretAccessKey,
    },
    fetch: s3NoCond.fetch,
  })
  await plugin501.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'x',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('first').toString('base64'),
  })
  const after501 = await plugin501.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'y',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('second').toString('base64'),
  })
  assert.equal(after501.ok, true)

  // NoSuchBucket
  const s3Missing = createMockS3({ bucket: 'missing-bucket', bucketMissing: true })
  const pluginMissing = loadPlugin('sync-s3', {
    settings: { endpoint: 'https://acc123.r2.cloudflarestorage.com', bucket: 'missing-bucket', region: 'auto' },
    secrets: {
      accessKeyId: s3Missing.credentials.accessKeyId,
      secretAccessKey: s3Missing.credentials.secretAccessKey,
    },
    fetch: s3Missing.fetch,
  })
  await assert.rejects(() => pluginMissing.hook('sync.getStatus', {}), /NoSuchBucket/)
  const check = await pluginMissing.hook('view.action', { view: 'status', action: 'test', params: {}, locale: 'en' })
  assert.ok(check.error && check.error.includes('NoSuchBucket'))
})

test('sync-s3: versioned envelopes preserve committed data on 412 conflict and clean up candidates', async () => {
  const s3 = createMockS3({ bucket: 'kettu-vault', region: 'auto', style: 'path' })
  const baseOpts = {
    settings: {
      endpoint: 'https://acc123.r2.cloudflarestorage.com',
      bucket: 'kettu-vault',
      region: 'auto',
      prefix: 'kettu-sync',
    },
    secrets: {
      accessKeyId: s3.credentials.accessKeyId,
      secretAccessKey: s3.credentials.secretAccessKey,
    },
  }

  const deviceA = loadPlugin('sync-s3', { ...baseOpts, fetch: s3.fetch })
  const b64V1 = Buffer.from('committed-v1').toString('base64')
  const put1 = await deviceA.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'shared',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: b64V1,
    deviceId: 'dev-a',
  })
  assert.equal(put1.ok, true)

  // Simulate Device A committing v2 right before Device B's manifest PUT lands (412 race).
  const b64V2A = Buffer.from('committed-v2-from-device-A').toString('base64')
  const b64V2B = Buffer.from('uncommitted-v2-from-device-B').toString('base64')
  let intercepted = false
  let put2AResult = null
  const deviceB = loadPlugin('sync-s3', {
    ...baseOpts,
    fetch: async (req) => {
      if (!intercepted && req.method === 'PUT' && req.url.includes('/manifest.json')) {
        intercepted = true
        put2AResult = await deviceA.hook('sync.putItem', {
          domain: 'settings',
          itemId: 'shared',
          generation: 1,
          expectedEtag: put1.etag,
          schemaVersion: 1,
          ciphertextBase64: b64V2A,
          deviceId: 'dev-a',
        })
      }
      return s3.fetch(req)
    },
  })

  const conflictRes = await deviceB.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'shared',
    generation: 1,
    expectedEtag: put1.etag,
    schemaVersion: 1,
    ciphertextBase64: b64V2B,
    deviceId: 'dev-b',
  })
  assert.equal(put2AResult?.ok, true)
  assert.deepEqual(conflictRes, {
    ok: false,
    conflict: true,
    currentEtag: put2AResult.etag,
    currentRevision: 2,
  })

  // Device A's committed ciphertext must remain intact and Device B's candidate must be cleaned up.
  const fetched = await deviceA.hook('sync.getItem', { domain: 'settings', itemId: 'shared' })
  assert.equal(fetched.etag, put2AResult.etag)
  assert.equal(fetched.ciphertextBase64, b64V2A)
  const itemKeys = [...s3.objects.keys()].filter((k) => k.startsWith('kettu-sync/items/'))
  assert.equal(itemKeys.length, 1, 'Only the committed version envelope should remain')
})

test('sync-s3: enforces generation, weak ETags, envelope bounds, input validation, and secret redaction', async () => {
  const s3 = createMockS3({ bucket: 'kettu-vault', region: 'us-east-1', style: 'path' })
  const plugin = loadPlugin('sync-s3', {
    settings: {
      endpoint: 'https://s3.us-east-1.amazonaws.com',
      bucket: 'kettu-vault',
      region: 'us-east-1',
      prefix: 'vault',
    },
    secrets: {
      accessKeyId: s3.credentials.accessKeyId,
      secretAccessKey: s3.credentials.secretAccessKey,
    },
    fetch: s3.fetch,
  })

  // Generation mismatch after resetVault rejects stale puts and deletes
  const p1 = await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'k1',
    generation: 1,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('one').toString('base64'),
  })
  assert.equal(p1.ok, true)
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

  // Weak HTTP ETag on manifest.json skips If-Match instead of looping 412
  const manifestObj = s3.objects.get('vault/manifest.json')
  manifestObj.etag = 'W/"weak-etag-1"'
  const p2 = await plugin.hook('sync.putItem', {
    domain: 'settings',
    itemId: 'after-weak',
    generation: 2,
    expectedEtag: null,
    schemaVersion: 1,
    ciphertextBase64: Buffer.from('ok-after-weak').toString('base64'),
  })
  assert.equal(p2.ok, true)

  // Tampered item envelope (etag mismatch & absurd chunkCount) rejected
  const itemKey = [...s3.objects.keys()].find((k) => k.startsWith('vault/items/'))
  const origEnvelope = s3.objects.get(itemKey)
  s3.objects.set(itemKey, {
    ...origEnvelope,
    body: JSON.stringify({ ...JSON.parse(origEnvelope.body), etag: '"tampered"' }),
  })
  await assert.rejects(() => plugin.hook('sync.getItem', { domain: 'settings', itemId: 'after-weak' }), /ETag mismatch/)

  s3.objects.set(itemKey, {
    ...origEnvelope,
    body: JSON.stringify({
      v: 1,
      domain: 'settings',
      itemId: 'after-weak',
      etag: p2.etag,
      chunked: true,
      etagTag: '0123456789abcdef',
      chunkCount: 999999,
    }),
  })
  await assert.rejects(() => plugin.hook('sync.getItem', { domain: 'settings', itemId: 'after-weak' }), /Invalid chunk/)

  // Corrupt/captive-portal {} manifest rejected instead of treated as empty vault
  s3.objects.set('vault/manifest.json', { body: '{}', etag: '"portal"' })
  await assert.rejects(() => plugin.hook('sync.getStatus', {}), /Corrupt S3 sync manifest/)

  // Input validation (path traversal, CRLF headers, invalid URL/port, mismatched virtual-hosted)
  const makeBad = (settings, secrets = {}) =>
    loadPlugin('sync-s3', {
      settings: {
        endpoint: 'https://s3.us-east-1.amazonaws.com',
        bucket: 'kettu-vault',
        region: 'us-east-1',
        ...settings,
      },
      secrets: {
        accessKeyId: 'AKIAVALID',
        secretAccessKey: 'SECRETVALID',
        ...secrets,
      },
      fetch: s3.fetch,
    })

  await assert.rejects(() => makeBad({ prefix: 'a/../escape' }).hook('sync.getStatus', {}), /\.\./)
  await assert.rejects(() => makeBad({ bucket: '../bad' }).hook('sync.getStatus', {}), /Invalid S3 Bucket/)
  await assert.rejects(() => makeBad({ region: 'us-east-1\r\nX: y' }).hook('sync.getStatus', {}), /Invalid S3 Region/)
  await assert.rejects(
    () => makeBad({}, { accessKeyId: 'AKIA\nINJECT' }).hook('sync.getStatus', {}),
    /Invalid S3 Access Key ID/,
  )
  await assert.rejects(
    () => makeBad({}, { sessionToken: 'tok\r\nval' }).hook('sync.getStatus', {}),
    /Invalid S3 Session Token/,
  )
  await assert.rejects(
    () => makeBad({ addressStyle: 'virtual-hosted' }).hook('sync.getStatus', {}),
    /Virtual-hosted addressing/,
  )
  await assert.rejects(
    () => makeBad({ endpoint: 'https://s3.us-east-1.amazonaws.com:0443' }).hook('sync.getStatus', {}),
    /Invalid port/,
  )
  await assert.rejects(
    () => makeBad({ endpoint: 'https://s3.us-east-1.amazonaws.com/?foo=bar' }).hook('sync.getStatus', {}),
    /query strings/i,
  )

  // S3 error XML fallback redacts AWSAccessKeyId
  const leakPlugin = loadPlugin('sync-s3', {
    settings: { endpoint: 'https://s3.us-east-1.amazonaws.com', bucket: 'kettu-vault', region: 'us-east-1' },
    secrets: { accessKeyId: 'AKIA_SUPER_SECRET_ID', secretAccessKey: 'SECRET' },
    fetch: () => ({
      status: 403,
      body: '<Error><Code>InvalidAccessKeyId</Code><AWSAccessKeyId>AKIA_SUPER_SECRET_ID</AWSAccessKeyId></Error>',
    }),
  })
  await assert.rejects(
    () => leakPlugin.hook('sync.getStatus', {}),
    (err) => typeof err?.message === 'string' && /InvalidAccessKeyId/.test(err.message) && !err.message.includes('AKIA_SUPER_SECRET_ID'),
  )
})

/** Two computers with the same empty storage. A test can act around the next manifest upload. */
function twoDevices(createCondition) {
  const store = createMockS3({ createCondition })
  let race = null
  const load = () =>
    loadPlugin('sync-s3', {
      settings: { endpoint: 'http://127.0.0.1:9000', bucket: 'kettu-vault', region: 'auto', prefix: '', addressStyle: 'path' },
      secrets: { accessKeyId: store.credentials.accessKeyId, secretAccessKey: store.credentials.secretAccessKey },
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
  test(`sync-s3: the first uploads of two computers both stay (server ${createCondition} If-None-Match)`, async () => {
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

test('sync-s3: refuses to create over a live item and names why it did not delete', async () => {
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
