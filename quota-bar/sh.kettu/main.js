// @ts-check

// Shows the limits Kettu has read of each account. It asks no provider, so a figure is as old as
// Kettu's last reading, and a window that has reset since then is shown as reset, not as it was.

/** @typedef {import('../../types/index.d.ts').UsageAccountLimits} Account */
/** @typedef {import('../../types/index.d.ts').UsageLimitWindow} Window */
/** @typedef {import('../../types/index.d.ts').PageBlock} PageBlock */
/** @typedef {import('../../types/index.d.ts').SlotItem} SlotItem */
/** @typedef {{ windows: string, show: string, reset: boolean }} Options */
/** @typedef {{ limit: Window, hours: number, name: string, left: number | null, fresh: boolean }} Reading */

const HOUR = 3_600_000
/** The most characters Kettu takes as the value of a line. */
const MOST_VALUE = 24

/** @type {Record<'en' | 'zh-CN', Record<string, string>>} */
const TEXT = {
  en: {
    lineUsed: 'Limits used',
    lineLeft: 'Limits left',
    left: '{figures} left',
    used: '{figures} used',
    reset: '{name} reset',
    leftEnd: '{value} left',
    usedEnd: '{value} used',
    resetEnd: 'Reset',
    unknownEnd: 'Unknown',
    resets: 'resets in {time}',
    resetsLong: 'Resets in {time}',
    resetSince: 'Has reset since Kettu read it',
    days: '{d}d {h}h',
    hours: '{h}h {m}m',
    minutes: '{m}m',
    read: 'Read',
    monthly: 'Monthly',
    emptyTitle: 'No limits to show',
    empty: 'Kettu shows the limits of agents signed in with a subscription, once it has read them.',
  },
  'zh-CN': {
    lineUsed: '额度已用',
    lineLeft: '额度剩余',
    left: '剩 {figures}',
    used: '已用 {figures}',
    reset: '{name} 已重置',
    leftEnd: '剩 {value}',
    usedEnd: '已用 {value}',
    resetEnd: '已重置',
    unknownEnd: '未知',
    resets: '{time}后重置',
    resetsLong: '{time}后重置',
    resetSince: '上次读取后已经重置',
    days: '{d} 天 {h} 小时',
    hours: '{h} 小时 {m} 分',
    minutes: '{m} 分钟',
    read: '读取于',
    monthly: '每月',
    emptyTitle: '没有可显示的额度',
    empty: '用订阅账号登录的智能体，在 Kettu 读取到额度后会显示在这里。',
  },
}

/** @param {string} locale */
const words = (locale) => {
  const table = locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en
  return (/** @type {string} */ key, /** @type {Record<string, string | number>} */ values = {}) =>
    table[key].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))
}

/** How long a window is, in hours, from its own name or label; Infinity when neither says. @param {Window} limit */
function hoursOf(limit) {
  const text = `${limit.window} ${limit.label}`.toLowerCase()
  if (/five[_ -]?hour/.test(text)) return 5
  if (/seven[_ -]?day|week/.test(text)) return 168
  const named = /(\d+)[_ -]?(hour|h\b|day|d\b|week|w\b|month)/.exec(text)
  if (named) {
    const unit = { h: 1, d: 24, w: 168, m: 720 }[named[2][0]] ?? 1
    return Number(named[1]) * unit
  }
  if (/month/.test(text)) return 720
  if (/daily|day/.test(text)) return 24
  return Infinity
}

/** @param {Window} limit @param {number} hours @param {string} locale */
function nameOf(limit, hours, locale) {
  if (hours === Infinity || hours >= 720) return hours === 720 ? words(locale)('monthly') : limit.label
  if (locale === 'zh-CN') return hours % 24 === 0 ? `${hours / 24} 天` : `${hours} 小时`
  return hours % 24 === 0 ? `${hours / 24}d` : `${hours}h`
}

/** @param {Window} limit @param {string} locale @returns {Reading} */
function read(limit, locale) {
  const hours = hoursOf(limit)
  const fresh = limit.resetsAt === null || limit.resetsAt > Date.now()
  return { limit, hours, name: nameOf(limit, hours, locale), left: fresh ? limit.remainingPercent : null, fresh }
}

const plain = (/** @type {string} */ text) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * The windows that hold for a model: those of the whole plan, or of the one group of models it is
 * in when the plan has none of its own.
 * @param {Window[]} windows @param {string | null} model
 */
