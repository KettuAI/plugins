// @ts-check

// Reads the public status pages of services that developers and their agents depend on. Only the
// request itself is sent. All of them answer at /api/v2/summary.json, in two ways: some name the
// open incidents there, the others only say that something is wrong, and what it is has to be read
// from /api/v2/incidents.json.

/** @typedef {import('../../types/index.d.ts').PageBlock} PageBlock */
/** @typedef {import('../../types/index.d.ts').SlotItem} SlotItem */
/** @typedef {import('../../types/index.d.ts').ViewRow} ViewRow */
/** @typedef {import('../../types/index.d.ts').UiTone} Tone */
/** @typedef {'ok' | 'maintenance' | 'minor' | 'major' | 'critical'} Level From good to bad. */
/** @typedef {{ id: string, name: string, host: string, group: 'ai' | 'dev', also?: string[], only?: RegExp }} Service */
/** @typedef {{ state: string, text: string, at: number }} Update */
/**
 * @typedef {object} Incident
 * @property {string} id
 * @property {string} title
 * @property {Level} level
 * @property {string} state
 * @property {number} at When it began, or when the maintenance is planned; 0 when the page does not say.
 * @property {number} until When it ended, or when the maintenance is to end; 0 when not known.
 * @property {Update[]} updates The latest first.
 */
/**
 * @typedef {object} State What a status page said.
 * @property {number} at
 * @property {Level} level
 * @property {{ name: string, level: Level }[]} parts
 * @property {Incident[]} incidents The open ones.
 * @property {Incident[]} planned Maintenance that runs or is to come.
 */
/**
 * @typedef {object} Told What the user was last told of a service.
 * @property {Level} level
 * @property {number} began When it was noticed.
 * @property {number} since When the trouble began.
 * @property {number} ended 0 while it lasts.
 * @property {number} seen
 * @property {boolean} quiet It came back right after its end and nothing was said yet.
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** How old an answer may be before it is asked for again, for a service that is followed and for any other. */
const FRESH = 55_000
const FRESH_OTHERS = 5 * MINUTE
/** Trouble that was read longer ago than this may be over, so it no longer shows as trouble now. */
const STALE = 30 * MINUTE
const AT_ONCE = 6
const MOST_TEXT = 2_000_000

/** @type {Service[]} */
const SERVICES = [
  { id: 'claude', name: 'Claude', host: 'status.claude.com', group: 'ai', also: ['anthropic'] },
  { id: 'openai', name: 'OpenAI', host: 'status.openai.com', group: 'ai', also: ['chatgpt', 'codex', 'gpt'] },
  { id: 'kimi', name: 'Kimi', host: 'status.moonshot.cn', group: 'ai', also: ['moonshot'] },
  { id: 'mistral', name: 'Mistral', host: 'status.mistral.ai', group: 'ai' },
  { id: 'groq', name: 'Groq', host: 'groqstatus.com', group: 'ai' },
  { id: 'cohere', name: 'Cohere', host: 'status.cohere.com', group: 'ai' },
  { id: 'factory', name: 'Factory', host: 'status.factory.ai', group: 'ai', also: ['droid'] },
  { id: 'amp', name: 'Amp', host: 'ampcodestatus.com', group: 'ai', also: ['ampcode'] },
  { id: 'github', name: 'GitHub', host: 'www.githubstatus.com', group: 'dev', also: ['copilot', 'ghcr'] },
  { id: 'npm', name: 'npm', host: 'status.npmjs.org', group: 'dev', also: ['npmjs'] },
  // The page is that of everything around Python, of which only the package index matters here.
  { id: 'pypi', name: 'PyPI', host: 'status.python.org', group: 'dev', also: ['pip', 'pythonhosted'], only: /^(?:pypi\.org|files\.pythonhosted\.org)\b/ },
  { id: 'crates', name: 'crates.io', host: 'status.crates.io', group: 'dev', also: ['crates', 'cargo'] },
  { id: 'docker', name: 'Docker', host: 'www.dockerstatus.com', group: 'dev', also: ['dockerhub'] },
  { id: 'vercel', name: 'Vercel', host: 'www.vercel-status.com', group: 'dev' },
  { id: 'netlify', name: 'Netlify', host: 'www.netlifystatus.com', group: 'dev' },
  { id: 'supabase', name: 'Supabase', host: 'status.supabase.com', group: 'dev' },
  { id: 'sentry', name: 'Sentry', host: 'status.sentry.io', group: 'dev' },
  { id: 'linear', name: 'Linear', host: 'linearstatus.com', group: 'dev' },
]
const FOLLOWED = ['claude', 'openai', 'github']

/** @type {Level[]} */
const LEVELS = ['ok', 'maintenance', 'minor', 'major', 'critical']
const rank = (/** @type {Level} */ level) => LEVELS.indexOf(level)
const isTrouble = (/** @type {Level} */ level) => rank(level) >= rank('minor')
/** @type {Record<string, Level>} */
const OF_PAGE = { none: 'ok', maintenance: 'maintenance', minor: 'minor', major: 'major', critical: 'critical' }
/** @type {Record<string, Level>} */
const OF_PART = {
  operational: 'ok',
  under_maintenance: 'maintenance',
  degraded_performance: 'minor',
  partial_outage: 'major',
  major_outage: 'critical',
}
/** @type {Record<Level, Tone>} */
const TONES = { ok: 'success', maintenance: 'info', minor: 'warning', major: 'danger', critical: 'danger' }
const OVER = new Set(['resolved', 'postmortem', 'completed'])

