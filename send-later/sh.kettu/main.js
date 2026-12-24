// @ts-check

// Messages that wait for their time. Each has a schedule of Kettu's under its own id, which is kept
// while Kettu is closed; the script itself may stop and start at any moment in between.

/** @typedef {import('../../types/index.d.ts').PageBlock} PageBlock */
/** @typedef {import('../../types/index.d.ts').FormField} FormField */
/** @typedef {import('../../types/index.d.ts').PageViewData} PageViewData */
/** @typedef {import('../../types/index.d.ts').SessionInfo} SessionInfo */
/** @typedef {import('../../types/index.d.ts').SlotItem} SlotItem */
/** @typedef {import('../../types/index.d.ts').UsageLimitWindow} Limit */
/** @typedef {import('../../types/index.d.ts').ViewBadge} ViewBadge */
/** What makes a message go out: a time, a limit that resets at a time, or a session that ends its turn. @typedef {{ at?: number, limit?: { window: string, label: string }, after?: { session: string, title: string } }} When */
/**
 * @typedef {object} Message
 * @property {string} id Also the name of its schedule.
 * @property {string} session
 * @property {string} title The session's, as it was last known.
 * @property {string} text
 * @property {When | null} when Null for one that has no time yet.
 * @property {number} made
 * @property {boolean} [agent] The session's own agent wrote it.
 * @property {boolean} [held] It is due and waits for the running turn to end.
 * @property {boolean} [sending]
 * @property {string} [failed] Why it did not go out.
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** What a field of a form takes, and what a message may hold. */
const MOST_TYPED = 2_000
const MOST_TEXT = 50_000
const MOST_WAITING = 50
const MOST_BY_AGENT = 3

const TEXT = {
  en: {
    text: 'Message', when: 'When', own: 'Or at a time of your own', ownHint: '18:30, tomorrow 9:00, fri 14:00, 2026-12-28 9:00 or 90 min. It goes before the choice above.', submit: 'Send later', save: 'Save', now: 'Send now', remove: 'Delete', removeAsk: 'Delete this message? It will not be sent.', edit: 'Change', go: 'Open the session', all: 'All messages',
    in: 'In {time} ({at})', minutes: '{n} minutes', hour: '1 hour', hours: '{n} hours', thisEvening: 'This evening ({at})', tomorrow: 'Tomorrow morning ({at})', monday: 'Monday morning ({at})', limit: 'When the {limit} limit resets ({at})', after: 'When “{title}” has finished', keep: 'As it is: {when}', none: 'No time yet, keep it here',
    today: 'Today {time}', nextDay: 'Tomorrow {time}', weekday: '{day} {time}', date: '{month} {day}, {time}', otherYear: '{month} {day}, {year}, {time}', days: 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday', months: 'Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec',
    fiveHour: '5-hour', weekly: 'weekly', atLimit: '{at}, once the {limit} limit resets', atAfter: 'When “{title}” has finished', noTime: 'No time set', notSent: 'Not sent', due: 'Due', byAgent: 'By the agent', stopped: 'It stopped', here: 'In this session', others: 'In other sessions', nothing: 'Nothing waits here yet. The clock beside the message box takes along what you have typed.', untitled: 'Untitled session',
    set: 'Goes out: {when}', kept: 'Kept here without a time', sent: 'Sent', held: 'After this turn', wait: 'The session is working. It goes out right after this turn.', deleted: 'Deleted', gone: 'This message has been sent or deleted', goneText: 'What still waits is listed under All messages.', long: 'It has {count} characters and goes out as it is.', whole: 'The whole message',
    noSession: 'Open a session to write a message for it', newSession: 'This session has not begun yet. Send its first message, then use Send later in it.', empty: 'Write a message first', tooLong: 'That is too long. A message takes up to {count} characters.', most: '{count} messages wait already. Delete one first.', badTime: 'That is no time it can read. Write it like 18:30, tomorrow 9:00, 2026-12-28 9:00 or 90 min.', past: 'That time has passed', far: 'That is more than a year away', noLimit: 'That limit has reset already. Pick a time.', noOther: 'That session has just finished. Pick a time, or send it now.',
    sessionGone: 'The session is gone', otherGone: 'The session it waited for is gone', unsure: 'Kettu closed while this was going out. Look in the session whether it got there before you send it again.', waits: 'After “{title}”', problem: 'A message did not go out',
  },
  'zh-CN': {
    text: '消息', when: '什么时候发', own: '或者自己写时间', ownHint: '例如 18:30、明天 9:00、周五 14:00、2026-12-28 9:00、90 分钟。填了就以这里为准。', submit: '稍后发送', save: '保存', now: '立即发送', remove: '删除', removeAsk: '删除这条消息？删除后不会发出。', edit: '修改', go: '打开会话', all: '全部消息',
    in: '{time}后（{at}）', minutes: '{n} 分钟', hour: '1 小时', hours: '{n} 小时', thisEvening: '今天晚上（{at}）', tomorrow: '明天早上（{at}）', monday: '周一早上（{at}）', limit: '{limit}额度重置后（{at}）', after: '「{title}」做完后', keep: '不变：{when}', none: '先存着，不定时间',
    today: '今天 {time}', nextDay: '明天 {time}', weekday: '{day} {time}', date: '{month}{day}日 {time}', otherYear: '{year} 年 {month}{day}日 {time}', days: '周日,周一,周二,周三,周四,周五,周六', months: '1月,2月,3月,4月,5月,6月,7月,8月,9月,10月,11月,12月',
    fiveHour: ' 5 小时', weekly: '每周', atLimit: '{at}，{limit}额度重置后', atAfter: '「{title}」做完后', noTime: '未定时间', notSent: '没有发出', due: '已到时间', byAgent: '智能体设置', stopped: '它中途停了', here: '这个会话', others: '其他会话', nothing: '还没有等待发送的消息。点输入框旁的时钟，可以把写好的内容带过来。', untitled: '未命名会话',
    set: '发送时间：{when}', kept: '已存下，未定时间', sent: '已发送', held: '这一轮结束后', wait: '会话正在工作，这一轮结束后就会发出。', deleted: '已删除', gone: '这条消息已发送或已删除', goneText: '还在等待的消息在「全部消息」里。', long: '共 {count} 个字符，会原样发出。', whole: '完整内容',
    noSession: '打开一个会话，就能给它写消息', newSession: '这个会话还没开始。先发出第一条消息，再在里面使用稍后发送。', empty: '请先写消息', tooLong: '内容过长，一条消息最多 {count} 个字符。', most: '已有 {count} 条消息在等待，请先删除一条。', badTime: '无法识别这个时间。可以写成 18:30、明天 9:00、2026-12-28 9:00 或 90 分钟。', past: '这个时间已经过去', far: '时间不能超过一年', noLimit: '这项额度已经重置，请选择时间。', noOther: '那个会话刚刚做完。请选择时间，或立即发送。',
    sessionGone: '会话已不存在', otherGone: '它等待的会话已不存在', unsure: '发送时 Kettu 关闭了。再次发送前，请先到会话里确认是否已经收到。', waits: '等「{title}」', problem: '有一条消息没有发出',
  },
}
/** @typedef {keyof typeof TEXT.en} Word */
/** @typedef {(key: Word, values?: Record<string, string | number>) => string} Say */
/** @param {string} locale @returns {Say} */
const words =
  (locale) =>
  (key, values = {}) =>
    (locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))

