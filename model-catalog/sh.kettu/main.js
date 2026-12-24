// @ts-check

// Reads the public list of models.dev (MIT licence): one file with every model, and one with every
// provider and what it asks for each of them. Nothing but the two requests is sent. What is needed
// of both is kept in the plugin's storage, and read again when it is half a day old and used.

/** @typedef {import('../../types/index.d.ts').PageBlock} PageBlock */
/** @typedef {import('../../types/index.d.ts').PageViewData} PageData */
/** In US dollars for a million tokens; -1 when the list does not say. @typedef {{ in: number, out: number, read: number, write: number, over?: { size: number, in: number, out: number } }} Price */
/** @typedef {{ name: string, score: number, metric: string, by: string, at: string }} Mark */
/**
 * @typedef {object} Model
 * @property {string} id As maker/model.
 * @property {string} name
 * @property {string} maker
 * @property {string} about
 * @property {string} kind
 * @property {string[]} takes What it reads: text, image, pdf, audio, video.
 * @property {string[]} gives
 * @property {boolean} reasoning
 * @property {boolean} tools
 * @property {boolean} open Whether its weights are public.
 * @property {string} license
 * @property {number} context
 * @property {number} output
 * @property {string} released
 * @property {string} cutoff
 * @property {boolean} old Its maker is taking it away.
 * @property {Mark[]} marks
 * @property {Price | null} price
 * @property {string} at The provider the price is of.
 * @property {number} offers How many providers have it.
 */
/** @typedef {{ provider: string, id: string, price: Price | null, context: number, output: number, old: boolean }} Offer */
/** @typedef {{ at: number, tag: string, parts: number, modelParts: number, providers: Record<string, string> }} State */

const SOURCE = 'https://models.dev'
const HOUR = 3_600_000
const FRESH = 12 * HOUR
/** After a failure it is not tried again before this. */
const AGAIN = 60_000
/** Offers in one value of the storage, which holds 1 MB. */
const PART = 2500
/** And how many models, also in one message to a page. */
const MODELS = 500
/** The longest text one provider may take; the largest has 0.4 MB. */
const MOST_PROVIDER = 4_000_000

/** The providers whose price is the maker's own, where they are not called the same. @type {Record<string, string[]>} */
const OWN = {
  zhipuai: ['zai', 'zhipuai'],
  'bytedance-seed': ['byteplus', 'volcengine'],
  amazon: ['amazon-bedrock'],
  tencent: ['tencent-tokenhub'],
  microsoft: ['azure'],
}
/** Makers that are no provider themselves, or are written in another way there. @type {Record<string, string>} */
const MAKERS = {
  zhipuai: 'Zhipu AI', 'bytedance-seed': 'ByteDance Seed', amazon: 'Amazon', tencent: 'Tencent', microsoft: 'Microsoft', google: 'Google', openai: 'OpenAI',
  alibaba: 'Alibaba', moonshotai: 'Moonshot AI', deepseek: 'DeepSeek', minimax: 'MiniMax', xai: 'xAI', nvidia: 'NVIDIA', meta: 'Meta', mistral: 'Mistral',
  inclusionai: 'inclusionAI', baidu: 'Baidu', ibm: 'IBM', ai21: 'AI21', nousresearch: 'Nous Research', openbmb: 'OpenBMB', stepfun: 'StepFun', xiaomi: 'Xiaomi', meituan: 'Meituan',
}
const ownOf = (/** @type {string} */ maker) => OWN[maker] ?? [maker]

// What the list says is not ours: every field is taken only as the kind it should be.

const line = (/** @type {unknown} */ value, /** @type {number} */ most) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, most) : '')
const amount = (/** @type {unknown} */ value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : -1)
const count = (/** @type {unknown} */ value) => Math.max(0, Math.round(amount(value)))
const day = (/** @type {unknown} */ value) => (typeof value === 'string' && /^\d{4}(?:-\d\d){0,2}$/.test(value) ? value : '')
/** @param {unknown} value @returns {Record<string, any>} */
const record = (value) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {})
/** @param {unknown} value @returns {string[]} */
const strings = (value) => (Array.isArray(value) ? value.filter((one) => typeof one === 'string').slice(0, 10) : [])