/** @type {Record<'en' | 'zh-CN', Record<string, string>>} */
const TEXT = {
  en: {
    ok: 'Working',
    maintenance: 'Maintenance',
    minor: 'Minor problem',
    major: 'Serious problem',
    critical: 'Outage',
    part_minor: 'Slow or failing at times',
    part_major: 'Partly down',
    part_critical: 'Down',
    investigating: 'Investigating',
    identified: 'Cause found',
    monitoring: 'Fixed, being watched',
    resolved: 'Resolved',
    postmortem: 'Report published',
    scheduled: 'Planned',
    in_progress: 'Running',
    verifying: 'Being checked',
    completed: 'Done',
    fine: 'Everything you follow works',
    none: 'You follow no service',
    noneText: 'Open a service and follow it: you are then told when it has a problem.',
    following: 'Following',
    ai: 'AI services',
    dev: 'Development',
    details: 'Details',
    updates: 'All updates',
    follow: 'Follow',
    unfollow: 'Stop following',
    followed: 'You will be told when {name} has a problem.',
    unfollowed: 'You no longer follow {name}.',
    checking: 'Checking…',
    unread: 'Could not be read',
    unreadAll: 'The status pages cannot be reached',
    unreadText: 'This computer may be offline. What was read before shows below.',
    old: 'Last read {time}',
    planned: 'Maintenance: {title}',
    plannedAt: 'Maintenance {time}: {title}',
    about: 'From the public status pages. A page often names a problem only minutes after it began. The services you follow are checked every five minutes.',
    page: 'Status page: [{host}](https://{host})',
    readAt: 'Read {time}',
    affected: 'Affected',
    parts: 'Working parts',
    plannedTitle: 'Planned maintenance',
    recent: 'Recent incidents',
    noRecent: 'No incidents',
    reading: 'Reading the recent incidents…',
    unreadRecent: 'The recent incidents could not be read.',
    noDetail: 'The status page does not say more yet.',
    gone: 'This incident is no longer on the status page',
    began: 'Began',
    ended: 'Ended',
    lasted: 'Lasted',
    impact: 'Impact',
    state: 'State',
    several: 'problems',
    more: '{names} and {count} more',
    works: '{name} works again',
    lastedFor: 'The problem lasted {time}.',
    worse: '{name}, now worse: {title}',
    minutes: '{count} min',
    hours: '{count} h',
    hoursMinutes: '{hours} h {minutes} min',
    days: '{count} d',
  },
  'zh-CN': {
    ok: '正常',
    maintenance: '维护中',
    minor: '小范围异常',
    major: '严重异常',
    critical: '故障',
    part_minor: '变慢或偶尔失败',
    part_major: '部分不可用',
    part_critical: '不可用',
    investigating: '排查中',
    identified: '已找到原因',
    monitoring: '已修复，观察中',
    resolved: '已解决',
    postmortem: '已发布报告',
    scheduled: '计划中',
    in_progress: '进行中',
    verifying: '验证中',
    completed: '已完成',
    fine: '你关注的服务都正常',
    none: '还没有关注任何服务',
    noneText: '打开一个服务并点击「关注」，它出现异常时就会提醒你。',
    following: '已关注',
    ai: 'AI 服务',
    dev: '开发服务',
    details: '详情',
    updates: '全部进展',
    follow: '关注',
    unfollow: '取消关注',
    followed: '{name} 出现异常时会提醒你。',
    unfollowed: '已取消关注 {name}。',
    checking: '正在检查…',
    unread: '读取失败',
    unreadAll: '无法连接各家的状态页',
    unreadText: '这台电脑可能没有联网。下面是之前读取的内容。',
    old: '上次读取：{time}',
    planned: '计划维护：{title}',
    plannedAt: '{time} 维护：{title}',
    about: '内容来自各家公开的状态页，通常要在问题发生几分钟后才会更新。你关注的服务每 5 分钟检查一次。',
    page: '状态页：[{host}](https://{host})',
    readAt: '读取于 {time}',
    affected: '受影响',
    parts: '正常的部分',
    plannedTitle: '计划维护',
    recent: '最近的事件',
    noRecent: '没有事件',
    reading: '正在读取最近的事件…',
    unreadRecent: '最近的事件读取失败。',
    noDetail: '状态页还没有给出更多说明。',
    gone: '状态页上已经没有这个事件',
    began: '开始',
    ended: '结束',
    lasted: '持续',
    impact: '影响',
    state: '进展',
    several: '异常',
    more: '{names} 等 {count} 个服务',
    works: '{name} 已恢复正常',
    lastedFor: '异常持续了 {time}。',
    worse: '{name} 情况变严重：{title}',
    minutes: '{count} 分钟',
    hours: '{count} 小时',
    hoursMinutes: '{hours} 小时 {minutes} 分钟',
    days: '{count} 天',
  },
}

/** @typedef {(key: string, values?: Record<string, string | number>) => string} Say */
/** @param {string} locale @returns {Say} */
const words = (locale) => {
  const table = locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en
  return (key, values = {}) => (table[key] ?? key).replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))
}
const isChinese = (/** @type {string} */ locale) => locale === 'zh-CN'
const colonOf = (/** @type {string} */ locale) => (isChinese(locale) ? '：' : ': ')