function windowsFor(windows, model) {
  const whole = windows.filter((limit) => limit.models === null)
  if (whole.length > 0) return whole
  /** @type {Map<string, Window[]>} */
  const groups = new Map()
  for (const limit of windows) {
    const key = (limit.models ?? []).join('\n')
    groups.set(key, [...(groups.get(key) ?? []), limit])
  }
  const lists = [...groups.values()]
  const id = plain(model ?? '')
  if (id) {
    const names = (/** @type {Window[]} */ list) => (list[0].models ?? []).map(plain).filter(Boolean)
    const exact = lists.find((list) => names(list).some((name) => id.includes(name) || name.includes(id)))
    if (exact) return exact
    const family = /^[a-z]+/.exec(id)?.[0] ?? ''
    const near = lists.find((list) => names(list).some((name) => family !== '' && name.startsWith(family)))
    if (near) return near
  }
  // Which group the session draws on is not known, so the one that ends first is shown.
  return lists.sort((a, b) => least(a) - least(b))[0] ?? []
}

const least = (/** @type {Window[]} */ list) => Math.min(...list.map((limit) => limit.remainingPercent ?? 100))

/** @param {Reading[]} readings @param {string} which */
function pick(readings, which) {
  const sorted = [...readings].sort((a, b) => a.hours - b.hours)
  if (sorted.length < 2) return sorted
  if (which === 'short') return sorted.slice(0, 1)
  if (which === 'long') return sorted.slice(-1)
  if (which === 'tightest') return [...sorted].sort((a, b) => (a.left ?? 100) - (b.left ?? 100)).slice(0, 1)
  return [sorted[0], sorted[sorted.length - 1]]
}

/** @param {number} left @returns {'success' | 'warning' | 'danger'} */
const toneOf = (left) => (left <= 0 ? 'danger' : left <= 20 ? 'warning' : 'success')

/** @param {number} ms @param {string} locale */
function duration(ms, locale) {
  const t = words(locale)
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return t('minutes', { m: minutes })
  if (minutes < 24 * 60) return t('hours', { h: Math.floor(minutes / 60), m: minutes % 60 })
  return t('days', { d: Math.floor(minutes / 1440), h: Math.floor((minutes % 1440) / 60) })
}

/** Rounds so that a window is never called full or empty before it is. @param {number} value */
const percent = (value) => `${value > 0 && value < 1 ? 1 : value > 99 && value < 100 ? 99 : Math.round(value)}%`

/** @returns {Promise<Options>} */
async function options() {
  const [windows, show, reset] = await Promise.all(
    ['windows', 'show', 'reset'].map((key) => kettu.call('settings.get', key)),
  )
  return { windows: String(windows ?? 'both'), show: String(show ?? 'used'), reset: reset === true }
}

/** Short in every language: a line has room for about fifteen signs. @param {Reading} reading @param {Options} chosen @param {string} locale */
function figure(reading, chosen, locale) {
  const name = reading.hours < 720 ? nameOf(reading.limit, reading.hours, 'en') : reading.name
  if (!reading.fresh) return words(locale)('reset', { name })
  if (reading.left === null) return null
  return `${name} ${percent(chosen.show !== 'left' ? 100 - reading.left : reading.left)}`
}

/** The time until a reset, as short as it gets. @param {Reading} reading */
function brief({ fresh, limit }) {
  if (!fresh || limit.resetsAt === null) return '–'
  return duration(limit.resetsAt - Date.now(), 'en').replace(' ', '')
}

/**
 * @param {Account} account @param {string | null} model @param {Options} chosen @param {string} locale
 * @param {string} [title] What stands before the figures, which say themselves what they are then.
 * @returns {SlotItem | null}
 */