/** What went wrong, to be said in the language of whoever reads it. */
class Problem extends Error {
  /** @param {Word} key @param {Record<string, string | number>} [values] */
  constructor(key, values) {
    super(words('en')(key, values))
    this.key = key
    this.values = values
  }
}
/** @param {unknown} error @param {string} locale */
const said = (error, locale) => (error instanceof Problem ? words(locale)(error.key, error.values) : clip(String(/** @type {any} */ (error)?.message ?? error), 300))

/** @param {string} text @param {number} max */
function clip(text, max) {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  return `${/[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut}…`
}
/** @param {string} text */
const firstLine = (text) => text.split('\n').find((line) => line.trim())?.trim() ?? ''

// ---- Times, in the time zone of this computer

/** @param {number} at @param {number} days @param {number} hour @param {number} [minute] */
function clockOn(at, days, hour, minute = 0) {
  const day = new Date(at)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days, hour, minute).getTime()
}
/** @param {number} n */
const two = (n) => String(n).padStart(2, '0')

/** @param {number} at */
const clockAt = (at) => `${two(new Date(at).getHours())}:${two(new Date(at).getMinutes())}`
/** @param {number} at @param {Say} say */
function timeOf(at, say) {
  const day = new Date(at)
  const now = Date.now()
  const time = clockAt(at)
  if (at >= clockOn(now, 0, 0) && at < clockOn(now, 1, 0)) return say('today', { time })
  if (at >= clockOn(now, 1, 0) && at < clockOn(now, 2, 0)) return say('nextDay', { time })
  if (at >= now && at < clockOn(now, 7, 0)) return say('weekday', { day: say('days').split(',')[day.getDay()], time })
  const values = { month: say('months').split(',')[day.getMonth()], day: day.getDate(), year: day.getFullYear(), time }
  return say(values.year === new Date(now).getFullYear() ? 'date' : 'otherYear', values)
}

const DAY_WORDS = [
  [/^(?:today|今天|今日)/, 0],
  [/^(?:tomorrow|tmr|明天|明日)/, 1],
  [/^(?:the day after tomorrow|后天)/, 2],
]
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const UNITS = { m: MINUTE, h: HOUR, d: DAY }