const clip = (/** @type {string} */ text, /** @type {number} */ most) => {
  const characters = [...text]
  return characters.length > most ? `${characters.slice(0, most - 1).join('').trimEnd()}…` : text
}
const pad = (/** @type {number} */ value) => String(value).padStart(2, '0')
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A time of this computer; the day is left out for today. @param {number} at @param {string} locale */
function clock(at, locale) {
  const date = new Date(at)
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (date.toDateString() === new Date(Date.now()).toDateString()) return time
  return isChinese(locale) ? `${date.getMonth() + 1}月${date.getDate()}日 ${time}` : `${MONTHS[date.getMonth()]} ${date.getDate()}, ${time}`
}

/** @param {number} ms @param {Say} say */
function span(ms, say) {
  const minutes = Math.max(1, Math.round(ms / MINUTE))
  if (minutes < 60) return say('minutes', { count: minutes })
  if (minutes >= 48 * 60) return say('days', { count: Math.round(minutes / 60 / 24) })
  const hours = Math.floor(minutes / 60)
  return minutes % 60 === 0 ? say('hours', { count: hours }) : say('hoursMinutes', { hours, minutes: minutes % 60 })
}

// What a page answers is not ours: every field is taken only as the kind it should be.

/** @param {unknown} value @returns {Record<string, any>[]} */
const records = (value) => (Array.isArray(value) ? value.filter((one) => one !== null && typeof one === 'object') : [])
/** @param {unknown} value @param {number} most */
const line = (value, most) => (typeof value === 'string' ? clip(value.replace(/\s+/g, ' ').trim(), most) : '')
const time = (/** @type {unknown} */ value) => (typeof value === 'string' && Date.parse(value)) || 0
/** Some pages write their updates with a few HTML tags. @param {unknown} value */
const prose = (value) =>
  typeof value === 'string'
    ? clip(
        value
          .replace(/<br\s*\/?>|<\/(?:p|li|div)>/gi, '\n')
          .replace(/<\/?[a-z][^<>]{0,300}>/gi, '')
          .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
          .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(),
        2000,
      )
    : ''
