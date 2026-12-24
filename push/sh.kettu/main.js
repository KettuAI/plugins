// @ts-check

// Passes the notices the user picks on to push services. Each service is one channel, so the user
// chooses on the plugin's page which kinds of notices go where.

/** @typedef {{ title: string, text: string, kind: string }} Notice */
/** @typedef {{ url: string, method?: string, headers?: Record<string, string>, body?: string }} Request */
/**
 * @typedef {object} Service
 * @property {{ en: string, 'zh-CN': string }} name
 * @property {() => Promise<boolean>} ready
 * @property {(notice: Notice) => Promise<Request>} request
 * @property {(body: string) => string | null} [refused] What the service says went wrong in an answer with status 200.
 */

const CUT = {
  en: '\n\n(cut, open Kettu to read the rest)',
  'zh-CN': '\n\n（内容过长，请在 Kettu 里查看全文）',
}

/** @param {any} error */
const message = (error) => String(error?.message ?? error)
/** @param {string} key */
const secret = async (key) => ((await kettu.call('settings.secret', key)) ?? '').trim()
/** @param {string} key */
const setting = async (key) => String((await kettu.call('settings.get', key)) ?? '').trim()

/** @param {string} char */
function bytesOf(char) {
  const code = /** @type {number} */ (char.codePointAt(0))
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
}

/**
 * Cuts a text to a number of bytes, never inside a character, and says that it was cut.
 * @param {string} text @param {number} max @param {string} [note]
 */
function clip(text, max, note = '…') {
  let used = 0
  for (const char of text) used += bytesOf(char)
  if (used <= max) return text
  let room = max
  for (const char of note) room -= bytesOf(char)
  let out = ''
  for (const char of text) {
    room -= bytesOf(char)
    if (room < 0) break
    out += char
  }
  return out + note
}