/** Numbers written out in Chinese, up to 99, as digits: `十二点`, `两小时`. A weekday such as `周二` is none. @param {string} text */
const inDigits = (text) =>
  text.replace(/(?<!周|星期|礼拜)[零一二两三四五六七八九十]+(?= ?(?:点|个?小时|分|天|月|日|号))/g, (word) => {
    const digit = (/** @type {string} */ one) => '零一二三四五六七八九'.indexOf(one.replace('两', '二'))
    const [tens, ones] = word.split('十')
    return ones === undefined ? String(digit(word.at(-1) ?? '')) : String((tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0))
  })

/** Brings a time into the few forms that are read below. @param {string} given */
function plain(given) {
  let text = inDigits(given.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' '))
  text = text.replace(/^(?:in )?half an hour\b|^半个?小时/, '30 min').replace(/^(in )?an? (?=minute|hour|day)/, '$11 ')
  // The time before the day, `9am tomorrow`, and a month by its name, `28 Dec` or `Dec 28, 2026`.
  text = text.replace(/^(?:at )?(\d{1,2}(?::\d{2}(?: ?[ap]m)?| ?[ap]m)) (?:on )?(?![ap]m$)([a-z].*)$/, '$2 $1')
  text = text.replace(/^(?:(\d{1,2})(?:st|nd|rd|th)? )?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?: (\d{1,2})(?:st|nd|rd|th)?(?![\d:]| ?[ap]m))?(?:,? (\d{4}))?(?=[ ,]|$)/, (all, before, month, after, year) =>
    before || after ? `${year ? `${year}-` : ''}${MONTHS.indexOf(month.slice(0, 3)) + 1}-${after ?? before}` : all,
  )
  return text.replace(/\bmidnight$|午夜$/, '00:00')
}

/** A while such as `1h 30m`, `90 min` or `2 小时`, in milliseconds; null for anything else. @param {string} text */
function whileOf(text) {
  const part = /^\s*(\d+(?:\.\d+)?)\s*(minutes?|mins?|m|分钟|分|hours?|hrs?|h|个?小时|days?|d|天)(?![a-z])/
  let left = text.replace(/^(?:in|\+)\s*/, '').replace(/\s*(?:以后|之后|后|later|from now)$/, '')
  let sum = 0
  for (let found = part.exec(left); found; found = part.exec(left)) {
    const unit = /^(?:m|分)/.test(found[2]) ? 'm' : /^(?:h|个?小时)/.test(found[2]) ? 'h' : 'd'
    sum += Number(found[1]) * UNITS[/** @type {'m' | 'h' | 'd'} */ (unit)]
    left = left.slice(found[0].length)
  }
  return left.trim() === '' && sum > 0 ? Math.round(sum) : null
}

/** What the user or an agent wrote for a time. Throws when it is none, or none to send at. @param {string} given @param {number} now @returns {number} */
function parseTime(given, now) {
  const text = plain(given)
  const span = whileOf(text)
  const at = span === null ? momentOf(text, now) : now + span
  if (at === null) throw new Problem('badTime')
  if (at <= now) throw new Problem('past')
  if (at > now + 365 * DAY) throw new Problem('far')
  return at
}