/** @param {unknown} given @returns {Price | null} */
function priceOf(given) {
  const cost = record(given)
  const price = { in: amount(cost.input), out: amount(cost.output), read: amount(cost.cache_read), write: amount(cost.cache_write) }
  if (price.in < 0 || price.out < 0) return null
  const [tier] = (Array.isArray(cost.tiers) ? cost.tiers : []).map(record).filter(({ tier: at }) => record(at).type === 'context' && amount(record(at).size) > 0)
  return tier && amount(tier.input) >= 0 && amount(tier.output) >= 0 ? { ...price, over: { size: tier.tier.size, in: tier.input, out: tier.output } } : price
}

/** @param {string} id @param {Record<string, any>} given @returns {Model} */
function modelOf(id, given) {
  const { input, output } = record(given.modalities)
  const { context, output: longest } = record(given.limit)
  return {
    id,
    name: line(given.name, 120) || id,
    maker: id.split('/')[0],
    about: line(given.description, 400),
    kind: line(given.type, 30) || 'chat',
    takes: strings(input),
    gives: strings(output),
    reasoning: given.reasoning === true,
    tools: given.tool_call === true,
    open: given.open_weights === true,
    license: line(given.license, 60),
    context: count(context),
    output: count(longest),
    released: day(given.release_date),
    cutoff: day(given.knowledge),
    old: false,
    marks: (Array.isArray(given.benchmarks) ? given.benchmarks : []).map(record).flatMap((mark) => {
      const name = line(mark.name, 80)
      return name && typeof mark.score === 'number' ? [{ name, score: mark.score, metric: line(mark.metric, 40), by: line(mark.variant, 80), at: day(mark.date) }] : []
    }).slice(0, 20),
    price: null,
    at: '',
    offers: 0,
  }
}

const refused = (/** @type {number} */ status, /** @type {string} */ what) => new Error(`models.dev answered ${status} for ${what}`)

/** @param {string} handle @param {(text: string) => void} take */
async function drain(handle, take) {
  const last = Date.now() + 120_000
  for (;;) {
    const { data, done } = await kettu.call('network.read', handle)
    try {
      if (data) take(data)
      if (Date.now() > last && !done) throw new Error('models.dev is too slow')
    } catch (error) {
      if (!done) await kettu.call('network.close', handle)
      throw error
    }
    if (done) return
  }
}

/**
 * Takes the file of the providers apart while it arrives: at 7 MB it is too large to be read as one.
 * Each provider starts with its ID, once as the key and once as the first field, and its variables.
 * @param {(id: string, provider: Record<string, any>) => void} each
 */
function providersIn(each) {
  const MIDDLE = '","env":['
  let rest = ''
  let looked = 0
  let id = ''
  const give = (/** @type {string} */ text) => {
    const provider = JSON.parse(text)
    each(id, record(provider))
  }
  return {
    take(/** @type {string} */ text) {
      rest += text
      for (;;) {
        const middle = rest.indexOf(MIDDLE, looked)
        if (middle < 0) break
        looked = middle + MIDDLE.length
        const field = rest.lastIndexOf('{"id":"', middle)
        const next = field < 0 ? '' : rest.slice(field + 7, middle)
        const start = field - next.length - 3
        if (!next || start < 0 || !rest.startsWith(`"${next}":{"id":"${next}"`, start)) continue
        // Between two of them stands a comma.
        if (id) give(rest.slice(0, start - 1))
        id = next
        rest = rest.slice(field)
        looked = middle - field + MIDDLE.length
      }
      looked = Math.max(looked, rest.length - MIDDLE.length)
      if (rest.length > MOST_PROVIDER) throw new Error('The list of models.dev is written in a way this plugin does not know')
    },
    end() {
      const end = rest.lastIndexOf('}')
      if (!id || end < 0) throw new Error('The list of models.dev is written in a way this plugin does not know')
      give(rest.slice(0, end))
    },
  }
}

