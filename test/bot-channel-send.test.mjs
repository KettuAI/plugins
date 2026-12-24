// Messages a Bot sends of its own, which answer nobody: every channel plugin against a made-up
// server. No real account was used.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadPlugin } from '../test-support/harness.mjs'

const ref = { id: 'c1', botId: 'bot-1', botName: 'Dev', botHandle: 'dev' }
const BRIDGE = 'http://127.0.0.1:8787'
const REPO = 'KettuAI/Kettu'

const CHANNELS = {
  telegram: {
    plugin: 'telegram-bot',
    credentials: { botToken: 'tok-a' },
    chat: { chatId: '-1001', threadId: '-1001:40', isDirect: false },
    isMessage: (req) => /\/sendMessage$/.test(req.url),
    good: { body: { ok: true, result: { message_id: 51 } } },
    messageId: '51',
    refused: { status: 403, body: { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' } },
    reason: /bot was blocked by the user/,
    limited: (seconds) => ({
      status: 429,
      body: { ok: false, error_code: 429, description: `Too Many Requests: retry after ${seconds}`, parameters: { retry_after: seconds } },
    }),
    check(req) {
      assert.equal(req.url, 'https://api.telegram.org/bottok-a/sendMessage')
      assert.equal(req.body.chat_id, '-1001')
      assert.equal(req.body.message_thread_id, 40)
      assert.equal(req.body.reply_parameters, undefined)
      assert.equal(req.body.text, 'Nightly check\nAll green.\n\nRoutine')
    },
  },
  discord: {
    plugin: 'discord-bot',
    credentials: { botToken: 'dc-a' },
    chat: { chatId: 'chan-1', threadId: 'thread-9', isDirect: false },
    isMessage: (req) => /\/messages$/.test(req.url),
    good: { body: { id: 'm-1' } },
    messageId: 'm-1',
    refused: { status: 403, body: { message: 'Missing Access', code: 50001 } },
    reason: /Missing Access/,
    limited: (seconds) => ({ status: 429, body: { message: 'You are being rate limited.', retry_after: seconds } }),
    check(req) {
      assert.equal(req.url, 'https://discord.com/api/v10/channels/thread-9/messages')
      assert.equal(req.headers.authorization, 'Bot dc-a')
      assert.deepEqual(req.body, {
        content: '**Nightly check**\nAll green.\n\n*Routine*',
        allowed_mentions: { parse: [], replied_user: false },
      })
    },
  },
  feishu: {
    plugin: 'feishu-bot',
    credentials: { appId: 'cli_dev', appSecret: 's', domain: 'feishu' },
    chat: { chatId: 'oc_group', threadId: null, isDirect: false },
    isMessage: (req) => req.url.includes('/im/v1/messages'),
    other: () => ({ body: { code: 0, tenant_access_token: 't-dev', expire: 7200 } }),
    good: { body: { code: 0, msg: 'success', data: { message_id: 'om_1' } } },
    messageId: 'om_1',
    refused: { status: 400, body: { code: 230002, msg: 'The bot can not be outside the group.' } },
    reason: /230002.*The bot can not be outside the group/,
    limited: (seconds) => ({
      status: 429,
      headers: { 'x-ogw-ratelimit-reset': String(seconds) },
      body: { code: 99991400, msg: 'request trigger frequency limit' },
    }),
    check(req) {
      assert.equal(req.url, 'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id')
      assert.equal(req.headers.authorization, 'Bearer t-dev')
      assert.equal(req.body.receive_id, 'oc_group')
      assert.equal(req.body.msg_type, 'interactive')
      const card = JSON.parse(req.body.content)
      assert.equal(card.header.title.content, 'Nightly check')
      assert.deepEqual(card.body.elements.map((element) => element.content), ['All green.', '*Routine*'])
    },
  },
  github: {
    plugin: 'github-bot',
    credentials: { token: 'ghp-ok', repos: REPO },
    chat: { chatId: REPO, threadId: `${REPO}#42`, isDirect: false },
    isMessage: (req) => /\/comments$/.test(req.url),
    good: { status: 201, body: { id: 888 } },
    messageId: 'comment:888',
    refused: { status: 403, body: { message: 'Resource not accessible by personal access token' } },
    reason: /Resource not accessible by personal access token/,
    limited: (seconds) => ({ status: 429, headers: { 'retry-after': String(seconds) }, body: { message: 'slow down' } }),
    check(req) {
      assert.equal(req.url, `https://api.github.com/repos/${REPO}/issues/42/comments`)
      assert.equal(req.headers.authorization, 'Bearer ghp-ok')
      assert.equal(req.body.body, '**Nightly check**\n\nAll green.\n\n_Routine_\n\n<!-- kettu-bot-reply -->')
    },
  },
  custom: {
    plugin: 'custom-bridge',
    credentials: { endpoint: BRIDGE, token: 'secret', mode: 'ws' },
    chat: { chatId: 'IT', threadId: 'T-18', isDirect: false },
    isMessage: (req) => req.url === `${BRIDGE}/send`,
    other: () => ({ body: { id: 'acme', send: true, files: true } }),
    good: { body: { messageId: 'b-1' } },
    messageId: 'b-1',
    refused: { status: 502, body: { error: 'Acme Chat is down' } },
    reason: /^Acme Chat is down$/,
    limited: (seconds) => ({ status: 429, headers: { 'retry-after': String(seconds) }, body: { error: 'slow down' } }),
    check(req) {
      assert.equal(req.headers.authorization, 'Bearer secret')
      assert.deepEqual(req.body, {
        type: 'send',
        connection: 'c1',
        botId: 'bot-1',
        chatId: 'IT',
        threadId: 'T-18',
        isDirect: false,
        botName: 'Dev',
        botHandle: 'dev',
        title: 'Nightly check',
        body: 'All green.',
        meta: 'Routine',
      })
    },
  },
}

/** A plugin whose server gives `answers` to the messages in turn, and the last of them from then on. */
function open(channel, answers, options = {}) {
  const spec = { ...CHANNELS[channel], ...options }
  const queue = [...answers]
  const plugin = loadPlugin(spec.plugin, {
    roles: true,
    credentials: { c1: spec.credentials },
    fetch: (req) => {
      if (!spec.isMessage(req)) return spec.other?.(req) ?? { status: 404, body: {} }
      return queue.length > 1 ? queue.shift() : queue[0]
    },
  })
  return {
    plugin,
    messages: () => plugin.requests.filter(spec.isMessage),
    send: (fields = {}) =>
      plugin.hook('botChannel.send', {
        channel,
        connection: 'c1',
        botId: 'bot-1',
        botName: 'Dev',
        botHandle: 'dev',
        ...spec.chat,
        payload: { title: 'Nightly check', body: 'All green.', meta: 'Routine' },
        ...fields,
      }),
  }
}

/** Lets a hook that waits for a timer go on. */
async function after(plugin, pending, ms) {
  await new Promise((resolve) => setImmediate(resolve))
  await plugin.advance(ms)
  return pending
}

for (const [channel, spec] of Object.entries(CHANNELS)) {
  test(`${spec.plugin}: a message of the Bot's own goes to its chat and gives its id`, async () => {
    const { plugin, messages, send } = open(channel, [spec.good])
    assert.deepEqual(await send(), { ok: true, messageId: spec.messageId })
    assert.equal(messages().length, 1)
    spec.check(messages()[0])
    assert.equal(await plugin.hook('botChannel.send', { channel: 'other', chatId: 'x', payload: { body: 'x' } }), undefined)
  })

  test(`${spec.plugin}: a message it refuses comes back with its reason and is not sent again`, async () => {
    const { messages, send } = open(channel, [spec.refused])
    const result = await send()
    assert.equal(result.ok, false)
    assert.match(result.error, spec.reason)
    assert.equal(result.code, undefined)
    // Feishu gets a card it refuses once more as plain text.
    assert.equal(messages().length, channel === 'feishu' ? 2 : 1)
  })

  test(`${spec.plugin}: a short rate limit is waited out once, a long one is told`, async () => {
    const short = open(channel, [spec.limited(2), spec.good])
    assert.deepEqual(await after(short.plugin, short.send(), 2_500), { ok: true, messageId: spec.messageId })
    assert.equal(short.messages().length, 2)

    const twice = open(channel, [spec.limited(2)])
    const still = await after(twice.plugin, twice.send(), 2_500)
    assert.deepEqual([still.ok, still.code, twice.messages().length], [false, 'rate_limited', 2])

    const long = open(channel, [spec.limited(120), spec.good])
    const result = await long.send()
    assert.deepEqual([result.ok, result.code, long.messages().length], [false, 'rate_limited', 1])
  })

  test(`${spec.plugin}: a connection that fails is no success and is not tried again`, async () => {
    let tries = 0
    const { send } = open(channel, [], {
      isMessage: (req) => {
        if (!spec.isMessage(req)) return false
        tries++
        throw new Error('connect ECONNREFUSED')
      },
    })
    const result = await send()
    assert.equal(result.ok, false)
    assert.match(result.error, /ECONNREFUSED/)
    assert.equal(tries, 1)
  })
}

test('telegram-bot, discord-bot: the token never shows in the reason', async () => {
  for (const [channel, token] of [['telegram', 'tok-a'], ['discord', 'dc-a']]) {
    const spec = CHANNELS[channel]
    const { send } = open(channel, [], {
      isMessage: (req) => {
        if (spec.isMessage(req)) throw new Error(`could not reach ${token}`)
        return false
      },
    })
    const result = await send()
    assert.ok(!result.error.includes(token), result.error)
  }
})

test('feishu-bot: a thread gets the message as a reply to one heard there, an unknown one in the chat', async () => {
  const { plugin, messages, send } = open('feishu', [CHANNELS.feishu.good])
  plugin.storage.set('threads:c1', { omt_1: 'om_heard' })
  await send({ threadId: 'omt_1' })
  await send({ threadId: 'omt_2' })
  const [known, unknown] = messages()
  assert.match(known.url, /\/im\/v1\/messages\/om_heard\/reply$/)
  assert.equal(known.body.reply_in_thread, true)
  assert.match(unknown.url, /receive_id_type=chat_id$/)
})

test('github-bot: a message needs an issue of its repository, and a token', async () => {
  const { messages, send } = open('github', [CHANNELS.github.good])
  for (const threadId of [null, 'KettuAI/other#3']) {
    const result = await send({ threadId })
    assert.deepEqual([result.ok, result.code], [false, 'unsupported'])
    assert.match(result.error, /issue or pull request/)
  }
  assert.equal(messages().length, 0)

  const cloud = open('github', [CHANNELS.github.good], { credentials: { repos: REPO } })
  const result = await cloud.send()
  assert.deepEqual([result.ok, result.code], [false, 'unsupported'])
  assert.match(result.error, /GitHub token/)
})

test('custom-bridge: a bridge that does not take messages of its own, or says one failed, is believed', async () => {
  const old = open('custom', [CHANNELS.custom.good], { other: () => ({ body: { id: 'acme' } }) })
  const result = await old.send()
  assert.deepEqual([result.ok, result.code, old.messages().length], [false, 'unsupported', 0])

  const refusing = open('custom', [{ body: { ok: false, error: 'No such room' } }])
  assert.deepEqual(await refusing.send(), { ok: false, error: 'No such room' })
})

test("a message of the Bot's own brings its files, and one line names those that were refused", async () => {
  const file = { name: 'report.pdf', mimeType: 'application/pdf', kind: 'file', bytes: Buffer.from('%PDF-1.7') }
  for (const channel of ['telegram', 'discord', 'feishu', 'custom']) {
    const spec = CHANNELS[channel]
    let refuse = false
    const { plugin, send } = open(channel, [spec.good], {
      isMessage: (req) => !req.upload && spec.isMessage(req),
      other: (req) => {
        if (!req.upload) return spec.other?.(req)
        if (refuse) return { status: 413, body: { ok: false, error_code: 413, description: 'too large' } }
        return { body: { ok: true, code: 0, result: {}, data: { file_key: 'file_1' } } }
      },
    })
    const sendFile = () => plugin.lend([file], (files) => send({ payload: { body: 'Here.', files } }))
    assert.equal((await sendFile()).ok, true, channel)
    assert.equal(plugin.requests.filter((req) => req.upload).length, 1, channel)
    const before = plugin.requests.length
    refuse = true
    assert.equal((await sendFile()).ok, true, `${channel}: the text is there`)
    assert.match(JSON.stringify(plugin.requests.slice(before).at(-1).body), /Could not be sent: report\.pdf/, channel)
  }
})