/** The same as one line, for the places that draw no Markdown. @param {string} text @param {number} most */
const plain = (text, most) => clip(text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '').replace(/^\s*(?:[-*]|#+)\s+/gm, '').replace(/\s+/g, ' ').trim(), most)

/** @param {Record<string, any>} given @returns {Incident} */
function incidentOf(given) {
  const updates = records(given.incident_updates).map((update) => ({
    state: line(update.status, 40),
    text: prose(update.body),
    at: time(update.display_at) || time(update.created_at),
  }))
  return {
    id: line(given.id, 100),
    title: line(given.name, 200),
    level: OF_PAGE[given.impact] ?? 'minor',
    state: line(given.status, 40),
    at: time(given.scheduled_for) || time(given.started_at) || time(given.created_at),
    until: time(given.scheduled_until) || time(given.resolved_at),
    updates: updates.sort((a, b) => b.at - a.at).slice(0, 30),
  }
}

/** Maintenance worth naming: pages keep some that was never closed. @param {Record<string, any>} given @returns {Incident[]} */
function plannedOf(given) {
  const planned = incidentOf(given)
  const now = Date.now()
  if (OVER.has(planned.state)) return []
  // The pages that leave out when it is planned say so in the text.
  if (!time(given.scheduled_for)) {
    return now - (time(given.updated_at) || planned.at) < 14 * DAY ? [{ ...planned, at: 0, until: 0 }] : []
  }
  const over = planned.until ? planned.until + 6 * HOUR < now : planned.at + DAY < now
  return over || planned.at > now + 30 * DAY ? [] : [planned]
}

/** @param {Service} service @param {Record<string, any>} given */
const concerns = ({ only }, given) => !only || records(given.components).some(({ name }) => typeof name === 'string' && only.test(name))

/** @param {Service} service @param {Record<string, any>} summary @param {Record<string, any>[]} open @returns {State} */
function stateOf(service, summary, open) {
  const components = records(summary.components)
  const groups = new Map(components.filter(({ group }) => group === true).map(({ id, name }) => [id, line(name, 60)]))
  // Some pages leave out the groups, so that the same region is there once for each of them, and
  // some have a part that is only a line of text.
  /** @type {Map<string, { name: string, level: Level }>} */
  const parts = new Map()
  for (const { group, name, status, group_id: of } of components.slice(0, 1000)) {
    const own = line(name, 100)
    if (group === true || !own || /^visit\s/i.test(own) || (service.only && !service.only.test(own))) continue
    const over = service.only ? '' : groups.get(of) ?? ''
    const full = over && !own.startsWith(over) ? `${over} · ${own}` : own
    const level = OF_PART[status] ?? 'minor'
    const same = parts.get(full)
    if (!same || rank(level) > rank(same.level)) parts.set(full, { name: full, level })
  }
  const incidents = open.filter((given) => concerns(service, given)).map(incidentOf).slice(0, 10)
  const worst = [...parts.values(), ...incidents].reduce((level, one) => (rank(one.level) > rank(level) ? one.level : level), /** @type {Level} */ ('ok'))
  return {
    at: Date.now(),
    level: service.only ? worst : OF_PAGE[summary.status?.indicator] ?? worst,
    parts: [...parts.values()],
    incidents: incidents.sort((a, b) => rank(b.level) - rank(a.level) || b.at - a.at),
    planned: records(summary.scheduled_maintenances).filter((given) => concerns(service, given)).flatMap(plannedOf).sort((a, b) => a.at - b.at).slice(0, 10),
  }
}

/** Some lists of past incidents are larger than one answer may be, so all are read in parts. @param {string} url @returns {Promise<Record<string, any>>} */
async function read(url) {
  const last = Date.now() + 30_000
  const { status, handle } = await kettu.call('network.open', url, { headers: { accept: 'application/json' }, timeoutMs: 20_000 })
  let text = ''
  for (;;) {
    const { data, done } = await kettu.call('network.read', handle)
    text += data
    if (done) break
    if (text.length > MOST_TEXT || Date.now() > last) {
      await kettu.call('network.close', handle)
      throw new Error('The answer is too long or too slow')
    }
  }
  if (status !== 200) throw new Error(`The status page answered ${status}`)
  const answer = JSON.parse(text)
  if (answer === null || typeof answer !== 'object') throw new Error('The answer is not that of a status page')
  return answer
}

/** @param {Service} service @returns {Promise<State>} */
async function ask(service) {
  const summary = await read(`https://${service.host}/api/v2/summary.json`)
  if (typeof summary.status?.indicator !== 'string') throw new Error('The answer is not that of a status page')
  if (Array.isArray(summary.incidents)) return stateOf(service, summary, records(summary.incidents))
  if (stateOf(service, summary, []).level === 'ok') return stateOf(service, summary, [])
  /** @type {Record<string, any>[]} */
  let open = []
  try {
    const all = records((await read(`https://${service.host}/api/v2/incidents.json`)).incidents)
    open = all.filter(({ status, impact }) => !OVER.has(status) && impact !== 'maintenance')
  } catch (error) {
    // That it has trouble is known without them.
    console.warn(`${service.name}: ${/** @type {any} */ (error)?.message ?? error}`)
  }
  return stateOf(service, summary, open)
}

/** @type {Map<string, State>} */
const states = new Map()
/** When each was last asked, whether or not it answered. @type {Map<string, number>} */
const tried = new Map()
/** @type {Set<string>} */
const failed = new Set()
/** @type {Map<string, Promise<void>>} */
const asking = new Map()
/** @type {string[]} */
let followed = FOLLOWED

const ready = (async () => {
  const [kept, mine] = await Promise.all([kettu.call('storage.get', 'states'), kettu.call('storage.get', 'followed')])
  for (const [id, state] of Object.entries(/** @type {Record<string, State>} */ (kept ?? {}))) states.set(id, state)
  if (Array.isArray(mine)) followed = SERVICES.map(({ id }) => id).filter((id) => mine.includes(id))
})()

const serviceOf = (/** @type {string} */ id) => SERVICES.find((service) => service.id === id)
const others = () => SERVICES.map(({ id }) => id).filter((id) => !followed.includes(id))
/** Asks one status page, and has the open views show what it said. @param {Service} service */
async function check(service) {
  tried.set(service.id, Date.now())
  try {
    states.set(service.id, await ask(service))
    failed.delete(service.id)
  } catch (error) {
    failed.add(service.id)
    console.warn(`${service.name}: ${/** @type {any} */ (error)?.message ?? error}`)
  }
  asking.delete(service.id)
  await kettu.call('views.refresh')
}

/** Asks those whose answer is older than `age`, a few at a time, and waits for the ones being asked. @param {string[]} ids @param {number} age */
async function update(ids, age) {
  const running = ids.flatMap((id) => asking.get(id) ?? [])
  const waiting = ids.filter((id) => !asking.has(id) && Date.now() - (tried.get(id) ?? 0) >= age)
  if (waiting.length > 0) {
    const one = async () => {
      for (let id = waiting.shift(); id; id = waiting.shift()) {
        if (!asking.has(id)) asking.set(id, check(/** @type {Service} */ (serviceOf(id))))
        await asking.get(id)
      }
    }
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, waiting.length) }, one))
    await kettu.call('storage.set', 'states', Object.fromEntries(states))
    await settle()
  }
  await Promise.all(running)
}

/** The trouble of now among the services that are followed, the worst first. */
const troubles = () =>
  followed
    .flatMap((id) => {
      const state = states.get(id)
      return state && isTrouble(state.level) && Date.now() - state.at < STALE ? [{ service: /** @type {Service} */ (serviceOf(id)), state }] : []
    })
    .sort((a, b) => rank(b.state.level) - rank(a.state.level))

/** What to call the trouble a service has. @param {State} state @param {Say} say */
const titleOf = (state, say) => state.incidents[0]?.title || say(state.level)
/** @param {State} state */
const affected = (state) => state.parts.filter(({ level }) => level !== 'ok').sort((a, b) => rank(b.level) - rank(a.level))
/** @param {string[]} names @param {string} locale */
const joined = (names, locale) => {
  const comma = isChinese(locale) ? '、' : ', '
  if (names.length > 3) return words(locale)('more', { names: names.slice(0, 2).join(comma), count: isChinese(locale) ? names.length : names.length - 2 })
  if (isChinese(locale) || names.length < 2) return names.join(comma)
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}
/** What was said last, or which parts it is about. @param {State} state @param {number} most @param {string} locale */
const latest = (state, most, locale) => {
  const update = state.incidents[0]?.updates[0]
  return plain(update?.text ?? '', most) || clip(affected(state).map(({ name }) => name).join(isChinese(locale) ? '、' : ', '), most)
}