/** @type {Map<string, Model>} */
let models = new Map()
/** By the model's ID. @type {Map<string, Offer[]>} */
let offers = new Map()
/** @type {State | null} */
let state = null
let failure = ''
let tried = 0
/** @type {Promise<void> | null} */
let working = null

const providerName = (/** @type {string} */ id) => state?.providers[id] ?? id
const makerName = (/** @type {string} */ id) => MAKERS[id] ?? state?.providers[id] ?? id.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
/** What a usual call costs: three times as much is read as written. */
const usual = (/** @type {Price} */ price) => price.in * 3 + price.out
const isFree = (/** @type {Price} */ price) => price.in === 0 && price.out === 0

/** Whose price to show for a model: its maker's, that of a large router, or one in the middle. @param {Model} model @param {Offer[]} all */
function settlePrice(model, all) {
  model.offers = new Set(all.map(({ provider }) => provider)).size
  const own = ownOf(model.maker)
  model.old = all.some(({ provider, old }) => old && own.includes(provider)) && !all.some(({ provider, old }) => !old && own.includes(provider))
  const priced = all.filter(({ price, old }) => price && (!old || model.old))
  const paid = priced.filter(({ price }) => price && !isFree(price))
  const byPrice = [...paid].sort((a, b) => usual(/** @type {Price} */ (a.price)) - usual(/** @type {Price} */ (b.price)))
  const chosen =
    [...own, 'openrouter', 'vercel'].map((id) => paid.find(({ provider }) => provider === id)).find(Boolean) ?? byPrice[Math.floor((byPrice.length - 1) / 2)] ?? priced[0]
  model.price = chosen?.price ?? null
  model.at = chosen?.provider ?? ''
}

/** @param {any[]} all */
const inParts = (all) => Array.from({ length: Math.max(1, Math.ceil(all.length / MODELS)) }, (_none, part) => all.slice(part * MODELS, (part + 1) * MODELS))

/** @returns {Promise<Map<string, Model>>} */
async function fetchModels() {
  const { status, handle } = await kettu.call('network.open', `${SOURCE}/models.json`, { headers: { accept: 'application/json' }, timeoutMs: 60_000 })
  let text = ''
  await drain(handle, (part) => {
    text += part
    if (text.length > MOST_PROVIDER) throw new Error('The list of models.dev is too long')
  })
  if (status !== 200) throw refused(status, 'the models')
  /** @type {Map<string, Model>} */
  const all = new Map()
  for (const [id, given] of Object.entries(record(JSON.parse(text)))) if (id.includes('/') && id.length <= 200) all.set(id, modelOf(id, record(given)))
  if (all.size === 0) throw new Error('The list of models.dev is empty')
  return all
}

