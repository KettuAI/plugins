// @ts-check

// Adds up what Kettu recorded of the agents' use, by day of this computer's calendar, and compares
// it with the budgets in the settings. Nothing is asked of any provider.

/** @typedef {import('../../types/index.d.ts').PageBlock} PageBlock */
/** @typedef {import('../../types/index.d.ts').SlotItem} SlotItem */
/** @typedef {{ usd: number, tokens: number, unpriced: number }} Sum */
/** @typedef {Sum & { models: Record<string, Sum> }} Day */
/** @typedef {{ daily: number, monthly: number, warnAt: number, counts: string }} Budget */
/** @typedef {'ok' | 'near' | 'over'} Level */
/**
 * @typedef {object} Spending
 * @property {Budget} budget
 * @property {{ key: string, start: number, day: Day }[]} days The last 30 days and all of this month, oldest first.
 * @property {Sum} today
 * @property {Day} month
 * @property {number | null} forecast What the month comes to if it goes on like this.
 */

const DAYS = 30
const MINUTE = 60_000
/** How long the days before the last three are not read again. */
const KEEP = 15 * MINUTE

/** @type {Record<'en' | 'zh-CN', Record<string, string>>} */
const TEXT = {
  en: {
    today: 'Today',
    month: 'This month',
    forecast: 'Forecast for the month',
    of: 'of {budget}',
    left: '{left} left',
    overBy: '{over} over',
    noBudget: 'No budget set',
    pace: 'If it goes on like this',
    tooEarly: 'After the first day of a month',
    days: 'The last 30 days',
    models: 'This month by model',
    model: 'Model',
    tokens: 'Tokens',
    cost: 'Cost',
    share: 'Share',
    unknown: 'Unknown model',
    noPrice: 'No price',
    set: 'Set a budget in the settings on this plugin’s page. What is spent shows here either way.',
    setTitle: 'No budget yet',
    unpriced: '{tokens} tokens this month are of models without a known price, so they are not in these figures.',
    estimate: 'Estimated at API prices.',
    estimateMetered: 'Estimated at API prices, without subscription accounts.',
    empty: 'Nothing used this month',
    nearDay: '{percent} of today’s budget is spent',
    nearMonth: '{percent} of this month’s budget is spent',
    overDay: 'Today’s budget is spent',
    overMonth: 'This month’s budget is spent',
    body: '{spent} of {budget}, at API prices.',
    itemDay: '{spent} of {budget} today',
    itemMonth: '{spent} of {budget} this month',
  },
  'zh-CN': {
    today: '今天',
    month: '本月',
    forecast: '本月预计',
    of: '预算 {budget}',
    left: '还剩 {left}',
    overBy: '超出 {over}',
    noBudget: '未设预算',
    pace: '按目前的速度',
    tooEarly: '满一天后开始估算',
    days: '最近 30 天',
    models: '本月各模型',
    model: '模型',
    tokens: 'Token',
    cost: '花费',
    share: '占比',
    unknown: '未知模型',
    noPrice: '没有价格',
    set: '在这个插件页面的设置里填写预算。不填也会在这里显示花费。',
    setTitle: '还没有设置预算',
    unpriced: '本月有 {tokens}个 Token 来自没有价格的模型，没有算在内。',
    estimate: '按 API 价格估算。',
    estimateMetered: '按 API 价格估算，不含订阅账号。',
    empty: '本月还没有用量',
    nearDay: '今天的预算已用 {percent}',
    nearMonth: '本月预算已用 {percent}',
    overDay: '今天的预算已用完',
    overMonth: '本月预算已用完',
    body: '已花 {spent}，预算 {budget}，按 API 价格估算。',
    itemDay: '今天 {spent} / {budget}',
    itemMonth: '本月 {spent} / {budget}',
  },
}

/** @param {string} locale */
const words = (locale) => {
  const table = locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en
  return (/** @type {string} */ key, /** @type {Record<string, string>} */ values = {}) =>
    table[key].replace(/\{(\w+)\}/g, (_all, name) => values[name] ?? '')
}

/** @param {number} usd */
function money(usd) {
  const [whole, cents] = Math.abs(usd).toFixed(usd !== 0 && Math.abs(usd) < 0.01 ? 4 : 2).split('.')
  return `${usd < 0 ? '-' : ''}$${whole.replace(/\B(?=(\d{3})+$)/g, ',')}.${cents}`
}

