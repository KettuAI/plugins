// @ts-check

// Reads text with the voices of the computer: `say` on macOS, System.Speech on Windows and
// espeak-ng or Speech Dispatcher on Linux. The text goes to the program's input, never into its
// command line, and nothing leaves the computer.

/** @typedef {'mac' | 'windows' | 'linux'} System */
/** @typedef {'zh' | 'ja' | 'ko' | 'other'} Language */
/** @typedef {{ name: string, locale: string, language: Language }} Voice */
/** @typedef {{ text: string, about: string }} Job */

/** @type {Record<'en' | 'zh-CN', Record<string, string>>} */
const TEXT = {
  en: {
    speaking: 'Reading aloud',
    stop: 'Click to stop',
    waiting: '{count} more to read',
    onlyCode: 'This reply is code, so there is nothing to read aloud.',
    empty: 'There is nothing to read aloud here.',
    none: 'No program to read aloud was found. Install espeak-ng or speech-dispatcher.',
    failed: 'Could not read it aloud: {why}',
    nothing: 'Nothing is being read aloud',
    stopped: 'Stopped reading aloud',
    zh: 'Chinese',
    ja: 'Japanese',
    ko: 'Korean',
    other: 'Other',
    use: 'Use this voice',
    try: 'Try it',
    auto: 'Choose for me',
    using: 'In use',
    now: '{language} text will be read by {name}',
    chosen: 'Your computer’s best voice will be used again',
    noVoices: 'No voices to choose from',
    noVoicesText: 'On Linux the language of the text decides the voice.',
    from: '{title}.',
  },
  'zh-CN': {
    speaking: '正在朗读',
    stop: '点击停止',
    waiting: '还有 {count} 条待朗读',
    onlyCode: '这条回复是代码，没有朗读。',
    empty: '这里没有可以朗读的文字。',
    none: '没有找到可以朗读的程序，请安装 espeak-ng 或 speech-dispatcher。',
    failed: '朗读失败：{why}',
    nothing: '当前没有在朗读',
    stopped: '已停止朗读',
    zh: '中文',
    ja: '日语',
    ko: '韩语',
    other: '其他语言',
    use: '使用这个声音',
    try: '试听',
    auto: '自动选择',
    using: '使用中',
    now: '{language}内容将由 {name} 朗读',
    chosen: '已恢复自动选择声音',
    noVoices: '没有可以选择的声音',
    noVoicesText: 'Linux 上会按文字的语言自动选择声音。',
    from: '{title}。',
  },
}

/** What each language says when its voice is tried. @type {Record<Language, string>} */
const SAMPLES = {
  zh: '你好，回复读出来就是这个声音。',
  ja: 'こんにちは。返信はこの声で読み上げます。',
  ko: '안녕하세요. 답장은 이 목소리로 읽어 드립니다.',
  other: 'Hello. This is how a reply will sound.',
}
/** @type {Language[]} */
const LANGUAGES = ['zh', 'ja', 'ko', 'other']
/** Voices made for the language they speak; the others of macOS sound like toys beside them. */
const NATIVE = /^(tingting|meijia|sinji|kyoko|o-ren|yuna|yu-shu|li-mu|lili|lilian|han|yue)\b/i
const FINE = /premium|enhanced|高音质|优化音质|高品質|増強|拡張/i
const MOST_WAITING = 10

/** @param {string} locale */
const words = (locale) => {
  const table = locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en
  return (/** @type {string} */ key, /** @type {Record<string, string | number>} */ values = {}) =>
    table[key].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))
}
/** @param {any} error */
const reason = (error) => String(error?.message ?? error)

// ---- What is worth hearing

/** The last part of a path, without the line it names. @param {string} path */
const lastPart = (path) => (path.replace(/[/\\]+$/, '').split(/[/\\]/).pop() ?? '').replace(/(:\d+)+$/, '')