/** @param {string} slot @param {string} locale @returns {SlotItem | null} */
function itemOf(slot, locale) {
  const say = words(locale)
  const now = troubles()
  if (now.length === 0) {
    if (slot !== 'tray') return null
    const known = followed.some((id) => states.has(id))
    const names = followed.map((id) => /** @type {Service} */ (serviceOf(id)).name)
    return { text: say(followed.length === 0 ? 'none' : known ? 'fine' : 'checking'), detail: clip(joined(names, locale), 200), icon: 'globe', open: { view: 'status' } }
  }
  const [{ service, state }] = now
  const tone = TONES[state.level]
  const colon = colonOf(locale)
  if (now.length > 1) {
    return {
      text: clip(`${joined(now.map((one) => one.service.name), locale)}${colon}${say('several')}`, 80),
      detail: clip(now.map((one) => `${one.service.name}: ${titleOf(one.state, say)}`).join(' · '), 200),
      tone,
      icon: 'alert',
      open: { view: 'status' },
    }
  }
  // The row is narrow: how bad it is may fit, what it is about shows when it is pointed at.
  const detail = [state.incidents[0]?.title, latest(state, 200, locale)].filter(Boolean).join(' · ')
  return {
    text: `${service.name}${colon}${say(state.level)}`,
    ...(detail ? { detail: clip(detail, 200) } : {}),
    tone,
    icon: 'alert',
    open: { view: 'service', params: { id: service.id } },
  }
}

/** Tells the user when trouble begins, gets worse and ends: once each. @param {string} locale */
async function tell(locale) {
  const say = words(locale)
  const from = (await kettu.call('settings.get', 'notify')) === 'major' ? rank('major') : rank('minor')
  const told = /** @type {Record<string, Told>} */ ((await kettu.call('storage.get', 'told')) ?? {})
  const now = Date.now()
  /** @type {{ kind: string, service: Service, title: string, body: string }[]} */
  const notices = []
  for (const id of followed) {
    const state = states.get(id)
    // Only what was read just now: an answer of before is no news.
    if (!state || now - state.at > MINUTE) continue
    const service = /** @type {Service} */ (serviceOf(id))
    const before = told[id]
    const trouble = (/** @type {string} */ title) =>
      notices.push({ kind: 'trouble-begins', service, title, body: latest(state, 500, locale) })
    const title = `${service.name}${colonOf(locale)}${titleOf(state, say)}`
    if (rank(state.level) >= from) {
      if (!before || before.ended) {
        // Some pages say that it is over and take it back a few minutes later.
        const quiet = Boolean(before && now - before.ended < 30 * MINUTE && rank(state.level) <= rank(before.level))
        const began = state.incidents.reduce((first, { at }) => (at && at < first ? at : first), now)
        told[id] = { level: state.level, began: now, since: quiet ? before.since : began, ended: 0, seen: now, quiet }
        if (!quiet) trouble(title)
        continue
      }
      if (rank(state.level) > rank(before.level)) {
        trouble(before.quiet ? title : say('worse', { name: service.name, title: titleOf(state, say) }))
        Object.assign(before, { level: state.level, quiet: false })
      } else if (before.quiet && now - before.began > 14 * MINUTE) {
        trouble(title)
        before.quiet = false
      }
      before.seen = now
    } else if (before && !before.ended) {
      // Nobody waits for the end of something that ended while the computer was off.
      if (!before.quiet && now - before.seen < HOUR) {
        notices.push({ kind: 'trouble-ends', service, title: say('works', { name: service.name }), body: say('lastedFor', { time: span(now - before.since, say) }) })
      }
      before.ended = now
    }
  }
  await kettu.call('storage.set', 'told', told)
  // A Kettu without a desktop, such as one on a server, has no notifications; the line still shows.
  if (notices.length === 0 || !(await kettu.call('system.available')).notify) return
  for (const { kind, service, title, body } of notices) {
    await kettu.call('system.notify', { kind, id: service.id, title: clip(title, 120), ...(body ? { body } : {}), onClick: { id: service.id } })
  }
}

/** Says what the lines outside the views show. */
async function show() {
  const locale = await kettu.call('app.locale')
  for (const slot of ['trouble', 'tray']) await kettu.call('ui.setItem', slot, itemOf(slot, locale))
}

/** Brings what is outside the views up to date, one round after the other. */
let settling = Promise.resolve()
function settle() {
  settling = settling.then(async () => {
    await show()
    await tell(await kettu.call('app.locale'))
  }).catch((error) => console.warn(`Could not show the state: ${error?.message ?? error}`))
  return settling
}

/** Past incidents, kept until Kettu quits. @type {Map<string, { at: number, incidents: Incident[] | null }>} */
const history = new Map()
/** @type {Map<string, Promise<void>>} */
const recalling = new Map()

/** Reads the past incidents of a service when they are not known or old. @param {Service} service @returns {Promise<void> | undefined} */
function recall(service) {
  const known = history.get(service.id)
  const running = recalling.get(service.id)
  if (running) return running
  if (known && Date.now() - known.at < (known.incidents ? 5 * MINUTE : FRESH)) return
  const work = (async () => {
    try {
      const all = records((await read(`https://${service.host}/api/v2/incidents.json`)).incidents)
      const incidents = all.filter((given) => given.impact !== 'maintenance' && concerns(service, given)).slice(0, 50).map(incidentOf).sort((a, b) => b.at - a.at)
      history.set(service.id, { at: Date.now(), incidents })
    } catch (error) {
      console.warn(`${service.name}: ${/** @type {any} */ (error)?.message ?? error}`)
      history.set(service.id, { at: Date.now(), incidents: known?.incidents ?? null })
    }
    recalling.delete(service.id)
    await kettu.call('views.refresh')
  })()
  recalling.set(service.id, work)
  return work
}