/** The same for a line of the status bar: without cents that say nothing. @param {number} usd */
const brief = (usd) => (usd >= 100 ? money(Math.floor(usd)) : money(usd)).replace(/\.00$/, '')

/** @param {number} tokens @param {string} locale */
function short(tokens, locale) {
  const units = /** @type {[number, string][]} */ (locale === 'zh-CN' ? [[1e8, ' 亿'], [1e4, ' 万']] : [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']])
  const unit = units.find(([size]) => tokens >= size)
  return unit ? `${(tokens / unit[0]).toFixed(1)}${unit[1]}` : String(tokens)
}

const pad = (/** @type {number} */ value) => String(value).padStart(2, '0')
const dayKey = (/** @type {Date} */ date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
/** @returns {Sum} */
const zero = () => ({ usd: 0, tokens: 0, unpriced: 0 })
/** @returns {Day} */
const emptyDay = () => ({ ...zero(), models: {} })

/** @param {Sum} sum @param {Sum} more */
function add(sum, more) {
  sum.usd += more.usd
  sum.tokens += more.tokens
  sum.unpriced += more.unpriced
}

/** @returns {Promise<Budget>} */
async function readBudget() {
  const [daily, monthly, warnAt, counts] = await Promise.all(
    ['daily', 'monthly', 'warnAt', 'counts'].map((key) => kettu.call('settings.get', key)),
  )
  return {
    daily: Number(daily) || 0,
    monthly: Number(monthly) || 0,
    warnAt: Number(warnAt) || 80,
    counts: counts === 'metered' ? 'metered' : 'all',
  }
}

/**
 * Reads the use of a stretch of time into the days it fell on.
 * @param {number} from @param {number} to @param {string} counts
 */
async function readDays(from, to, counts) {
  /** @type {Set<string>} */
  const skipped = new Set()
  if (counts === 'metered') {
    const { accounts } = await kettu.call('usage.limits.list')
    for (const account of accounts) if (account.accountKind === 'account') skipped.add(account.agentId)
  }
  /** @type {Record<string, Day>} */
  const days = {}
  /** @type {string | null} */
  let cursor = null
  do {
    /** @type {import('../../types/index.d.ts').UsageBucketsListResult} */
    const page = await kettu.call('usage.buckets.list', { from, to, limit: 2000, ...(cursor ? { cursor } : {}) })
    for (const row of page.buckets) {
      if (!row.counted || skipped.has(row.agentId)) continue
      const tokens =
        row.inputTokens + row.outputTokens + row.reasoningTokens + row.cacheReadTokens + row.cacheWriteTokens
      const sum = { usd: row.estUsd ?? 0, tokens, unpriced: row.estUsd === null ? tokens : 0 }
      const day = (days[dayKey(new Date(row.quarterMs))] ??= emptyDay())
      add(day, sum)
      add((day.models[row.model] ??= zero()), sum)
    }
    cursor = page.nextCursor
  } while (cursor)
  return days
}

/** @returns {Promise<Spending>} */
async function readSpending() {
  const budget = await readBudget()
  const now = new Date(Date.now())
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
  const listStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - DAYS + 1)
  const from = listStart < monthStart ? listStart : monthStart

  // An agent's log can be read a while after it was written, so the last three days are always read
  // again. What lies before them is kept for a while only: Kettu may still be reading old logs, such
  // as those of an agent that was just added.
  const settled = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 2)
  /** @type {{ counts?: string, from?: number, readAt?: number, days?: Record<string, Day> }} */
  const kept = (await kettu.call('storage.get', 'days')) ?? {}
  const age = now.getTime() - (kept.readAt ?? 0)
  const usable = kept.counts === budget.counts && (kept.from ?? Infinity) <= from.getTime() && age >= 0 && age < KEEP
  const known = usable ? (kept.days ?? {}) : null
  const readFrom = known ? firstMissing(known, from, settled) : from
  const fresh = await readDays(readFrom.getTime(), now.getTime() + MINUTE, budget.counts)

  const days = []
  /** @type {Record<string, Day>} */
  const keep = {}
  for (let date = from; date <= today; date = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)) {
    const key = dayKey(date)
    const day = (date >= readFrom ? fresh[key] : known?.[key]) ?? emptyDay()
    days.push({ key, start: date.getTime(), day })
    if (date < settled) keep[key] = day
  }
  await kettu.call('storage.set', 'days', {
    counts: budget.counts,
    from: from.getTime(),
    readAt: known ? kept.readAt : now.getTime(),
    days: keep,
  })

  const month = emptyDay()
  for (const { start, day } of days) {
    if (start < monthStart.getTime()) continue
    add(month, day)
    for (const [model, sum] of Object.entries(day.models)) add((month.models[model] ??= zero()), sum)
  }
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1)
  const gone = now.getTime() - monthStart.getTime()
  const forecast = gone < 24 * 60 * MINUTE ? null : (month.usd * (monthEnd.getTime() - monthStart.getTime())) / gone
  return { budget, days, today: days[days.length - 1].day, month, forecast }
}