async function fetchList() {
  const { status, headers, handle } = await kettu.call('network.open', `${SOURCE}/api.json`, {
    headers: { accept: 'application/json', ...(state?.tag && models.size > 0 ? { 'if-none-match': state.tag } : {}) },
    timeoutMs: 60_000,
  })
  if (status === 304 && state) {
    await kettu.call('network.close', handle)
    state = { ...state, at: Date.now() }
    await kettu.call('storage.set', 'state', state)
    return
  }
  if (status !== 200) {
    await kettu.call('network.close', handle)
    throw refused(status, 'the providers')
  }
  // The models come first, so that of each provider only what is needed has to be kept.
  const all = await fetchModels().catch(async (error) => {
    await kettu.call('network.close', handle)
    throw error
  })
  const known = new Map([...all.keys()].map((id) => [id.toLowerCase(), id]))
  /** @type {Map<string, Offer[]>} */
  const byModel = new Map()
  /** @type {Record<string, string>} */
  const providers = {}
  const reader = providersIn((provider, about) => {
    providers[provider] = line(about.name, 60) || provider
    for (const [key, value] of Object.entries(record(about.models))) {
      const given = record(value)
      const named = line(given.canonical_model_id, 200)
      // Some say which model it is, some are only called the same.
      const id = [named, key, `${provider}/${key}`].map((one) => known.get(one.toLowerCase())).find(Boolean) ?? named
      if (!id.includes('/')) continue
      if (!all.has(id)) {
        // One that is not among the models is taken from its maker.
        if (!given.name || !ownOf(id.split('/')[0]).includes(provider)) continue
        all.set(id, modelOf(id, given))
        known.set(id.toLowerCase(), id)
      }
      const { context, output } = record(given.limit)
      const offer = { provider, id: line(key, 200), price: priceOf(given.cost), context: count(context), output: count(output), old: given.status === 'deprecated' }
      const others = byModel.get(id)
      if (others) others.push(offer)
      else byModel.set(id, [offer])
    }
  })
  await drain(handle, reader.take)
  reader.end()
  for (const model of all.values()) settlePrice(model, byModel.get(model.id) ?? [])

  models = all
  offers = byModel
  const rows = [...byModel].flatMap(([id, some]) => some.map((offer) => [id, offer]))
  const parts = Math.ceil(rows.length / PART)
  // The state is written last: until then what was there before counts.
  for (let part = 0; part < parts; part += 1) await kettu.call('storage.set', `offers:${part}`, rows.slice(part * PART, (part + 1) * PART))
  const several = inParts([...all.values()])
  for (const [part, some] of several.entries()) await kettu.call('storage.set', `models:${part}`, some)
  state = { at: Date.now(), tag: line(headers.etag, 200), parts, modelParts: several.length, providers }
  await kettu.call('storage.set', 'state', state)
}

const kept = (async () => {
  const saved = /** @type {State | null} */ (await kettu.call('storage.get', 'state'))
  if (!saved) return
  /** @type {Model[]} */
  const list = []
  for (let part = 0; part < saved.modelParts; part += 1) list.push(...(/** @type {Model[] | null} */ (await kettu.call('storage.get', `models:${part}`)) ?? []))
  /** @type {Map<string, Offer[]>} */
  const byModel = new Map()
  for (let part = 0; part < saved.parts; part += 1) {
    const rows = /** @type {[string, Offer][] | null} */ (await kettu.call('storage.get', `offers:${part}`))
    for (const [id, offer] of rows ?? []) {
      const others = byModel.get(id)
      if (others) others.push(offer)
      else byModel.set(id, [offer])
    }
  }
  models = new Map(list.map((model) => [model.id, model]))
  offers = byModel
  state = saved
})()

/** Reads the list again when it is old, or when it is asked for. @param {boolean} [now] @returns {Promise<void> | null} */
function renew(now = false) {
  if (working) return working
  const age = Date.now() - (state?.at ?? 0)
  if (models.size > 0 && !now && age < FRESH) return null
  if (!now && Date.now() - tried < AGAIN) return null
  tried = Date.now()
  working = (async () => {
    try {
      await fetchList()
      failure = ''
    } catch (error) {
      failure = String(/** @type {any} */ (error)?.message ?? error)
      console.warn(`The list could not be read: ${failure}`)
    }
    working = null
    await tellPages()
    await kettu.call('views.refresh')
  })()
  return working
}

// ---- The page

/** @param {{ view: string, frame?: string }} to */
async function tellPages(to = { view: 'catalog' }) {
  // Taken now, so that all parts tell of the same moment.
  const about = { type: 'models', round: (round += 1), at: state?.at ?? 0, busy: working !== null, failure }
  const several = inParts([...models.values()].map((model) => ({ ...model, by: makerName(model.maker), at: model.at && providerName(model.at) })))
  for (const [part, some] of several.entries()) await kettu.call('ui.postMessage', { ...about, part, parts: several.length, models: some }, to)
}
let round = 0

/** The cheapest first; those without a price come last. @param {string} id */
const offersOf = (id) =>
  [...(offers.get(id) ?? [])].sort((a, b) => Number(!a.price) - Number(!b.price) || Number(a.old) - Number(b.old) || (a.price && b.price ? usual(a.price) - usual(b.price) : 0) || a.provider.localeCompare(b.provider))