/** @param {string} text @param {number} now @returns {number | null} */
function momentOf(text, now) {
  let rest = text
  /** @type {number | null} How many days from today; null while the text names none. */
  let days = null
  /** @type {[number, number, number] | null} */
  let date = null
  // The parts of a day that name the day too.
  rest = rest.replace(/^(?:tonight|今晚)/, 'today evening').replace(/^明早/, 'tomorrow morning').replace(/^明晚/, 'tomorrow evening')
  for (const [word, count] of /** @type {[RegExp, number][]} */ (DAY_WORDS)) {
    if (!word.test(rest)) continue
    days = count
    rest = rest.replace(word, '')
    break
  }
  const weekday = days === null ? /^(?:next |on )?(sun|mon|tue|wed|thu|fri|sat)(?:day|s|sday|nesday|rs?|rsday|urday)?(?![a-z])|^([下这本]?)(?:个?(?:周|星期|礼拜))([日天一二三四五六])/.exec(rest) : null
  if (weekday) {
    const wanted = weekday[1] ? WEEKDAYS.indexOf(weekday[1]) : '日一二三四五六'.indexOf(weekday[3].replace('天', '日'))
    const today = new Date(now).getDay()
    // `下周` is the week that starts on the coming Monday; any other weekday is the next one there is.
    days = weekday[2] === '下' ? ((8 - today) % 7 || 7) + ((wanted + 6) % 7) : (wanted - today + 7) % 7
    rest = rest.slice(weekday[0].length)
  }
  const named = days === null ? /^(?:(\d{4})[-/.年])?(\d{1,2})[-/月](\d{1,2})(?:[日号]|(?=$|[ t上下晚早中]))/.exec(rest) : null
  if (named) {
    date = [Number(named[1] ?? 0), Number(named[2]), Number(named[3])]
    rest = rest.slice(named[0].length)
  }
  rest = rest.replace(/^[ ,，t]+|^的/, '').replace(/^at /, '')
  const half = /^(morning|afternoon|evening|noon|早上|上午|早晨|中午|下午|晚上)? ?/.exec(rest)
  const part = half?.[1] ?? ''
  rest = rest.slice(half?.[0].length ?? 0).replace(/^at /, '')
  const clock = /^(\d{1,2})(?::(\d{2})(?::\d{2})?| ?点钟?(?: ?(\d{1,2}) ?分?|(半))?|(?= ?[ap]m$))? ?([ap]m)?$/.exec(rest)
  let hour = 9
  let minute = 0
  // `晚上 12 点` and 24:00 are the end of that day.
  if (clock && (rest.length > clock[1].length || part)) {
    hour = Number(clock[1])
    minute = clock[4] ? 30 : Number(clock[2] ?? clock[3] ?? 0)
    if (hour > 24 || (hour === 24 && minute > 0) || minute > 59 || (clock[5] && (hour < 1 || hour > 12))) return null
    if (clock[5]) hour = (hour % 12) + (clock[5] === 'pm' ? 12 : 0)
    else if (hour < 12 && /^(?:afternoon|evening|下午|晚上)$/.test(part)) hour += 12
    else if (hour === 12 && /^(?:evening|晚上)$/.test(part)) hour = 24
    else if (hour < 3 && /^(?:noon|中午)$/.test(part)) hour += 12
  } else if (rest !== '' || (days === null && !date && !part)) return null
  else if (part) hour = /^(?:afternoon|下午)$/.test(part) ? 14 : /^(?:evening|晚上)$/.test(part) ? 20 : /^(?:noon|中午)$/.test(part) ? 12 : 9

  if (date) {
    const [year, month, day] = date
    const of = (/** @type {number} */ in_) => {
      const made = new Date(in_, month - 1, day, hour, minute)
      return made.getMonth() === month - 1 && made.getDate() === day ? made.getTime() : null
    }
    const at = of(year || new Date(now).getFullYear())
    return !year && at !== null && at <= now ? of(new Date(now).getFullYear() + 1) : at
  }
  const at = clockOn(now, days ?? 0, hour, minute)
  // A time alone means the next one, and so does a weekday that is today.
  if (at <= now && days === null) return clockOn(now, 1, hour, minute)
  if (at <= now && weekday) return clockOn(now, (days ?? 0) + 7, hour, minute)
  return at
}

// ---- What waits

/** @returns {Promise<Message[]>} */
const read = async () => /** @type {any} */ ((await kettu.call('storage.get', 'messages')) ?? [])
/** Changes to the list come one after the other: a message may fall due while another is saved. @type {Promise<unknown>} */
let last = Promise.resolve()
/** @template T @param {() => Promise<T>} work @returns {Promise<T>} */
function alone(work) {
  const mine = last.then(work, work)
  last = mine.catch(() => null)
  return mine
}
/** @param {Message[]} messages */
const write = (messages) => kettu.call('storage.set', 'messages', messages)

/** Kettu wakes a script a minute from now at the earliest. @param {Message} message */
async function schedule({ id, when }) {
  if (when?.at === undefined) await kettu.call('background.cancel', id)
  else await kettu.call('background.schedule', id, { at: Math.max(when.at, Date.now() + MINUTE + 1_000) })
}

/** Tells the open pages and the line under the composer. @param {string[]} sessions */
async function tell(sessions) {
  const [messages, locale] = await Promise.all([read(), kettu.call('app.locale')])
  await kettu.call('views.refresh', {})
  for (const session of new Set(sessions)) await kettu.call('ui.setItem', 'next', itemOf(messages, session, locale), { session }).catch(() => null)
}

/** @param {{ session: SessionInfo, text: string, when: When | null, agent?: boolean }} given */
async function add({ session, text, when, agent }) {
  const id = await kettu.call('random.bytes', 8)
  /** @type {Message} */
  const message = { id, session: session.id, title: session.title ?? '', text, when, made: Date.now(), ...(agent ? { agent } : {}) }
  await alone(async () => {
    const messages = await read()
    if (messages.length >= MOST_WAITING) throw new Problem('most', { count: MOST_WAITING })
    if (agent && messages.filter((one) => one.agent && one.session === session.id && !one.failed).length >= MOST_BY_AGENT) {
      throw new Error(`${MOST_BY_AGENT} of your messages wait in this session already. Wait for them, or ask the user to delete one.`)
    }
    await write([...messages, message])
    await schedule(message)
  })
  await tell([session.id])
  return message
}

/** @param {string} id @param {{ text: string, when: When | null }} change */
async function edit(id, change) {
  const session = await alone(async () => {
    const messages = await read()
    const message = messages.find((one) => one.id === id && !one.sending)
    if (!message) throw new Problem('gone')
    // The user has seen it now, so it is theirs, and what kept it from going out is behind it.
    const { agent: _agent, failed: _failed, held: _held, ...kept } = message
    const next = { ...kept, ...change }
    await write(messages.map((one) => (one === message ? next : one)))
    await schedule(next)
    return message.session
  })
  await tell([session])
}