/** The first characters of a text. @param {string} text @param {number} max */
function first(text, max) {
  const chars = [...text]
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`
}

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' }

/** @param {string} body */
function parsed(body) {
  try {
    return /** @type {Record<string, any>} */ (JSON.parse(body)) ?? {}
  } catch {
    return {}
  }
}

/**
 * Reads an answer whose `field` holds a code, `good` being the one for success.
 * @param {string} field @param {number} good @param {string} said
 * @returns {(body: string) => string | null}
 */
const coded = (field, good, said) => (body) => {
  const answer = parsed(body)
  if (Number(answer[field]) === good && answer[field] !== undefined) return null
  // WeCom adds a number for its support and the address of this computer.
  return String(answer[said] ?? answer.message ?? (body.slice(0, 160) || 'an empty answer')).split(', hint:')[0]
}

/** What a service says about a request it did not take, when that is short enough to show. @param {string} body */
function reason(body) {
  const answer = parsed(body)
  const said = [answer.message, answer.errmsg, answer.msg, answer.error].find((text) => typeof text === 'string' && text)
  if (said) return String(said).slice(0, 200)
  return body.length <= 200 && !/[<{]/.test(body) ? body.trim() : ''
}

const SECRETS = ['serverchanKey', 'barkKey', 'pushplusToken', 'wecomKey', 'dingtalkToken', 'dingtalkSecret', 'slackUrl', 'webhookSecret']

/** Takes the keys out of a text that is shown: some services repeat them in their answer. @param {string} text */
async function withoutKeys(text) {
  for (const name of SECRETS) {
    const value = await secret(name)
    for (const part of [value, ...value.split(/[/?&=]/)]) if (part.length > 8) text = text.split(part).join('…')
  }
  return text
}

/** A robot's key from its whole address or from the key alone. @param {string} value @param {string} name */
function keyOf(value, name) {
  const match = new RegExp(`[?&]${name}=([^&#\\s]+)`).exec(value)
  const key = match ? match[1] : value
  if (!/^[A-Za-z0-9_-]{8,}$/.test(key)) throw new Error('The webhook address or key does not look right.')
  return key
}

/**
 * Puts the notice into a template, each value written the way its place needs it.
 * @param {string} template @param {Record<string, string>} values @param {(value: string) => string} write
 */
const fill = (template, values, write) =>
  template.replace(/(?:\{\{|%7B%7B)\s*(title|text|kind|secret)\s*(?:\}\}|%7D%7D)/gi, (_all, name) =>
    write(values[String(name).toLowerCase()] ?? ''),
  )

const inJson = (/** @type {string} */ value) => JSON.stringify(value).slice(1, -1)

/** @type {Record<string, Service>} */
const SERVICES = {
  serverchan: {
    name: { en: 'ServerChan', 'zh-CN': 'Server酱' },
    ready: async () => (await secret('serverchanKey')) !== '',
    refused: coded('code', 0, 'message'),
    async request({ title, text }) {
      const key = await secret('serverchanKey')
      const third = /^sctp(\d+)t[A-Za-z0-9]+$/.exec(key)
      if (!third && !/^[A-Za-z0-9]{10,}$/.test(key)) throw new Error('The SendKey does not look right.')
      return {
        url: third
          ? `https://${third[1]}.push.ft07.com/send/${key}.send`
          : `https://sctapi.ftqq.com/${key}.send`,
        headers: JSON_TYPE,
        // The service takes a title of one line and 32 characters.
        body: JSON.stringify({ title: first(title.replace(/\s+/g, ' '), 32), desp: text || title }),
      }
    },
  },
  bark: {
    name: { en: 'Bark', 'zh-CN': 'Bark' },
    ready: async () => (await secret('barkKey')) !== '',
    refused: coded('code', 200, 'message'),
    async request({ title, text }) {
      const server = (await setting('barkServer')).replace(/\/+$/, '') || 'https://api.day.app'
      return {
        url: `${server}/push`,
        headers: JSON_TYPE,
        // Apple refuses a push of more than 4 KB in all.
        body: JSON.stringify({
          device_key: await secret('barkKey'),
          title: clip(title, 300),
          body: clip(text || title, 2500),
          group: 'Kettu',
        }),
      }
    },
  },
  pushplus: {
    name: { en: 'PushPlus', 'zh-CN': 'PushPlus 推送加' },
    ready: async () => (await secret('pushplusToken')) !== '',
    refused: coded('code', 200, 'msg'),
    async request({ title, text }) {
      return {
        url: 'https://www.pushplus.plus/send',
        headers: JSON_TYPE,
        body: JSON.stringify({
          token: await secret('pushplusToken'),
          title: clip(title, 280),
          content: clip(text || title, 18000),
          template: 'markdown',
        }),
      }
    },
  },
  wecom: {
    name: { en: 'WeCom', 'zh-CN': '企业微信' },
    ready: async () => (await secret('wecomKey')) !== '',
    refused: coded('errcode', 0, 'errmsg'),
    async request({ title, text }) {
      const key = keyOf(await secret('wecomKey'), 'key')
      return {
        url: `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${key}`,
        headers: JSON_TYPE,
        body: JSON.stringify({
          msgtype: 'markdown',
          markdown: { content: `**${clip(title, 300)}**${text ? `\n${clip(text, 3600, await cutNote())}` : ''}` },
        }),
      }
    },
  },
  dingtalk: {
    name: { en: 'DingTalk', 'zh-CN': '钉钉' },
    ready: async () => (await secret('dingtalkToken')) !== '',
    refused: coded('errcode', 0, 'errmsg'),
    async request({ title, text }) {
      const token = keyOf(await secret('dingtalkToken'), 'access_token')
      const signing = await secret('dingtalkSecret')
      let url = `https://oapi.dingtalk.com/robot/send?access_token=${token}`
      if (signing) {
        const timestamp = Date.now()
        const { base64 } = await kettu.call('crypto.hmacSha256', { key: signing, data: `${timestamp}\n${signing}` })
        url += `&timestamp=${timestamp}&sign=${encodeURIComponent(base64)}`
      }
      const head = clip(title, 300)
      return {
        url,
        headers: JSON_TYPE,
        body: JSON.stringify({
          msgtype: 'markdown',
          markdown: { title: head, text: `### ${head}${text ? `\n\n${clip(text, 16000, await cutNote())}` : ''}` },
        }),
      }
    },
  },
  slack: {
    name: { en: 'Slack', 'zh-CN': 'Slack' },
    ready: async () => (await secret('slackUrl')) !== '',
    refused: (body) => (body.trim() === 'ok' ? null : body.slice(0, 160) || 'an empty answer'),
    async request({ title, text }) {
      const url = await secret('slackUrl')
      if (!/^https:\/\/hooks\.slack\.com\/[A-Za-z0-9/_-]+$/.test(url)) {
        throw new Error('The address must start with https://hooks.slack.com/.')
      }
      const plain = (/** @type {string} */ value) =>
        value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      return {
        url,
        headers: JSON_TYPE,
        body: JSON.stringify({ text: `*${plain(clip(title, 300))}*${text ? `\n${plain(clip(text, 30000, await cutNote()))}` : ''}` }),
      }
    },
  },
  webhook: {
    name: { en: 'Your own webhook', 'zh-CN': '自定义 Webhook' },
    ready: async () => (await setting('webhookUrl')) !== '',
    async request(notice) {
      const key = await secret('webhookSecret')
      const format = await setting('webhookFormat')
      const template = await setting('webhookBody')
      const values = { ...notice, secret: key }
      const url = fill(await setting('webhookUrl'), values, encodeURIComponent)
      /** @type {Record<string, string>} */
      const headers = (await kettu.call('settings.get', 'webhookBearer')) && key ? { authorization: `Bearer ${key}` } : {}
      if (format === 'get') return { url, method: 'GET', headers }
      if (format === 'form') {
        const body = template
          ? fill(template, values, encodeURIComponent)
          : Object.entries(notice).map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')
        return { url, headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body }
      }
      if (format === 'text') {
        const body = template ? fill(template, values, (value) => value) : `${notice.title}\n${notice.text}`.trim()
        return { url, headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' }, body }
      }
      const body = template ? fill(template, values, inJson) : JSON.stringify(notice)
      try {
        JSON.parse(body)
      } catch {
        throw new Error('The body in the settings is not valid JSON.')
      }
      return { url, headers: { ...headers, ...JSON_TYPE }, body }
    },
  },
}

async function cutNote() {
  return (await kettu.call('app.locale')) === 'zh-CN' ? CUT['zh-CN'] : CUT.en
}

const wait = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(() => resolve(null), ms))

/**
 * Sends one notice. A service that is busy or does not answer is asked once more. Errors name the
 * service and never its address, which holds the key.
 * @param {string} id @param {Notice} notice
 */
async function send(id, notice) {
  const service = SERVICES[id]
  if (!service) throw new Error(`No channel ${id}`)
  if (!(await service.ready())) throw new Error(`${service.name.en} is not set up yet. Add its key in the plugin's settings.`)
  const { url, method = 'POST', headers, body } = await service.request(notice)
  for (let attempt = 0; ; attempt++) {
    /** @type {string} */
    let problem
    try {
      const answer = await kettu.call('network.fetch', url, { method, headers, ...(body === undefined ? {} : { body }) })
      if (answer.status >= 200 && answer.status < 300) {
        const refused = service.refused?.(answer.body) ?? null
        if (refused === null) return
        throw new Error(`${service.name.en} refused it: ${refused}`)
      }
      const said = reason(answer.body)
      problem = `${service.name.en} answered ${answer.status}${said ? `: ${said}` : ''}`
      if (answer.status !== 429 && answer.status < 500) throw new Error(problem)
    } catch (error) {
      problem = await withoutKeys(message(error).split(url).join(service.name.en))
      if (problem.startsWith(service.name.en)) throw new Error(problem)
      problem = `${service.name.en} could not be reached: ${problem}`
    }
    if (attempt > 0) throw new Error(await withoutKeys(problem))
    await wait(2000)
  }
}

kettu.on('channel.notice', async ({ channel, kind, title, text, fullText }) => {
  try {
    await send(channel, { title, text: fullText ?? text ?? '', kind })
    await kettu.call('status.set', null)
  } catch (error) {
    await kettu.call('status.set', message(error).slice(0, 120))
    throw error
  }
})

kettu.on('view.data', async ({ locale }) => {
  const zh = locale === 'zh-CN'
  const rows = []
  for (const [id, service] of Object.entries(SERVICES)) {
    const ready = await service.ready()
    rows.push({
      id,
      title: zh ? service.name['zh-CN'] : service.name.en,
      icon: /** @type {const} */ ('bell'),
      badges: [
        ready
          ? { text: zh ? '已设置' : 'Set up', tone: /** @type {const} */ ('success') }
          : { text: zh ? '未设置' : 'Not set up', tone: /** @type {const} */ ('neutral') },
      ],
      actions: ready ? [{ id: 'test', label: zh ? '发送测试通知' : 'Send a test' }] : [],
    })
  }
  return { rows }
})

kettu.on('view.action', async ({ action, row, locale }) => {
  if (action !== 'test' || !row) return { error: `No action ${action}` }
  const zh = locale === 'zh-CN'
  try {
    await send(row, {
      title: zh ? 'Kettu 测试通知' : 'Kettu test notice',
      text: zh ? '看到这条，说明 Kettu 的通知能送到这里。' : 'If you read this, notices from Kettu reach you here.',
      kind: 'test',
    })
  } catch (error) {
    return { error: message(error) }
  }
  return { notice: zh ? '已发送' : 'Sent' }
})