/** The first day that is not kept, or the first that may still change. @param {Record<string, Day>} known @param {Date} from @param {Date} settled */
function firstMissing(known, from, settled) {
  let date = from
  while (date < settled && known[dayKey(date)]) {
    date = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)
  }
  return date
}

// A card, a pane and a wake can all ask at once; they share one reading.
/** @type {Promise<Spending> | null} */
let reading = null
function spending() {
  reading ??= readSpending().finally(() => {
    reading = null
  })
  return reading
}

/** @param {number} spent @param {number} budget @param {number} warnAt @returns {Level} */
const levelOf = (spent, budget, warnAt) =>
  budget <= 0 ? 'ok' : spent >= budget ? 'over' : spent >= (budget * warnAt) / 100 ? 'near' : 'ok'

/** @type {Record<Level, 'success' | 'warning' | 'danger'>} */
const TONES = { ok: 'success', near: 'warning', over: 'danger' }

/** @param {Spending} data @param {string} locale @returns {SlotItem | null} */
function itemOf({ budget, today, month }, locale) {
  const t = words(locale)
  const scopes = [
    { name: 'today', text: 'itemDay', spent: today.usd, budget: budget.daily },
    { name: 'month', text: 'itemMonth', spent: month.usd, budget: budget.monthly },
  ].filter((scope) => scope.budget > 0)
  if (scopes.length === 0) return null
  // The one that is closest to its end stands in the line, both in its tooltip.
  scopes.sort((a, b) => b.spent / b.budget - a.spent / a.budget)
  const line = (/** @type {typeof scopes[number]} */ scope) =>
    t(scope.text, { spent: money(scope.spent), budget: money(scope.budget) })
  const [first] = scopes
  const level = levelOf(first.spent, first.budget, budget.warnAt)
  return {
    id: 'budget',
    // Kettu leaves out the words of a line in a narrow window, but never its value.
    text: t(first.name),
    value: `${brief(first.spent)} / ${brief(first.budget)}`.slice(0, 24),
    detail: scopes.map(line).join(' · '),
    ...(level === 'ok' ? {} : { tone: TONES[level] }),
    progress: Math.min(100, Math.round((first.spent / first.budget) * 100)),
  }
}

/** Notifies once for each level a day's or a month's spending reaches. @param {Spending} data */
async function tell({ budget, today, month, days }) {
  const t = words(await kettu.call('app.locale'))
  const day = days[days.length - 1].key
  /** @type {Record<string, Level | undefined>} */
  const told = /** @type {any} */ (await kettu.call('storage.get', 'told')) ?? {}
  /** @type {Record<string, Level>} */
  const next = {}
  const scopes = [
    { name: 'Day', key: `${day}/${budget.daily}`, spent: today.usd, budget: budget.daily },
    { name: 'Month', key: `${day.slice(0, 7)}/${budget.monthly}`, spent: month.usd, budget: budget.monthly },
  ]
  const order = ['ok', 'near', 'over']
  for (const scope of scopes) {
    const level = levelOf(scope.spent, scope.budget, budget.warnAt)
    const before = told[scope.key] ?? 'ok'
    next[scope.key] = order.indexOf(level) > order.indexOf(before) ? level : before
    if (level === 'ok' || next[scope.key] === before) continue
    const percent = `${Math.floor((scope.spent / scope.budget) * 100)}%`
    await kettu.call('system.notify', {
      id: scope.name.toLowerCase(),
      kind: level,
      title: t(`${level}${scope.name}`, { percent }),
      body: t('body', { spent: money(scope.spent), budget: money(scope.budget) }),
      onClick: 'open',
    })
  }
  await kettu.call('storage.set', 'told', next)
}