/** @param {string} id */
async function remove(id) {
  const session = await alone(async () => {
    const messages = await read()
    await write(messages.filter((one) => one.id !== id))
    await kettu.call('background.cancel', id)
    return messages.find((one) => one.id === id)?.session
  })
  await tell(session ? [session] : [])
}

/**
 * Sends one that is due, or that the user sends by hand. It is marked before, so that it never goes out twice.
 * @param {string} id @param {boolean} [byHand] @returns {Promise<'sent' | 'held' | null>}
 */
async function send(id, byHand = false) {
  const message = await alone(async () => {
    const messages = await read()
    const found = messages.find((one) => one.id === id)
    if (!found || found.sending || (!byHand && ((!found.when && !found.held) || found.failed))) return null
    const session = await kettu.call('sessions.get', found.session).catch(() => null)
    /** @param {Message} next */
    const put = (next) => write(messages.map((one) => (one === found ? next : one)))
    // In the middle of a turn it could cut off what the agent does, even a call the user just allowed.
    if (session && isWorking(session)) {
      const { failed: _failed, ...kept } = found
      await put({ ...kept, held: true })
      return kept.session
    }
    const reached = session && !byHand ? (await limitsOf(session)).filter(({ state, extraUsage, models }) => state === 'reached' && !extraUsage && !models).at(-1) : undefined
    if (reached) {
      const next = { ...found, when: afterReset(reached) }
      await put(next)
      await schedule(next)
      return found.session
    }
    await put({ ...found, sending: true })
    return found
  })
  if (!message) return null
  if (typeof message === 'string') {
    await tell([message])
    return 'held'
  }
  let failed = ''
  try {
    // An agent has to know that the message is its own: it reads the text alone.
    const from = message.agent ? `(You set this message for yourself at ${clockAt(message.made)}.)\n\n` : ''
    await kettu.call('sessions.send', { id: message.session, text: from + message.text })
  } catch (error) {
    failed = clip(String(/** @type {any} */ (error)?.message ?? error), 500)
  }
  await alone(async () => {
    const messages = await read()
    const { held: _held, ...kept } = message
    await write(failed ? messages.map((one) => (one.id === id ? { ...kept, failed } : one)) : messages.filter((one) => one.id !== id))
    await kettu.call('background.cancel', id)
  })
  await tell([message.session])
  if (failed && byHand) throw new Error(failed)
  return failed ? null : 'sent'
}

/** Kettu may read the new figures only a little after the reset. @param {Limit} limit @returns {When} */
const afterReset = ({ window, label, resetsAt }) => ({ at: (resetsAt ?? 0) + MINUTE, limit: { window, label } })
/** The limits of the session's account that have yet to reset, the next one first. @param {SessionInfo} session @returns {Promise<Limit[]>} */
async function limitsOf(session) {
  const { accounts } = await kettu.call('usage.limits.list', { agentId: session.agent }).catch(() => ({ accounts: [] }))
  const windows = accounts.find(({ agentId }) => agentId === session.agent)?.windows ?? []
  // One that holds for some models only counts once it is used up: which model it is for has no common name.
  return windows.filter(({ resetsAt, models, state }) => resetsAt !== null && resetsAt > Date.now() + MINUTE && (!models || state === 'reached')).sort((a, b) => (a.resetsAt ?? 0) - (b.resetsAt ?? 0))
}
/** @param {{ window: string, label: string }} limit @param {Say} say */
const limitName = ({ window, label }, say) => (window === 'five_hour' ? say('fiveHour') : window === 'seven_day' ? say('weekly') : label)

/** Whether a session has done what it was at: its turn ended by itself and nothing it left running reports back. @param {SessionInfo} session */
const isDone = ({ state, background, lastTurn }) => state === 'ready' && !background?.reportsBack && lastTurn?.outcome === 'end_turn'
/** @param {SessionInfo} session */
const isWorking = ({ state }) => state === 'running' || state === 'awaiting_permission' || state === 'starting'
/** @param {SessionInfo} session */
const isBusy = (session) => isWorking(session) || session.background?.reportsBack === true

/** Catches up with what happened while the script was not there. */
async function catchUp() {
  const messages = await read()
  if (messages.length === 0) return
  if (messages.some(({ sending }) => sending)) {
    const cut = messages.filter(({ sending }) => sending)
    await alone(async () => write((await read()).map(({ sending, ...one }) => (sending ? { ...one, failed: 'unsure' } : one))))
    await tell(cut.map(({ session }) => session))
  }
  const { schedules } = await kettu.call('background.list')
  const named = new Set(schedules.map(({ name }) => name))
  for (const message of messages) {
    if (message.failed || message.sending) continue
    if (message.held) await send(message.id)
    else if (message.when?.at !== undefined && !named.has(message.id)) await schedule(message)
    const other = message.when?.after && (await kettu.call('sessions.get', message.when.after.session).catch(() => null))
    if (other && isDone(other) && (other.lastTurn?.endedAt ?? 0) > message.made) await send(message.id)
  }
}
const ready = catchUp().catch((error) => console.error('Could not catch up', String(error)))