/** @param {Service} service @param {string} locale @returns {ViewRow} */
function rowOf(service, locale) {
  const say = words(locale)
  const state = states.get(service.id)
  const isFollowed = followed.includes(service.id)
  /** @type {ViewRow} */
  const row = {
    id: service.id,
    group: isFollowed ? 'following' : service.group,
    title: service.name,
    actions: [
      { id: 'details', label: say('details'), icon: 'info', open: { view: 'service', params: { id: service.id } } },
      isFollowed ? { id: 'unfollow', label: say('unfollow') } : { id: 'follow', label: say('follow'), icon: 'bell' },
    ],
  }
  if (!state) return { ...row, end: say(failed.has(service.id) ? 'unread' : 'checking') }
  if (Date.now() - state.at > STALE) return { ...row, subtitle: say('old', { time: clock(state.at, locale) }), end: say(failed.has(service.id) ? 'unread' : 'checking') }
  if (state.level === 'ok') {
    const next = state.planned.find(({ at }) => at && at < Date.now() + 3 * DAY)
    return { ...row, ...(next ? { subtitle: clip(say('plannedAt', { time: clock(next.at, locale), title: next.title }), 300) } : {}), end: say('ok') }
  }
  const about = state.level === 'maintenance' ? state.planned[0]?.title : state.incidents[0]?.title
  const subtitle = about || clip(affected(state).map(({ name }) => name).join(isChinese(locale) ? '、' : ', '), 300)
  return { ...row, ...(subtitle ? { subtitle } : {}), badges: [{ text: say(state.level), tone: TONES[state.level] }] }
}

/** @param {string} locale @returns {PageBlock[]} */
function statusPage(locale) {
  const say = words(locale)
  const now = troubles()
  /** @type {PageBlock[]} */
  const blocks = []
  if (followed.length > 0 && followed.every((id) => failed.has(id))) {
    blocks.push({ type: 'notice', tone: 'warning', title: say('unreadAll'), text: say('unreadText') })
  } else if (followed.length === 0) {
    blocks.push({ type: 'notice', tone: 'info', title: say('none'), text: say('noneText') })
  } else if (now.length === 0 && followed.every((id) => states.has(id) && !failed.has(id) && Date.now() - /** @type {State} */ (states.get(id)).at < STALE)) {
    blocks.push({ type: 'notice', tone: 'success', title: say('fine') })
  }
  for (const { service, state } of now.slice(0, 5)) blocks.push(trouble(service, state, locale, `${service.name}${colonOf(locale)}`))
  const order = (/** @type {Service} */ { id }) => {
    const state = states.get(id)
    return state && isTrouble(state.level) ? -rank(state.level) : 0
  }
  blocks.push(
    {
      type: 'list',
      id: 'services',
      groups: [
        { id: 'following', title: say('following') },
        { id: 'ai', title: say('ai') },
        { id: 'dev', title: say('dev') },
      ],
      rows: [...SERVICES].sort((a, b) => order(a) - order(b)).map((service) => rowOf(service, locale)),
    },
    { type: 'text', muted: true, text: say('about') },
  )
  return blocks
}

/** @param {Service} service @param {State} state @param {string} locale @param {string} [before] @returns {PageBlock} */
function trouble(service, state, locale, before = '') {
  const say = words(locale)
  const incident = state.incidents[0]
  const update = incident?.updates[0]
  const said = [update?.at ? clock(update.at, locale) : '', incident ? say(update?.state || incident.state) : ''].filter(Boolean).join(' · ')
  return {
    type: 'notice',
    tone: TONES[state.level],
    title: clip(`${before}${titleOf(state, say)}`, 200),
    text: [said, latest(state, 700, locale) || say('noDetail')].filter(Boolean).join('\n'),
    actions: before
      ? [{ id: 'details', label: say('details'), open: { view: 'service', params: { id: service.id } } }]
      : incident
        ? [{ id: 'updates', label: say('updates'), open: { view: 'incident', params: { service: service.id, id: incident.id } } }]
        : [],
  }
}

