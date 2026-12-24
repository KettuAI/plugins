import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const NOTICE = { kind: 'turnEnded', title: 'Fix the login', text: 'All tests pass.' }
const OK = { code: 0, errcode: 0 }

const push = (options = {}) =>
  load('push', { fetch: options.fetch ?? (() => ({ status: 200, body: options.answer ?? OK })), ...options })

const notify = (plugin, channel, notice = NOTICE) => plugin.emit('channel.notice', { channel, ...notice })

test('sends to both kinds of ServerChan key, with a title that fits', async () => {
  const turbo = push({ secrets: { serverchanKey: 'SCT12345TabcdefGHIJK' } })
  await notify(turbo, 'serverchan', { ...NOTICE, title: '标'.repeat(40) })
  assert.equal(turbo.requests[0].url, 'https://sctapi.ftqq.com/SCT12345TabcdefGHIJK.send')
  assert.equal([...turbo.requests[0].body.title].length, 32)
  assert.equal(turbo.requests[0].body.desp, NOTICE.text)

  const third = push({ secrets: { serverchanKey: 'sctp7788tabcdef' } })
  await notify(third, 'serverchan')
  assert.equal(third.requests[0].url, 'https://7788.push.ft07.com/send/sctp7788tabcdef.send')
})

test('sends to Bark, on its own server too', async () => {
  const plugin = push({ answer: { code: 200 }, secrets: { barkKey: 'devkey' }, settings: { barkServer: 'https://bark.example.com/' } })
  await notify(plugin, 'bark')
  assert.equal(plugin.requests[0].url, 'https://bark.example.com/push')
  assert.deepEqual(plugin.requests[0].body, { device_key: 'devkey', title: NOTICE.title, body: NOTICE.text, group: 'Kettu' })
})