kettu.on('background.wake', async ({ name }) => {
  await ready
  await send(name)
})
kettu.on('session.turnEnded', async ({ session }) => {
  await ready
  const messages = await read()
  for (const { id } of messages.filter((one) => one.held && one.session === session.id)) await send(id)
  const waiting = messages.filter(({ when, held }) => !held && when?.after?.session === session.id)
  if (waiting.length === 0) return
  const now = await kettu.call('sessions.get', session.id).catch(() => null)
  if (now && isDone(now)) for (const { id } of waiting) await send(id)
  else await kettu.call('views.refresh', {})
})

// ---- What is shown

/** @param {When | null} when @param {Say} say */
function whenText(when, say) {
  if (when?.after) return say('atAfter', { title: clip(when.after.title || say('untitled'), 60) })
  if (when?.at === undefined) return say('noTime')
  return when.limit ? say('atLimit', { at: timeOf(when.at, say), limit: limitName(when.limit, say) }) : timeOf(when.at, say)
}
/** @param {string} reason @param {Say} say */
const whyNot = (reason, say) => (reason === 'unsure' ? say('unsure') : /^No session /.test(reason) ? say('sessionGone') : reason)
/** @param {Message} a @param {Message} b */
const sooner = (a, b) => Number(b.held ?? false) - Number(a.held ?? false) || (a.when?.at ?? (a.when ? 8e15 : 9e15)) - (b.when?.at ?? (b.when ? 8e15 : 9e15)) || a.made - b.made

/** The line under the composer. @param {Message[]} messages @param {string} session @param {string} locale @returns {SlotItem | null} */
function itemOf(messages, session, locale) {
  const say = words(locale)
  const mine = messages.filter((one) => one.session === session).sort(sooner)
  if (mine.length === 0) return null
  const open = { view: 'later' }
  if (mine.some(({ failed }) => failed)) return { text: say('notSent'), detail: say('problem'), tone: 'danger', icon: 'alert', open }
  const [{ when, text, held }] = mine
  // There is room for a few words only; the rest is in the tooltip.
  const line = held ? say('held') : when?.after ? say('waits', { title: clip(when.after.title || say('untitled'), 20) }) : when?.at === undefined ? say('noTime') : timeOf(when.at, say)
  return { text: line, detail: clip(`${held ? say('held') : whenText(when, say)} · ${firstLine(text)}`, 200), ...(mine.length > 1 ? { value: String(mine.length) } : {}), open }
}

/** @param {Message[]} messages @param {Say} say @param {string} id @param {boolean} others */
async function listOf(messages, say, id, others) {
  const rows = await Promise.all(
    [...messages].sort(sooner).map(async (message) => {
      const { when, failed, agent, held } = message
      const after = when?.after ? await kettu.call('sessions.get', when.after.session).catch(() => null) : undefined
      /** @type {ViewBadge[]} */
      const badges = []
      if (failed) badges.push({ text: say('notSent'), tone: 'danger' })
      else if (held) badges.push({ text: say('due'), tone: 'info' })
      else if (after === null) badges.push({ text: say('otherGone'), tone: 'warning' })
      else if (after && !isBusy(after)) badges.push({ text: say('stopped'), tone: 'warning' })
      if (agent) badges.push({ text: say('byAgent') })
      const about = failed ? whyNot(failed, say) : held ? say('held') : whenText(when, say)
      return {
        id: message.id,
        title: clip(firstLine(message.text), 200),
        subtitle: clip(others ? `${about} · ${message.title || say('untitled')}` : about, 300),
        icon: /** @type {import('../../types/index.d.ts').ViewIcon} */ (failed ? 'alert' : 'clock'),
        badges,
        actions: [
          { id: 'edit', label: say('edit'), open: { view: 'message', params: { id: message.id } } },
          { id: 'now', label: say('now'), icon: /** @type {const} */ ('play') },
          ...(others ? [{ id: 'go', label: say('go'), icon: /** @type {const} */ ('comment') }] : []),
          { id: 'remove', label: say('remove'), icon: /** @type {const} */ ('trash'), destructive: true, confirm: say('removeAsk') },
        ],
      }
    }),
  )
  return /** @type {PageBlock} */ ({ type: 'list', id, title: say(others ? 'others' : 'here'), rows })
}