/** @param {Service} service @param {string} locale @returns {PageBlock[]} */
function servicePage(service, locale) {
  const say = words(locale)
  const state = states.get(service.id)
  const isFollowed = followed.includes(service.id)
  const isOld = !state || Date.now() - state.at > STALE
  /** @type {PageBlock[]} */
  const blocks = [
    {
      type: 'heading',
      level: 1,
      text: service.name,
      ...(state && !isOld ? { badges: [{ text: say(state.level), tone: TONES[state.level] }] } : {}),
      description: failed.has(service.id) ? `${say('unread')}${state ? ` · ${say('old', { time: clock(state.at, locale) })}` : ''}` : state ? say('readAt', { time: clock(state.at, locale) }) : say('checking'),
    },
    { type: 'buttons', actions: [isFollowed ? { id: 'unfollow', label: say('unfollow') } : { id: 'follow', label: say('follow'), icon: 'bell', primary: true }] },
  ]
  if (state) {
    // One notice for each open incident, or for trouble the page has no words for.
    if (state.incidents.length === 0 && isTrouble(state.level) && !isOld) blocks.push(trouble(service, state, locale))
    if (!isOld) for (const incident of state.incidents) blocks.push(trouble(service, { ...state, level: incident.level, incidents: [incident] }, locale))
    const bad = affected(state)
    const good = state.parts.filter(({ level }) => level === 'ok')
    const fields = (/** @type {State['parts']} */ parts) => parts.slice(0, 50).map(({ name, level }) => ({ label: name, value: say(isTrouble(level) ? `part_${level}` : level), tone: TONES[level] }))
    if (bad.length > 0) blocks.push({ type: 'fields', title: say('affected'), items: fields(bad) })
    if (good.length > 0) {
      blocks.push({ type: 'disclosure', id: 'parts', title: say('parts'), note: String(good.length), blocks: [{ type: 'text', text: good.map(({ name }) => `- ${escaped(name)}`).join('\n') }] })
    }
    if (state.planned.length > 0) {
      blocks.push({ type: 'list', id: 'planned', title: say('plannedTitle'), rows: state.planned.map((incident) => pastRow(service, incident, locale)) })
    }
  }
  const past = history.get(service.id)
  if (past?.incidents) {
    const open = new Set(state?.incidents.map(({ id }) => id))
    blocks.push({
      type: 'list',
      id: 'recent',
      title: say('recent'),
      rows: past.incidents.filter(({ id }) => !open.has(id)).slice(0, 15).map((incident) => pastRow(service, incident, locale)),
      empty: { title: say('noRecent') },
    })
  } else {
    blocks.push({ type: 'text', muted: true, text: say(past && !recalling.has(service.id) ? 'unreadRecent' : 'reading') })
  }
  blocks.push({ type: 'text', muted: true, text: say('page', { host: service.host }) })
  return blocks
}