test('sends the whole answer of a routine, and cuts it where the service would refuse it', async () => {
  const fullText = '很长的回答。'.repeat(2000)
  const pushplus = push({ answer: { code: 200 }, secrets: { pushplusToken: 'token' } })
  await notify(pushplus, 'pushplus', { ...NOTICE, kind: 'routines', fullText: 'Line one\n\nLine two' })
  assert.equal(pushplus.requests[0].body.content, 'Line one\n\nLine two')

  const wecom = push({ secrets: { wecomKey: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=0123-abcd-4567' }, locale: 'zh-CN' })
  await notify(wecom, 'wecom', { ...NOTICE, kind: 'routines', fullText })
  const { content } = wecom.requests[0].body.markdown
  assert.equal(wecom.requests[0].url, 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=0123-abcd-4567')
  assert.ok(Buffer.byteLength(content) <= 4096, `${Buffer.byteLength(content)} bytes`)
  assert.match(content, /请在 Kettu 里查看全文/)
  assert.ok(!content.includes('\uFFFD'))
})

test('signs for DingTalk as its robots ask', async () => {
  const plugin = push({ now: 1_798_000_000_000, secrets: { dingtalkToken: 'a'.repeat(64), dingtalkSecret: 'SECabc' } })
  await notify(plugin, 'dingtalk')
  const url = new URL(plugin.requests[0].url)
  const timestamp = url.searchParams.get('timestamp')
  assert.equal(timestamp, '1798000000000')
  assert.equal(url.searchParams.get('sign'), createHmac('sha256', 'SECabc').update(`${timestamp}\nSECabc`).digest('base64'))
  assert.equal(plugin.requests[0].body.markdown.title, NOTICE.title)
})

test('sends to Slack without letting a notice write its markup', async () => {
  const plugin = push({
    fetch: () => ({ status: 200, body: 'ok' }),
    secrets: { slackUrl: 'https://hooks.slack.com/services/T0/B0/xyz' },
  })
  await notify(plugin, 'slack', { ...NOTICE, text: 'See <!channel> & more' })
  assert.equal(plugin.requests[0].body.text, '*Fix the login*\nSee &lt;!channel&gt; &amp; more')
  plugin.setSecret('slackUrl', 'https://hooks.slack.com.example.com/services/T0')
  await assert.rejects(plugin.hook('channel.notice', { channel: 'slack', ...NOTICE }), /must start with/)
  assert.equal(plugin.requests.length, 1)
})

test('fills the address and the body of a webhook, each in its own way', async () => {
  const quoted = { ...NOTICE, title: 'Say "hi"', text: 'a & b\nc' }
  const json = push({
    settings: {
      webhookUrl: 'https://example.com/hook?key=%7B%7Bsecret%7D%7D&t={{title}}',
      webhookBody: '{"content": "{{title}}\\n{{ text }}"}',
      webhookBearer: true,
    },
    secrets: { webhookSecret: 's/1' },
  })
  await notify(json, 'webhook', quoted)
  assert.equal(json.requests[0].url, 'https://example.com/hook?key=s%2F1&t=Say%20%22hi%22')
  assert.deepEqual(json.requests[0].body, { content: 'Say "hi"\na & b\nc' })
  assert.equal(json.requests[0].headers.authorization, 'Bearer s/1')

  const form = push({ settings: { webhookUrl: 'https://example.com/hook', webhookFormat: 'form' } })
  await notify(form, 'webhook', quoted)
  assert.equal(form.requests[0].raw ?? form.requests[0].body, 'title=Say%20%22hi%22&text=a%20%26%20b%0Ac&kind=turnEnded')

  const get = push({ settings: { webhookUrl: 'https://example.com/{{kind}}', webhookFormat: 'get' } })
  await notify(get, 'webhook')
  assert.deepEqual([get.requests[0].method, get.requests[0].url], ['GET', 'https://example.com/turnEnded'])

  const broken = push({ settings: { webhookUrl: 'https://example.com', webhookBody: '{"a": {{title}}}' } })
  await assert.rejects(broken.hook('channel.notice', { channel: 'webhook', ...NOTICE }), /not valid JSON/)
})

test('tries once more when a service is busy, and says what went wrong without its key', async () => {
  let calls = 0
  const busy = push({
    secrets: { barkKey: 'devkey' },
    fetch: () => (++calls === 1 ? { status: 503, body: '' } : { status: 200, body: { code: 200 } }),
  })
  const sent = notify(busy, 'bark')
  await busy.advance(5000)
  await sent
  assert.equal(calls, 2)

  const refused = push({ secrets: { serverchanKey: 'SCT12345TabcdefGHIJK' }, answer: { code: 40001, message: 'bad pushkey' } })
  await assert.rejects(refused.hook('channel.notice', { channel: 'serverchan', ...NOTICE }), /ServerChan refused it: bad pushkey/)
  assert.equal(refused.requests.length, 1)
  assert.match(String(refused.statuses.at(-1)), /bad pushkey/)

  const down = push({
    secrets: { serverchanKey: 'SCT12345TabcdefGHIJK' },
    fetch: (sent) => { throw new Error(`Could not reach ${sent.url}`) },
  })
  const failing = down.hook('channel.notice', { channel: 'serverchan', ...NOTICE }).catch((error) => error)
  await down.advance(5000)
  const error = await failing
  assert.match(error.message, /could not be reached/)
  assert.ok(!error.message.includes('SCT12345TabcdefGHIJK'))
})

test('lists the services, and sends a test from the page', async () => {
  const plugin = push({ secrets: { wecomKey: '0123-abcd-4567' }, locale: 'zh-CN' })
  const { rows } = await plugin.hook('view.data', { view: 'services', params: {}, locale: 'zh-CN' })
  assert.deepEqual(rows.filter((row) => row.actions.length).map((row) => row.id), ['wecom'])
  const answer = await plugin.hook('view.action', { view: 'services', params: {}, locale: 'zh-CN', action: 'test', row: 'wecom' })
  assert.deepEqual(answer, { notice: '已发送' })
  assert.match(plugin.requests[0].body.markdown.content, /Kettu 测试通知/)
  const missing = await plugin.hook('view.action', { view: 'services', params: {}, locale: 'en', action: 'test', row: 'bark' })
  assert.match(missing.error, /not set up/)
})

test('says why a service refused a notice, and never shows a key', async () => {
  const why = async (channel, answer, options) => {
    const plugin = push({ ...options, fetch: () => answer })
    const { error } = await plugin.hook('view.action', { view: 'services', params: {}, action: 'test', row: channel, locale: 'en' })
    return error
  }
  const bark = { status: 400, body: { code: 400, message: 'failed to get [mydevicekey123] device token from database' } }
  assert.equal(await why('bark', bark, { secrets: { barkKey: 'mydevicekey123' } }), 'Bark answered 400: failed to get […] device token from database')
  const slackUrl = 'https://hooks.slack.com/services/T00000000/B00000000/abcdefghijkl'
  assert.equal(await why('slack', { status: 404, body: 'no_team' }, { secrets: { slackUrl } }), 'Slack answered 404: no_team')
  const page = { status: 403, body: '<html><body>Forbidden</body></html>' }
  assert.equal(await why('webhook', page, { settings: { webhookUrl: 'https://example.com/hook' } }), 'Your own webhook answered 403')
  const wecom = { status: 200, body: { errcode: 93000, errmsg: 'invalid webhook url, hint: [1], from ip: 192.0.2.1' } }
  assert.equal(await why('wecom', wecom, { secrets: { wecomKey: '0123-abcd-4567' } }), 'WeCom refused it: invalid webhook url')
})