/** What one can pick for a message to this session. @param {SessionInfo | null} session @param {Message | null} message @param {Say} say */
async function choices(session, message, say) {
  const now = Date.now()
  const [limits, { sessions }] = await Promise.all([session ? limitsOf(session) : [], kettu.call('sessions.list', { limit: 200 })])
  const waits = message?.when ? [{ value: 'keep', label: say('keep', { when: whenText(message.when, say) }) }] : []
  const ofLimits = limits.slice(0, 4).map((limit) => ({ value: `limit:${limit.window}`, label: say('limit', { limit: limitName(limit, say), at: timeOf((limit.resetsAt ?? 0) + MINUTE, say) }) }))
  const evening = clockOn(now, 0, 20)
  const monday = clockOn(now, (8 - new Date(now).getDay()) % 7 || 7, 9)
  const others = sessions.filter((one) => one.id !== (message?.session ?? session?.id) && isBusy(one)).slice(0, 10)
  const options = [
    ...waits,
    { value: 'm30', label: say('in', { time: say('minutes', { n: 30 }), at: clockAt(now + 30 * MINUTE) }) },
    { value: 'h1', label: say('in', { time: say('hour'), at: clockAt(now + HOUR) }) },
    { value: 'h3', label: say('in', { time: say('hours', { n: 3 }), at: clockAt(now + 3 * HOUR) }) },
    ...(evening > now + 30 * MINUTE ? [{ value: 'evening', label: say('thisEvening', { at: clockAt(evening) }) }] : []),
    { value: 'morning', label: say('tomorrow', { at: clockAt(clockOn(now, 1, 9)) }) },
    ...(monday !== clockOn(now, 1, 9) ? [{ value: 'monday', label: say('monday', { at: clockAt(monday) }) }] : []),
    ...ofLimits,
    ...others.map(({ id, title }) => ({ value: `after:${id}`, label: say('after', { title: clip(title || say('untitled'), 60) }) })),
    { value: 'none', label: say('none') },
  ].map(({ value, label }) => ({ value, label: clip(label, 120) }))
  const reached = limits.find(({ state }) => state === 'reached')
  return { options, value: waits.length ? 'keep' : reached ? `limit:${reached.window}` : 'h1' }
}

/** What a choice of the form means once it is sent. @param {string} choice @param {string} own @param {string} session @param {When | null} current @returns {Promise<When | null>} */
async function chosen(choice, own, session, current) {
  const now = Date.now()
  if (own.trim()) return { at: parseTime(own, now) }
  if (choice === 'keep') return current
  if (choice === 'none') return null
  if (choice === 'm30') return { at: now + 30 * MINUTE }
  if (choice === 'h3') return { at: now + 3 * HOUR }
  if (choice === 'evening') return { at: parseTime('today 20:00', now) }
  if (choice === 'morning') return { at: clockOn(now, 1, 9) }
  if (choice === 'monday') return { at: clockOn(now, (8 - new Date(now).getDay()) % 7 || 7, 9) }
  if (choice.startsWith('limit:')) {
    const info = await kettu.call('sessions.get', session)
    const limit = (await limitsOf(info)).find(({ window }) => window === choice.slice(6))
    if (!limit) throw new Problem('noLimit')
    return afterReset(limit)
  }
  if (choice.startsWith('after:')) {
    const other = await kettu.call('sessions.get', choice.slice(6)).catch(() => null)
    if (!other || !isBusy(other)) throw new Problem('noOther')
    return { after: { session: other.id, title: other.title ?? '' } }
  }
  return { at: now + HOUR }
}

/** @param {SessionInfo | null} session @param {Message | null} message @param {Say} say @returns {Promise<PageBlock[]>} */
async function formOf(session, message, say) {
  const { options, value } = await choices(session, message, say)
  const long = message !== null && message.text.length > MOST_TYPED
  /** @type {FormField[]} */
  const fields = [
    ...(long ? [] : [/** @type {FormField} */ ({ key: 'text', type: 'text', label: say('text'), value: message?.text ?? '', lines: 5, maxLength: MOST_TYPED, required: true })]),
    { key: 'when', type: 'choice', label: say('when'), options, value },
    { key: 'own', type: 'text', label: say('own'), description: say('ownHint'), maxLength: 60 },
  ]
  return [
    ...(long
      ? [
          /** @type {PageBlock} */ ({ type: 'text', text: say('long', { count: message.text.length }) }),
          /** @type {PageBlock} */ ({ type: 'disclosure', id: 'whole', title: say('whole'), blocks: [{ type: 'code', code: message.text }] }),
        ]
      : []),
    { type: 'form', id: message ? `message-${message.id}` : 'new', fields, submit: { id: message ? 'save' : 'add', label: say(message?.when ? 'save' : 'submit') }, actions: message ? [{ id: 'now', label: say('now'), icon: 'play' }] : [] },
  ]
}