const escaped = (/** @type {string} */ text) => text.replace(/[\\`*_[\]<>#|~]/g, '\\$&')

/** @param {Service} service @param {Incident} incident @param {string} locale @returns {ViewRow} */
function pastRow(service, incident, locale) {
  const say = words(locale)
  const when = incident.at ? clock(incident.at, locale) : ''
  const lasted = incident.at && incident.until > incident.at ? span(incident.until - incident.at, say) : ''
  const isPlanned = incident.level === 'maintenance'
  return {
    id: incident.id,
    title: incident.title,
    subtitle: [when, lasted, OVER.has(incident.state) ? '' : say(incident.state)].filter(Boolean).join(' · '),
    ...(isPlanned || incident.level === 'ok' ? {} : { badges: [{ text: say(incident.level), tone: TONES[incident.level] }] }),
    actions: [{ id: 'updates', label: say('updates'), open: { view: 'incident', params: { service: service.id, id: incident.id } } }],
  }
}

/** @param {Service} service @param {string} id @param {string} locale @returns {PageBlock[]} */
function incidentPage(service, id, locale) {
  const say = words(locale)
  const state = states.get(service.id)
  const past = history.get(service.id)
  const incident = [...(state?.incidents ?? []), ...(state?.planned ?? []), ...(past?.incidents ?? [])].find((one) => one.id === id)
  if (!incident) {
    if (recalling.has(service.id)) return [{ type: 'text', muted: true, text: say('reading') }]
    return [{ type: 'empty', icon: 'alert', title: say(past?.incidents ? 'gone' : 'unreadRecent') }]
  }
  const isPlanned = incident.level === 'maintenance'
  const isOver = OVER.has(incident.state)
  return [
    {
      type: 'heading',
      level: 1,
      text: incident.title,
      description: service.name,
      ...(incident.level === 'ok' ? {} : { badges: [{ text: say(isPlanned ? 'plannedTitle' : incident.level), tone: TONES[incident.level] }] }),
    },
    {
      type: 'fields',
      items: [
        { label: say('state'), value: say(incident.state), ...(isOver ? { tone: /** @type {const} */ ('success') } : {}) },
        ...(incident.at ? [{ label: say('began'), value: incident.at, format: /** @type {const} */ ('dateTime') }] : []),
        ...(incident.until ? [{ label: say('ended'), value: incident.until, format: /** @type {const} */ ('dateTime') }] : []),
        ...(incident.at && incident.until > incident.at ? [{ label: say('lasted'), value: span(incident.until - incident.at, say) }] : []),
      ],
    },
    ...incident.updates.flatMap((update) => /** @type {PageBlock[]} */ ([
      { type: 'text', text: `**${say(update.state)}** · ${clock(update.at, locale)}\n\n${update.text}` },
    ])),
    ...(incident.updates.length === 0 ? [/** @type {PageBlock} */ ({ type: 'text', muted: true, text: say('noDetail') })] : []),
    { type: 'text', muted: true, text: say('page', { host: service.host }) },
  ]
}

/** Goes on without being waited for; the views are read again when it is done. @param {(Promise<void> | undefined)[]} work */
const aside = (...work) => {
  Promise.all(work).catch((error) => console.warn(`Could not go on: ${error?.message ?? error}`))
}

kettu.on('view.data', async ({ view, params, locale }) => {
  await ready
  if (view === 'status') {
    // What is known shows at once, and the rest as soon as it is here.
    aside(update(followed, FRESH))
    aside(update(others(), FRESH_OTHERS))
    return { refreshSeconds: 60, blocks: statusPage(locale) }
  }
  const service = serviceOf(view === 'incident' ? params.service : params.id)
  if (!service) return { blocks: [{ type: 'empty', icon: 'globe', title: words(locale)('gone') }] }
  aside(update([service.id], FRESH), recall(service))
  return { refreshSeconds: 60, blocks: view === 'incident' ? incidentPage(service, params.id, locale) : servicePage(service, locale) }
})

kettu.on('view.action', async ({ action, row, params, locale }) => {
  await ready
  const service = serviceOf(row ?? params.id)
  if (!service || (action !== 'follow' && action !== 'unfollow')) return
  followed = SERVICES.map(({ id }) => id).filter((id) => (id === service.id ? action === 'follow' : followed.includes(id)))
  await kettu.call('storage.set', 'followed', followed)
  const told = /** @type {Record<string, Told>} */ ((await kettu.call('storage.get', 'told')) ?? {})
  delete told[service.id]
  const state = states.get(service.id)
  // The user sees the trouble it has now on this very page.
  if (action === 'follow' && state && isTrouble(state.level)) {
    const now = Date.now()
    told[service.id] = { level: state.level, began: now, since: state.incidents[0]?.at || now, ended: 0, seen: now, quiet: false }
  }
  await kettu.call('storage.set', 'told', told)
  await settle()
  return { notice: words(locale)(action === 'follow' ? 'followed' : 'unfollowed', { name: service.name }) }
})

// Right after Kettu started the first wake is still minutes away. The lines are only ever set from
// here, with no listener of `slot.item`: Kettu keeps an answer to that for its session, and what is
// set later would not take its place there.
aside(ready.then(show).then(() => update(followed, 5 * MINUTE)))

kettu.on('action.run', () => ({ open: { view: 'status' } }))
kettu.on('system.notificationClicked', ({ onClick }) => {
  const id = /** @type {any} */ (onClick)?.id
  return kettu.call('ui.openView', 'service', { id: typeof id === 'string' ? id : '' })
})
kettu.on('background.wake', async () => {
  await ready
  await update(followed, FRESH)
})
kettu.on('settings.changed', async () => {
  await ready
  await settle()
})

const key = (/** @type {string} */ text) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
/** Finds a service by its name, by what belongs to it, or by an address such as api.openai.com. @param {string} wanted */
const named = (wanted) => SERVICES.find(({ id, name, also = [] }) => [id, name, ...also].some((one) => key(wanted).includes(key(one))))
const iso = (/** @type {number} */ at) => new Date(at).toISOString()
/** @param {Incident} incident @param {number} updates */
const forAgent = (incident, updates) => ({
  title: incident.title,
  impact: incident.level === 'ok' ? 'none' : incident.level,
  state: incident.state,
  ...(incident.at ? { began: iso(incident.at) } : {}),
  ...(incident.until ? { ended: iso(incident.until) } : {}),
  updates: incident.updates.slice(0, updates).map(({ state, text, at }) => ({ at: iso(at), state, text })),
})
const STATES = { ok: 'operational', maintenance: 'maintenance', minor: 'minor problem', major: 'serious problem', critical: 'outage' }
const LAG = 'A status page often names a problem only minutes after it began, so "operational" does not rule one out.'

exports.service_status = async (/** @type {{ service?: string }} */ { service: wanted } = {}) => {
  await ready
  if (wanted?.trim()) {
    const service = named(wanted)
    if (!service) throw new Error(`The status of "${clip(wanted, 60)}" is not known here. These are: ${SERVICES.map(({ name }) => name).join(', ')}.`)
    await Promise.all([update([service.id], FRESH), recall(service)])
    const state = states.get(service.id)
    if (failed.has(service.id) || !state) throw new Error(`The status page of ${service.name}, https://${service.host}, could not be read. This computer may be offline.`)
    const open = new Set(state.incidents.map(({ id }) => id))
    const past = history.get(service.id)?.incidents?.filter(({ id, at, until }) => !open.has(id) && (until || at) > Date.now() - 3 * DAY) ?? []
    return {
      service: service.name,
      state: STATES[state.level],
      read_at: iso(state.at),
      affected: affected(state).map(({ name, level }) => `${name}: ${STATES[level]}`),
      incidents: state.incidents.map((incident) => forAgent(incident, 5)),
      ended_in_the_last_3_days: past.slice(0, 10).map((incident) => forAgent(incident, 1)),
      planned_maintenance: state.planned.map((incident) => forAgent(incident, 1)),
      page: `https://${service.host}`,
      note: LAG,
    }
  }
  await update([...followed, ...others()], FRESH)
  const read = SERVICES.filter(({ id }) => states.has(id) && !failed.has(id))
  if (read.length === 0) throw new Error('None of the status pages could be read. This computer may be offline.')
  const stateIn = (/** @type {Service} */ { id }) => /** @type {State} */ (states.get(id))
  return {
    problems: read.filter((service) => isTrouble(stateIn(service).level)).map((service) => {
      const state = stateIn(service)
      return {
        service: service.name,
        state: STATES[state.level],
        affected: affected(state).slice(0, 20).map(({ name }) => name),
        incidents: state.incidents.map((incident) => forAgent(incident, 1)),
      }
    }),
    operational: read.filter((service) => !isTrouble(stateIn(service).level)).map(({ name }) => name),
    not_read: SERVICES.filter((service) => !read.includes(service)).map(({ name }) => name),
    note: LAG,
  }
}