function itemOf(account, model, chosen, locale, title) {
  const t = words(locale)
  const all = windowsFor(account.windows, model).map((limit) => read(limit, locale))
  const shown = pick(all, chosen.windows).filter((reading) => figure(reading, chosen, locale) !== null)
  if (shown.length === 0) return null
  const lowest = Math.min(...shown.map((reading) => reading.left ?? 100))
  const tone = toneOf(lowest)
  const resets = all
    .sort((a, b) => a.hours - b.hours)
    .filter((reading) => reading.fresh && reading.limit.resetsAt !== null)
    .map((reading) => `${reading.name} ${t('resets', { time: duration(Number(reading.limit.resetsAt) - Date.now(), locale) })}`)
  const figures = shown.map((reading) => figure(reading, chosen, locale)).join(' · ')
  const left = chosen.show === 'left'
  const said = title && shown.some((reading) => reading.fresh) ? t(left ? 'left' : 'used', { figures }) : figures
  // Kettu leaves out the words of a line in a narrow window, but never its value.
  return {
    id: account.agentId,
    text: title ?? (chosen.reset ? `↻ ${shown.map(brief).join(' / ')}` : t(left ? 'lineLeft' : 'lineUsed')),
    value: said.length <= MOST_VALUE ? said : figures.slice(0, MOST_VALUE),
    ...(resets.length === 0 ? {} : { detail: `${account.agentName}: ${resets.join(' · ')}`.slice(0, 200) }),
    ...(tone === 'success' ? {} : { tone }),
    progress: Math.round(left ? lowest : 100 - lowest),
  }
}

const accounts = async () => (await kettu.call('usage.limits.list')).accounts.filter((account) => account.windows.length > 0)

kettu.on('slot.item', async ({ id, locale, session }) => {
  const [list, chosen] = await Promise.all([accounts(), options()])
  if (id === 'session') {
    const account = session && list.find((entry) => entry.agentId === session.agent)
    return account ? itemOf(account, session.model, chosen, locale) : null
  }
  const tightest = list
    .map((account) => ({ account, item: itemOf(account, null, chosen, locale, account.agentName.slice(0, 80)), left: lowestOf(account) }))
    .filter(({ item }) => item !== null)
    .sort((a, b) => a.left - b.left)[0]
  return tightest?.item ?? null
})

const lowestOf = (/** @type {Account} */ account) =>
  Math.min(...account.windows.map((limit) => read(limit, 'en').left ?? 100))

/** @param {Account} account @param {Options} chosen @param {string} locale @returns {PageBlock[]} */
function section(account, chosen, locale) {
  const t = words(locale)
  const plan = [account.planLabel, account.planTier].filter(Boolean).join(' ')
  const readings = account.windows.map((limit) => read(limit, locale)).sort((a, b) => a.hours - b.hours)
  const used = chosen.show !== 'left'
  return [
    { type: 'heading', text: account.agentName, level: 3, ...(plan ? { badges: [{ text: plan.slice(0, 40) }] } : {}) },
    {
      type: 'list',
      id: `a${account.accountKey}`.replace(/[^\w.-]/g, '').slice(0, 64),
      rows: readings.map(({ limit, name, left, fresh, hours }) => ({
        id: limit.window.slice(0, 128),
        title: (limit.models === null || hours === Infinity ? name : `${name} · ${groupName(limit)}`).slice(0, 200),
        subtitle: !fresh
          ? t('resetSince')
          : limit.resetsAt === null
            ? ''
            : t('resetsLong', { time: duration(limit.resetsAt - Date.now(), locale) }),
        end: !fresh
          ? t('resetEnd')
          : left === null
            ? t('unknownEnd')
            : t(used ? 'usedEnd' : 'leftEnd', { value: percent(used ? 100 - left : left) }),
        ...(left === null ? {} : { progress: { done: used ? 100 - left : left, tone: toneOf(left) } }),
      })),
    },
  ]
}

/** What a window of some models is called: the name in its label, else the models. @param {Window} limit */
function groupName(limit) {
  const parts = limit.label.split('·').map((part) => part.trim())
  return parts.length > 1 ? parts.slice(1).join(' · ') : (limit.models ?? []).join(', ')
}

kettu.on('view.data', async ({ locale }) => {
  const t = words(locale)
  const [list, chosen] = await Promise.all([accounts(), options()])
  if (list.length === 0) {
    return { blocks: [{ type: 'empty', icon: 'clock', title: t('emptyTitle'), description: t('empty') }], refreshSeconds: 60 }
  }
  const updated = Math.max(...list.map((account) => account.updatedAt ?? 0))
  /** @type {PageBlock[]} */
  const blocks = list.flatMap((account) => section(account, chosen, locale))
  if (updated > 0) blocks.push({ type: 'fields', items: [{ label: t('read'), value: updated, format: 'ago' }] })
  return { blocks, refreshSeconds: 60 }
})

kettu.on('action.run', () => ({ open: { view: 'limits' } }))
kettu.on('settings.changed', () => kettu.call('views.refresh'))