kettu.on('view.data', async ({ view, params, context, locale }) => {
  await ready
  const say = words(locale)
  const messages = (await read()).filter(({ sending }) => !sending)
  if (view === 'message') {
    const message = messages.find(({ id }) => id === params.id)
    const all = { id: 'all', label: say('all'), icon: /** @type {const} */ ('list'), open: { view: 'later' } }
    if (!message) return { blocks: [{ type: 'empty', icon: 'check', title: say('gone'), description: say('goneText'), actions: [all] }] }
    const session = await kettu.call('sessions.get', message.session).catch(() => null)
    return {
      refreshSeconds: 60,
      blocks: [
        { type: 'heading', level: 1, text: clip(session?.title || message.title || say('untitled'), 120), description: message.failed ? undefined : message.held ? say('held') : whenText(message.when, say) },
        ...(message.failed ? [/** @type {PageBlock} */ ({ type: 'notice', tone: 'danger', title: say('notSent'), text: whyNot(message.failed, say) })] : []),
        ...(await formOf(session, message, say)),
        { type: 'buttons', id: 'rest', actions: [all, { id: 'remove', label: say('remove'), icon: 'trash', destructive: true, confirm: say('removeAsk') }] },
      ],
    }
  }
  const session = context?.session ?? null
  const mine = messages.filter((one) => one.session === session?.id)
  const others = messages.filter((one) => one.session !== session?.id)
  return {
    refreshSeconds: 60,
    blocks: [
      ...(mine.length ? [await listOf(mine, say, 'here', false)] : []),
      ...(session ? await formOf(session, null, say) : others.length ? [] : [/** @type {PageBlock} */ ({ type: 'empty', icon: 'clock', title: say('noSession'), description: say('nothing') })]),
      ...(session && !mine.length ? [/** @type {PageBlock} */ ({ type: 'text', muted: true, text: say('nothing') })] : []),
      ...(others.length ? [await listOf(others, say, 'others', true)] : []),
    ],
  }
})

kettu.on('view.action', async ({ view, action, row, params, values = {}, context, locale }) => {
  await ready
  const say = words(locale)
  const id = view === 'message' ? params.id : (row ?? '')
  try {
    if (action === 'go') {
      const message = (await read()).find((one) => one.id === id)
      if (message) await kettu.call('ui.focusSession', message.session)
      return {}
    }
    if (action === 'remove') {
      await remove(id)
      return { notice: say('deleted') }
    }
    const text = typeof values.text === 'string' ? values.text.trim() : null
    if (text === '') throw new Problem('empty')
    if (action === 'add') {
      if (!context?.session) throw new Problem('noSession')
      const when = await chosen(String(values.when ?? ''), String(values.own ?? ''), context.session.id, null)
      await add({ session: context.session, text: text ?? '', when })
      return { notice: when ? say('set', { when: whenText(when, say) }) : say('kept') }
    }
    const message = (await read()).find((one) => one.id === id && !one.sending)
    if (!message) throw new Problem('gone')
    if (action === 'save') {
      const when = await chosen(String(values.when ?? ''), String(values.own ?? ''), message.session, message.when)
      // A time that has passed since, as after a failure, is no time to keep.
      if (when?.at !== undefined && when.at <= Date.now()) throw new Problem('past')
      await edit(id, { text: text ?? message.text, when })
      return { notice: when ? say('set', { when: whenText(when, say) }) : say('kept') }
    }
    if (action === 'now') {
      if (text !== null && text !== message.text) await edit(id, { text, when: message.when })
      return { notice: say((await send(id, true)) === 'held' ? 'wait' : 'sent') }
    }
  } catch (error) {
    return { error: whyNot(said(error, locale), say) }
  }
  return {}
})

/** The clock in the composer: the draft moves here, and is kept before anyone picks a time. */
kettu.on('slot.run', async ({ text = '', cut, session, locale }) => {
  await ready
  const say = words(locale)
  if (!session) return { error: say('newSession') }
  if (!text.trim()) return { open: { view: 'later' } }
  if (cut || text.length > MOST_TEXT) return { error: say('tooLong', { count: MOST_TEXT }) }
  try {
    const { id } = await add({ session, text: text.trim(), when: null })
    return { replace: '', open: { view: 'message', params: { id } } }
  } catch (error) {
    return { error: said(error, locale) }
  }
})
kettu.on('slot.item', async ({ session, locale }) => {
  await ready
  return session ? itemOf(await read(), session.id, locale) : null
})
kettu.on('action.run', () => ({ open: { view: 'later' } }))

/** @param {{ message?: unknown, at?: unknown }} input @param {{ session?: string | null }} caller */
exports.send_later = async ({ message, at }, { session }) => {
  await ready
  if (!session) throw new Error('This works in a session only.')
  const text = String(message ?? '').trim()
  if (!text || text.length > MOST_TYPED) throw new Error(`Give a message of 1 to ${MOST_TYPED} characters.`)
  const when = { at: parseTime(String(at ?? ''), Date.now()) }
  const say = words('en')
  const { when: given } = await add({ session: await kettu.call('sessions.get', session), text, when, agent: true })
  return `It goes out to this session: ${timeOf(given?.at ?? 0, say)}. End your turn now; the message starts a new one.`
}