kettu.on('ui.message', async ({ frame, message }) => {
  const said = record(message)
  const to = { view: 'catalog', frame }
  await kept
  if (said.type === 'open') {
    const look = await kettu.call('storage.get', 'look')
    await kettu.call('ui.postMessage', { type: 'look', look }, to)
    void renew()
    await tellPages(to)
  } else if (said.type === 'offers' && typeof said.id === 'string') {
    const list = offersOf(said.id).map((offer) => ({ ...offer, name: providerName(offer.provider) }))
    await kettu.call('ui.postMessage', { type: 'offers', id: said.id, offers: list }, to)
  } else if (said.type === 'renew') {
    void renew(true)
    await tellPages(to)
  } else if (said.type === 'look') {
    await kettu.call('storage.set', 'look', said.look ?? null)
  }
})

// ---- Finding

const plain = (/** @type {string} */ text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
/** Every word has to be there, in any order. @param {Model} model @param {string} query */
function matches(model, query) {
  const text = ` ${plain(`${model.name} ${model.id} ${makerName(model.maker)}`)}`
  return plain(query).split(' ').every((word) => text.includes(word))
}
/** @type {Record<string, (model: Model) => boolean>} */
const NEEDS = {
  reasoning: ({ reasoning }) => reasoning,
  tools: ({ tools }) => tools,
  images: ({ takes }) => takes.includes('image'),
  pdf: ({ takes }) => takes.includes('pdf'),
  audio: ({ takes }) => takes.includes('audio'),
  video: ({ takes }) => takes.includes('video'),
  'open weights': ({ open }) => open,
}
/** The words an agent may use for them. @type {Record<string, string>} */
const ALSO = { image: 'images', vision: 'images', tool: 'tools', 'tool calls': 'tools', 'function calling': 'tools', thinking: 'reasoning', open: 'open weights', 'open source': 'open weights', pdfs: 'pdf' }

/** Whether it has a price (0), is free (1) or has none (2). @param {Model} model */
const costs = ({ price }) => (!price ? 2 : usual(price) === 0 ? 1 : 0)
/** @type {Record<string, (a: Model, b: Model) => number>} */
const SORTS = {
  newest: (a, b) => b.released.localeCompare(a.released) || a.name.localeCompare(b.name),
  // What is free somewhere says little about what a model costs, so it comes after what is paid for.
  cheapest: (a, b) => costs(a) - costs(b) || (a.price && b.price ? usual(a.price) - usual(b.price) : 0) || b.released.localeCompare(a.released),
  context: (a, b) => b.context - a.context || b.released.localeCompare(a.released),
}

/** Waits for the list when there is none yet. */
async function ready() {
  await kept
  const work = renew()
  if (work && (models.size === 0 || Date.now() - (state?.at ?? 0) > 7 * 24 * HOUR)) await work
  if (models.size === 0) throw new Error(`The list of models could not be read from models.dev${failure ? ` (${failure})` : ''}. This computer may be offline.`)
}

/** @param {Price | null} price */
const costFor = (price) =>
  price
    ? {
        input: price.in,
        output: price.out,
        ...(price.read >= 0 ? { cache_read: price.read } : {}),
        ...(price.write >= 0 ? { cache_write: price.write } : {}),
        ...(price.over ? { above_tokens: price.over.size, input_above: price.over.in, output_above: price.over.out } : {}),
      }
    : 'unknown'
/** @param {Model} model */
const abilities = (model) => Object.keys(NEEDS).filter((need) => NEEDS[need](model))
/** @param {Model} model */
const factsFor = (model) => ({
  id: model.id,
  name: model.name,
  maker: makerName(model.maker),
  released: model.released,
  context: model.context,
  max_output: model.output,
  abilities: abilities(model),
  ...(model.old ? { deprecated: true } : {}),
})
const listDate = () => new Date(state?.at ?? 0).toISOString().slice(0, 10)
const PRICES = 'US dollars for a million tokens'

/** @param {string} wanted */
function findProvider(wanted) {
  const ids = Object.keys(state?.providers ?? {})
  const asked = plain(wanted)
  const found = ids.find((id) => plain(id) === asked) ?? ids.find((id) => plain(providerName(id)) === asked) ?? ids.find((id) => ` ${plain(`${id} ${providerName(id)}`)} `.includes(` ${asked} `))
  if (!found) throw new Error(`models.dev has no provider "${wanted.slice(0, 60)}".`)
  return found
}

exports.find_models = async (
  /** @type {{ query?: string, needs?: string, min_context?: number, max_input_price?: number, max_output_price?: number, provider?: string, kind?: string, sort?: string, limit?: number }} */ {
    query = '', needs = '', min_context: least = 0, max_input_price: mostIn, max_output_price: mostOut, provider, kind = 'chat', sort = 'newest', limit = 15,
  } = {},
) => {
  await ready()
  const wanted = needs.split(',').map((need) => plain(need)).filter(Boolean).map((need) => ALSO[need] ?? need)
  const odd = wanted.find((need) => !NEEDS[need])
  if (odd) throw new Error(`"${odd}" is not known. These are: ${Object.keys(NEEDS).join(', ')}.`)
  const at = provider?.trim() ? findProvider(provider) : ''
  const found = [...models.values()].flatMap((model) => {
    if (model.kind !== kind || model.context < least || !matches(model, query) || !wanted.every((need) => NEEDS[need](model))) return []
    const offer = at ? offersOf(model.id).find((one) => one.provider === at) : undefined
    if (at && !offer) return []
    const priced = offer ? { ...model, price: offer.price, at, context: offer.context || model.context, output: offer.output || model.output } : model
    const { price } = priced
    if ((mostIn !== undefined && !(price && price.in <= mostIn)) || (mostOut !== undefined && !(price && price.out <= mostOut))) return []
    return [{ model: priced, id: offer?.id }]
  })
  found.sort((a, b) => Number(a.model.old) - Number(b.model.old) || (SORTS[sort] ?? SORTS.newest)(a.model, b.model))
  return {
    list_of: listDate(),
    prices_in: PRICES,
    found: found.length,
    models: found.slice(0, Math.min(50, Math.max(1, limit))).map(({ model, id }) => ({
      ...factsFor(model),
      price: costFor(model.price),
      ...(model.at ? { price_at: model.at } : {}),
      ...(id ? { model_id_there: id } : {}),
    })),
    ...(found.length === 0 ? { note: 'Nothing matches. Try fewer words or needs.' } : { note: 'IDs differ between providers: model_details has the one each of them uses.' }),
  }
}

/** @param {string} wanted */
function findModel(wanted) {
  const asked = wanted.trim().toLowerCase()
  const all = [...models.values()].sort(SORTS.newest)
  const exact = all.find(({ id }) => id.toLowerCase() === asked) ?? all.find(({ id }) => id.toLowerCase().split('/').slice(1).join('/') === asked)
  if (exact) return exact
  const named = all.find(({ name }) => plain(name) === plain(wanted)) ?? all.find(({ id }) => plain(id.split('/').slice(1).join(' ')) === plain(wanted))
  if (named) return named
  for (const [id, some] of offers) if (some.some((offer) => offer.id.toLowerCase() === asked)) return /** @type {Model} */ (models.get(id))
  const near = all.filter((model) => matches(model, wanted))
  if (near.length === 1) return near[0]
  const some = near.slice(0, 10).map(({ id }) => id).join(', ')
  throw new Error(some ? `Several models match "${wanted.slice(0, 80)}": ${some}. Give the ID of one.` : `There is no model "${wanted.slice(0, 80)}" on the list. find_models searches it.`)
}

exports.model_details = async (/** @type {{ model: string, provider?: string }} */ { model: wanted, provider }) => {
  await ready()
  const model = findModel(wanted)
  const at = provider?.trim() ? findProvider(provider) : ''
  const all = offersOf(model.id)
  const some = at ? all.filter((offer) => offer.provider === at) : all
  const own = all.filter((offer) => ownOf(model.maker).includes(offer.provider))
  const shown = at ? some : [...own, ...some.filter((offer) => !own.includes(offer))].slice(0, 30)
  return {
    list_of: listDate(),
    prices_in: PRICES,
    ...factsFor(model),
    about: model.about,
    kind: model.kind,
    takes: model.takes,
    gives: model.gives,
    ...(model.cutoff ? { knowledge_cutoff: model.cutoff } : {}),
    ...(model.license ? { license: model.license } : {}),
    benchmarks: model.marks.map(({ name, score, metric, by, at: when }) => ({ name, score, ...(metric ? { metric } : {}), ...(by ? { by } : {}), ...(when ? { date: when } : {}) })),
    providers: shown.map((offer) => ({
      provider: offer.provider,
      model_id: offer.id,
      price: costFor(offer.price),
      ...(offer.context && offer.context !== model.context ? { context: offer.context } : {}),
      ...(offer.output && offer.output !== model.output ? { max_output: offer.output } : {}),
      ...(offer.old ? { deprecated: true } : {}),
    })),
    ...(shown.length < some.length ? { more_providers: some.length - shown.length } : {}),
    ...(at && some.length === 0 ? { note: `${providerName(at)} does not have this model.` } : {}),
  }
}

// ---- The plain pages, for where the page of its own is not shown

/** @type {Record<'en' | 'zh-CN', Record<string, string>>} */
const TEXT = {
  en: {
    find: 'Find', words: 'Name, maker or ID', model: 'Model', context: 'Context', output: 'Max output', in: 'Input', out: 'Output', released: 'Released', reading: 'Reading the list…', none: 'No model matches',
    failed: 'The list could not be read', failedText: 'It comes from models.dev. This computer may be offline.', again: 'Try again', details: 'Details', prices: 'Prices', provider: 'Provider', id: 'Model ID', cutoff: 'Knowledge until',
    abilities: 'Abilities', license: 'Licence', gone: 'This model is no longer on the list', source: 'From models.dev, {date}. Prices are in US dollars for a million tokens.', reasoning: 'Reasoning', tools: 'Tools', images: 'Images', pdf: 'PDF', audio: 'Audio', video: 'Video', 'open weights': 'Open weights',
  },
  'zh-CN': {
    find: '查找', words: '名称、厂商或 ID', model: '模型', context: '上下文', output: '最大输出', in: '输入', out: '输出', released: '发布日期', reading: '正在读取列表…', none: '没有匹配的模型',
    failed: '列表读取失败', failedText: '数据来自 models.dev，这台电脑可能没有联网。', again: '重试', details: '详情', prices: '价格', provider: '服务商', id: '模型 ID', cutoff: '知识截止',
    abilities: '能力', license: '许可', gone: '列表里已经没有这个模型', source: '数据来自 models.dev，{date}。价格单位为美元 / 百万 Token。', reasoning: '推理', tools: '工具调用', images: '图片', pdf: 'PDF', audio: '音频', video: '视频', 'open weights': '开放权重',
  },
}
/** @param {string} locale */
const words = (locale) => (/** @type {string} */ key, /** @type {Record<string, string>} */ values = {}) =>
  (locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => values[name] ?? '')
const ROWS = 50
let lookedFor = ''

/** $0.30 rather than $0.3, but $4 rather than $4.00. @param {number} value */
function money(value) {
  const short = String(Number(value.toFixed(value < 0.1 ? 4 : value < 1 ? 3 : 2)))
  return `$${/\.\d$/.test(short) ? `${short}0` : short}`
}
/** @param {Price | null} price @param {'in' | 'out'} side */
const cell = (price, side) => (price ? money(price[side]) : '–')

/** @param {string} locale @param {number} page @returns {PageData} */
function plainList(locale, page) {
  const say = words(locale)
  const found = [...models.values()].filter((model) => model.kind === 'chat' && matches(model, lookedFor)).sort(SORTS.newest)
  const at = Math.min(page, Math.max(1, Math.ceil(found.length / ROWS)))
  /** @type {PageBlock[]} */
  const blocks = []
  if (failure) blocks.push({ type: 'notice', tone: 'warning', title: say('failed'), text: say('failedText'), actions: [{ id: 'again', label: say('again') }] })
  if (models.size === 0) return { blocks: failure ? blocks : [{ type: 'text', muted: true, text: say('reading') }] }
  blocks.push(
    { type: 'form', id: 'find', fields: [{ key: 'query', type: 'text', label: say('words'), value: lookedFor }], submit: { id: 'find', label: say('find') } },
    {
      type: 'table',
      id: 'models',
      columns: [
        { key: 'name', label: say('model') },
        { key: 'context', label: say('context'), format: 'compact' },
        { key: 'in', label: say('in'), align: 'end' },
        { key: 'out', label: say('out'), align: 'end' },
        { key: 'released', label: say('released') },
      ],
      rows: found.slice((at - 1) * ROWS, at * ROWS).map((model) => ({
        id: model.id,
        cells: { name: { value: model.name, note: makerName(model.maker) }, context: model.context, in: cell(model.price, 'in'), out: cell(model.price, 'out'), released: model.released },
        actions: [{ id: 'details', label: say('details'), open: { view: 'model', params: { id: model.id } } }],
      })),
      paging: { page: at, pages: Math.max(1, Math.ceil(found.length / ROWS)), total: found.length },
      empty: { title: say('none') },
    },
    { type: 'text', muted: true, text: say('source', { date: listDate() }) },
  )
  return { blocks }
}

/** @param {string} locale @param {string} id @returns {PageData} */
function plainModel(locale, id) {
  const say = words(locale)
  const model = models.get(id)
  if (!model) return { blocks: [{ type: 'empty', icon: 'search', title: say(models.size === 0 ? 'reading' : 'gone') }] }
  return {
    blocks: [
      { type: 'heading', level: 1, text: model.name, description: makerName(model.maker) },
      ...(model.about ? [/** @type {PageBlock} */ ({ type: 'text', text: model.about })] : []),
      {
        type: 'fields',
        items: [
          { label: 'ID', value: model.id, mono: true },
          { label: say('context'), value: model.context },
          { label: say('output'), value: model.output },
          { label: say('released'), value: model.released || '–' },
          ...(model.cutoff ? [{ label: say('cutoff'), value: model.cutoff }] : []),
          { label: say('abilities'), value: abilities(model).map((need) => say(need)).join(locale === 'zh-CN' ? '、' : ', ') || '–' },
          ...(model.license ? [{ label: say('license'), value: model.license }] : []),
        ],
      },
      {
        type: 'table',
        id: 'offers',
        title: say('prices'),
        columns: [
          { key: 'provider', label: say('provider') },
          { key: 'in', label: say('in'), align: 'end' },
          { key: 'out', label: say('out'), align: 'end' },
          { key: 'id', label: say('id'), mono: true },
        ],
        rows: offersOf(id).slice(0, 300).map((offer, index) => ({ id: String(index), cells: { provider: providerName(offer.provider), in: cell(offer.price, 'in'), out: cell(offer.price, 'out'), id: offer.id } })),
      },
      { type: 'text', muted: true, text: say('source', { date: listDate() }) },
    ],
  }
}

kettu.on('view.data', async ({ view, params, locale, tables }) => {
  await kept
  void renew()
  return view === 'model' ? plainModel(locale, params.id ?? '') : plainList(locale, tables?.models?.page ?? 1)
})
kettu.on('view.action', async ({ action, values }) => {
  await kept
  if (action === 'again') await renew(true)
  if (action === 'find') lookedFor = typeof values?.query === 'string' ? values.query.slice(0, 200) : ''
})
kettu.on('action.run', () => ({ open: { view: 'catalog' } }))