/** Code in a sentence: a name is read, a command or an expression is not. @param {string} code */
function inline(code) {
  const text = code.trim()
  if (/^[~.]?[\w@.-]*([/\\][\w@.+-]+)+[/\\]?(:\d+)*$/.test(text)) return ` ${lastPart(text)} `
  return /^[\p{L}\p{N}_.@#$-]{1,40}$/u.test(text) || (/\p{Script=Han}/u.test(text) && text.length <= 40) ? ` ${text} ` : ' '
}

/**
 * Markdown as it is read aloud: no code, tables, addresses or marks. `code` says that some was
 * left out.
 * @param {string} markdown
 * @returns {{ text: string, code: boolean }}
 */
function readable(markdown) {
  let code = false
  /** @type {string[]} */
  const kept = []
  /** @type {string | null} */
  let fence = null
  const lines = markdown.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, ' ').split('\n')
  for (const line of lines) {
    const mark = /^\s*(?:>\s*)*(`{3,}|~{3,}|\${2})/.exec(line)?.[1]
    if (fence !== null) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null
      continue
    }
    if (mark) {
      code = true
      const rest = line.slice(line.indexOf(mark) + mark.length)
      if (!rest.includes(mark)) fence = mark
      continue
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      code = true
      continue
    }
    if (/^\s*([-*_=]\s*){3,}$/.test(line) || /^\s*\[[^\]]+\]:\s/.test(line)) continue
    kept.push(line)
  }
  const text = kept
    .map((line) => {
      const said = line
        .replace(/^\s*(?:>\s*)+/, '')
        .replace(/^\s*#{1,6}\s+/, '')
        .replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[([^\]]*)\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, '$1')
        .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
        .replace(/(`+)([\s\S]*?)\1/g, (_all, _marks, inner) => inline(inner))
        .replace(/<?\b(?:https?|file|ftp):\/\/[^\s<>()（）「」，。；、]+>?/gi, ' ')
        .replace(/<\/?[a-z][^>]*>/gi, ' ')
        .replace(/(^|[\s(（「“"'：:，,])((?:~|\.{1,2})?(?:[/\\][\w@.+-]+){2,}[/\\]?(?::\d+)*|(?:[\w@.+-]+\/){2,}[\w@.+-]+(?::\d+)*)/g, (_all, before, path) => `${before}${lastPart(path)}`)
        .replace(/(\*\*\*|\*\*|~~|\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
        .replace(/\[\^[^\]]+\]/g, '')
        .replace(/\\([\\`*_{}[\]()#+.!~>|-])/g, '$1')
        .replace(/[\u{1F000}-\u{1FAFF}\u{2190}-\u{21FF}\u{2300}-\u{27BF}\u{2B00}-\u{2BFF}\uFE0F\u200D]/gu, ' ')
        .replace(/[ \t]+/g, ' ')
        .replace(/ (?=[，。；：、！？,.;:!?）)])/g, '')
        .trim()
      // A heading or a point of a list ends without a mark, so the voice would run into the next.
      if (!/[\p{L}\p{N}]/u.test(said)) return ''
      return /[\p{L}\p{N}）)”"'」]$/u.test(said) ? `${said}${/\p{Script=Han}/u.test(said) ? '。' : '.'}` : said
    })
    .filter(Boolean)
    .join('\n')
  return { text, code: code || (text === '' && /`/.test(markdown)) }
}

/** The language most of it is written in. @param {string} text @returns {Language} */
function languageOf(text) {
  const count = (/** @type {RegExp} */ of) => (text.match(of) ?? []).length
  const kana = count(/[\u3040-\u30ff]/g)
  const hangul = count(/[\uac00-\ud7af]/g)
  const han = count(/\p{Script=Han}/gu)
  if (hangul > han && hangul > 3) return 'ko'
  if (kana > 3 && kana * 4 > han) return 'ja'
  // One Chinese sign weighs as much as a word, and a voice of another language leaves it out.
  return han * 6 > count(/[A-Za-z]/g) * 0.5 && han > 0 ? 'zh' : 'other'
}

// ---- The computer's voices

/** @type {Promise<System> | null} */
let system = null
/** @returns {Promise<System>} */
async function detect() {
  try {
    const { stdout } = await kettu.call('process.run', { command: 'uname', args: ['-s'], timeoutMs: 10_000 })
    const name = stdout.trim()
    if (name === 'Darwin') return 'mac'
    return /linux|bsd/i.test(name) ? 'linux' : 'windows'
  } catch {
    return 'windows'
  }
}
const systemOf = () => (system ??= detect())

/** @param {string} script */
const powershell = (script) => ({
  command: 'powershell.exe',
  args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
})
const WINDOWS_VOICES = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$speech = New-Object System.Speech.Synthesis.SpeechSynthesizer
foreach ($voice in $speech.GetInstalledVoices()) { if ($voice.Enabled) { $voice.VoiceInfo.Name + "|" + $voice.VoiceInfo.Culture.Name } }`
const WINDOWS_SPEAK = `$reader = New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$text = $reader.ReadToEnd()
Add-Type -AssemblyName System.Speech
$speech = New-Object System.Speech.Synthesis.SpeechSynthesizer
if ($env:READ_ALOUD_VOICE) { $speech.SelectVoice($env:READ_ALOUD_VOICE) }
$speech.Rate = [int]$env:READ_ALOUD_RATE
$speech.Speak($text)`

/** @param {string} locale @returns {Language} */
function languageOfVoice(locale) {
  const start = locale.slice(0, 2).toLowerCase()
  if (start === 'zh' || locale.toLowerCase().startsWith('yue')) return 'zh'
  return start === 'ja' || start === 'ko' ? start : 'other'
}

/** @returns {Promise<Voice[]>} */
async function readVoices() {
  const on = await systemOf()
  if (on === 'linux') return []
  const answer = await kettu.call('process.run', {
    ...(on === 'mac' ? { command: 'say', args: ['-v', '?'] } : powershell(WINDOWS_VOICES)),
    timeoutMs: 30_000,
  })
  /** @type {Map<string, Voice>} */
  const found = new Map()
  for (const line of answer.stdout.split('\n')) {
    const parts = on === 'mac' ? /^(.+?)\s+([a-z]{2,3}_[A-Za-z0-9]+)\s+#/.exec(line) : /^(.+)\|([\w-]+)\s*$/.exec(line)
    if (parts) found.set(parts[1], { name: parts[1], locale: parts[2], language: languageOfVoice(parts[2]) })
  }
  return [...found.values()]
}
/** @type {Promise<Voice[]> | null} */
let voices = null
const voicesOf = () =>
  (voices ??= readVoices().catch((error) => {
    voices = null
    throw error
  }))

/** @returns {Promise<Partial<Record<Language, string>>>} */
const chosenVoices = async () => /** @type {any} */ (await kettu.call('storage.get', 'voices')) ?? {}

/** The voice for a language: the user's, else the best of the computer. @param {Language} language */
async function voiceFor(language) {
  const all = await voicesOf()
  const chosen = (await chosenVoices())[language]
  if (chosen && all.some(({ name }) => name === chosen)) return chosen
  // What the user set in the system's settings reads everything else.
  if (language === 'other') return null
  const rank = (/** @type {Voice} */ { name, locale }) =>
    (FINE.test(name) ? 0 : NATIVE.test(name) ? 1 : 2) + (language === 'zh' && !/CN/i.test(locale) ? 4 : 0)
  return all.filter((voice) => voice.language === language).sort((a, b) => rank(a) - rank(b))[0]?.name ?? null
}

/**
 * The program that reads, and whether it takes the text as its input.
 * @param {Language} language @param {string | null} voice @param {number} speed
 * @returns {Promise<import('../../types/index.d.ts').PluginProgram[]>} Each to try in turn.
 */
async function programs(language, voice, speed) {
  const on = await systemOf()
  if (on === 'mac') {
    const rate = speed === 1 ? [] : ['-r', String(Math.round(180 * speed))]
    return [{ command: 'say', args: [...(voice ? ['-v', voice] : []), ...rate, '-f', '-'] }]
  }
  if (on === 'windows') {
    const rate = { 0.8: -2, 1.25: 2, 1.5: 4, 2: 7 }[speed] ?? 0
    return [{ ...powershell(WINDOWS_SPEAK), env: { READ_ALOUD_VOICE: voice ?? '', READ_ALOUD_RATE: String(rate) } }]
  }
  const words = ['-s', String(Math.round(175 * speed)), '--stdin']
  const named = { zh: ['-v', 'cmn'], ja: ['-v', 'ja'], ko: ['-v', 'ko'], other: [] }[language]
  const spoken = { zh: ['-l', 'zh'], ja: ['-l', 'ja'], ko: ['-l', 'ko'], other: [] }[language]
  return [
    { command: 'espeak-ng', args: [...named, ...words] },
    { command: 'spd-say', args: ['--wait', '--pipe-mode', ...spoken, '-r', String(Math.round((speed - 1) * 60))] },
  ]
}

// ---- Reading

/** @type {{ id: string, command: string, job: Job, stopped: boolean, errors: string } | null} */
let playing = null
/** @type {Job[]} */
let waiting = []
/** Counts the user's choices: a program that starts after another one was made is ended at once. */
let turn = 0

async function show() {
  const say = words(await kettu.call('app.locale'))
  const detail = waiting.length > 0 ? `${say('waiting', { count: waiting.length })} · ${say('stop')}` : say('stop')
  await kettu.call('ui.setItem', 'speaking', playing ? { text: playing.job.about || say('speaking'), detail } : null)
}

/** @param {NonNullable<typeof playing>} run */
async function end(run) {
  run.stopped = true
  await kettu.call('process.kill', { id: run.id }).catch(() => {})
  // Speech Dispatcher reads in a program of its own, which goes on without the one that asked.
  if (run.command === 'spd-say') await kettu.call('process.run', { command: 'spd-say', args: ['--cancel'] }).catch(() => {})
}

/** Stops reading; true when something was read. */
async function stop() {
  turn += 1
  waiting = []
  const run = playing
  playing = null
  if (run) await end(run)
  await show()
  return run !== null
}

/** @param {Job} job @param {string} [voice] */
async function play(job, voice) {
  const mine = turn
  const say = words(await kettu.call('app.locale'))
  const speed = Number(await kettu.call('settings.get', 'speed')) || 1
  const language = languageOf(job.text)
  const all = await programs(language, voice ?? (await voiceFor(language).catch(() => null)), speed)
  for (const program of all) {
    if (mine !== turn) return
    let started
    try {
      started = await kettu.call('process.start', program)
    } catch {
      continue
    }
    const run = { id: started.id, command: program.command, job, stopped: false, errors: '' }
    if (mine !== turn) return void (await end(run))
    playing = run
    await kettu.call('process.write', { id: run.id, text: job.text, end: true })
    return void (await show())
  }
  waiting = []
  throw new Error((await systemOf()) === 'linux' ? say('none') : say('failed', { why: all[0].command }))
}

kettu.on('process.output', ({ id, stream, text }) => {
  if (playing?.id === id && stream === 'stderr') playing.errors = (playing.errors + text).slice(-300)
})
kettu.on('process.exit', async ({ id, exitCode }) => {
  if (playing?.id !== id) return
  const { stopped, errors } = playing
  playing = null
  if (!stopped && exitCode !== 0) {
    waiting = []
    const say = words(await kettu.call('app.locale'))
    await kettu.call('ui.toast', say('failed', { why: errors.trim().split('\n').pop() || `exit ${exitCode}` }), 'danger')
  }
  const next = waiting.shift()
  if (next) await play(next)
  else await show()
})

kettu.on('slot.run', async ({ slot, text = '', locale }) => {
  if (slot === 'statusbar.item') return void (await stop())
  if (slot !== 'message.action') return
  const say = words(locale)
  const { text: said, code } = readable(text)
  const same = playing?.job.text === said
  await stop()
  if (same) return
  if (!said) return { notice: say(code ? 'onlyCode' : 'empty') }
  await play({ text: said, about: '' })
})

kettu.on('action.run', async ({ action, locale }) => {
  if (action !== 'stop') return
  return { notice: words(locale)((await stop()) ? 'stopped' : 'nothing') }
})

kettu.on('session.turnEnded', async ({ session, outcome }) => {
  if (outcome !== 'end_turn' || session.parentId || session.archived) return
  if (!(await kettu.call('settings.get', 'auto'))) return
  const { turns } = await kettu.call('sessions.read', { id: session.id, limit: 1 })
  const { text, code } = readable(turns[turns.length - 1]?.assistant ?? '')
  const say = words(await kettu.call('app.locale'))
  if (!text && !code) return
  const about = (session.title ?? '').slice(0, 80)
  // Its session is named only when more than one is read, so it is clear which one speaks.
  const job = { text: text || say('onlyCode'), about }
  if (!playing) return void (await play(job))
  if (waiting.length < MOST_WAITING) waiting.push({ ...job, text: about ? `${say('from', { title: about })}\n${job.text}` : job.text })
  await show()
})

// ---- Voices

kettu.on('view.data', async ({ view, locale }) => {
  if (view !== 'voices') return
  const say = words(locale)
  const all = await voicesOf()
  if (all.length === 0) return { rows: [], empty: { title: say('noVoices'), description: say('noVoicesText') } }
  const chosen = await chosenVoices()
  /** @type {Partial<Record<Language, string | null>>} */
  const used = {}
  for (const language of LANGUAGES) used[language] = await voiceFor(language)
  const groups = LANGUAGES.filter((language) => all.some((voice) => voice.language === language))
  return {
    groups: groups.map((id) => ({ id, title: say(id) })),
    rows: groups.flatMap((language) =>
      all
        .filter((voice) => voice.language === language)
        .sort((a, b) => Number(b.name === used[language]) - Number(a.name === used[language]))
        .slice(0, 60)
        .map((voice) => ({
          id: voice.name.slice(0, 128),
          title: voice.name.slice(0, 200),
          end: voice.locale.replace('_', '-'),
          group: language,
          badges: voice.name === used[language] ? [{ text: say('using'), tone: /** @type {const} */ ('success') }] : [],
          actions: [
            { id: 'try', label: say('try'), icon: /** @type {const} */ ('play') },
            chosen[language] === voice.name
              ? { id: 'auto', label: say('auto'), icon: /** @type {const} */ ('sparkles') }
              : { id: 'use', label: say('use'), icon: /** @type {const} */ ('check') },
          ],
        })),
    ),
  }
})

kettu.on('view.action', async ({ view, action, row, locale }) => {
  if (view !== 'voices' || !row) return
  const say = words(locale)
  const voice = (await voicesOf()).find(({ name }) => name.slice(0, 128) === row)
  if (!voice) return
  if (action === 'try') {
    await stop()
    return void (await play({ text: SAMPLES[voice.language], about: '' }, voice.name))
  }
  const chosen = await chosenVoices()
  if (action === 'use') chosen[voice.language] = voice.name
  else delete chosen[voice.language]
  await kettu.call('storage.set', 'voices', chosen)
  await kettu.call('views.refresh', { view: 'voices' })
  return { notice: action === 'use' ? say('now', { language: say(voice.language), name: voice.name }) : say('chosen') }
})