async function check() {
  const data = await spending()
  const locale = await kettu.call('app.locale')
  for (const id of ['status', 'tray']) await kettu.call('ui.setItem', id, itemOf(data, locale))
  await tell(data)
}

/** @param {Spending} data @param {string} locale @returns {PageBlock} */
function figures({ budget, today, month, forecast }, locale) {
  const t = words(locale)
  const against = (/** @type {number} */ spent, /** @type {number} */ limit) => {
    if (limit <= 0) return { note: t('noBudget') }
    const left = limit - spent
    return {
      note: `${t('of', { budget: money(limit) })} · ${left >= 0 ? t('left', { left: money(left) }) : t('overBy', { over: money(-left) })}`,
      progress: { done: Math.min(spent, limit), total: limit, tone: TONES[levelOf(spent, limit, budget.warnAt)] },
    }
  }
  return {
    type: 'stats',
    items: [
      { label: t('today'), value: money(today.usd), icon: 'clock', ...against(today.usd, budget.daily) },
      { label: t('month'), value: money(month.usd), icon: 'calendar', ...against(month.usd, budget.monthly) },
      {
        label: t('forecast'),
        value: forecast === null ? '–' : money(forecast),
        icon: 'chart',
        note: forecast === null ? t('tooEarly') : t('pace'),
        ...(forecast !== null && budget.monthly > 0 && forecast > budget.monthly
          ? { change: { text: t('overBy', { over: money(forecast - budget.monthly) }), tone: /** @type {const} */ ('warning') } }
          : {}),
      },
    ],
  }
}

/** @param {Spending} data @param {string} locale @returns {PageBlock[]} */
function page(data, locale) {
  const t = words(locale)
  const { budget, days, month } = data
  /** @type {PageBlock[]} */
  const blocks = []
  if (budget.daily <= 0 && budget.monthly <= 0) {
    blocks.push({ type: 'notice', tone: 'info', title: t('setTitle'), text: t('set') })
  }
  blocks.push(figures(data, locale))
  const shown = days.slice(-DAYS)
  blocks.push({
    type: 'chart',
    id: 'days',
    chart: 'bar',
    title: t('days'),
    labels: shown.map(({ key }) => key.slice(5).replace('-', '/')),
    series: [{ name: t('cost'), values: shown.map(({ day }) => Math.round(day.usd * 100) / 100) }],
    format: 'currency',
    unit: 'USD',
  })
  const models = Object.entries(month.models).sort((a, b) => b[1].usd - a[1].usd || b[1].tokens - a[1].tokens)
  blocks.push({
    type: 'table',
    id: 'models',
    title: t('models'),
    columns: [
      { key: 'model', label: t('model'), mono: true },
      { key: 'tokens', label: t('tokens'), format: 'compact', sortable: true },
      { key: 'cost', label: t('cost'), format: 'currency', unit: 'USD', align: 'end', sortable: true },
      { key: 'share', label: t('share'), format: 'percent', align: 'end' },
    ],
    rows: models.slice(0, 50).map(([model, sum], index) => ({
      id: `${index}`,
      cells: {
        model: model || t('unknown'),
        tokens: sum.tokens,
        cost: sum.unpriced > 0 && sum.usd === 0 ? t('noPrice') : sum.usd,
        share: month.usd > 0 ? sum.usd / month.usd : 0,
      },
    })),
    empty: { title: t('empty') },
  })
  blocks.push({
    type: 'text',
    muted: true,
    text: [
      budget.counts === 'metered' ? t('estimateMetered') : t('estimate'),
      ...(month.unpriced > 0 ? [t('unpriced', { tokens: short(month.unpriced, locale) })] : []),
    ].join(locale === 'zh-CN' ? '' : ' '),
  })
  return blocks
}

kettu.on('view.data', async ({ view, locale }) => {
  const data = await spending()
  if (view === 'card') return { blocks: [figures(data, locale)], refreshSeconds: 300 }
  return { blocks: page(data, locale), refreshSeconds: 60 }
})

kettu.on('slot.item', async ({ locale }) => itemOf(await spending(), locale))
kettu.on('action.run', () => ({ open: { view: 'budget' } }))
kettu.on('system.notificationClicked', () => kettu.call('ui.openView', 'budget'))
kettu.on('background.wake', check)
kettu.on('settings.changed', async () => {
  await check()
  await kettu.call('views.refresh')
})
