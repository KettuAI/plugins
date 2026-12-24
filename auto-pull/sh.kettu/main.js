// @ts-check

// Pulls the repositories the user chose, on a schedule. Kettu's own pull is by fast-forward only;
// what cannot be done that way is left as it is and said on the page. Nothing here stashes, merges,
// rebases, switches branches or throws a change away.

/** @typedef {import('../../types/index.d.ts').PageBlock} PageBlock */
/** @typedef {import('../../types/index.d.ts').PluginGitStatus} Status */
/** @typedef {{ id: string, project: string, name: string, in?: string }} Repo */
/**
 * @typedef {'pulled' | 'current' | 'changes' | 'conflicts' | 'diverged' | 'detached' | 'noUpstream' | 'operation' | 'busy' | 'gone' | 'failed'} Result
 */
/** @typedef {{ at: number, result: Result, commits?: number, branch?: string | null, detail?: string, pulledAt?: number }} Last */

/** @type {Record<'en' | 'zh-CN', Record<string, string>>} */
const TEXT = {
  en: {
    pulled: '{commits} new',
    current: 'Up to date',
    changes: 'Local changes',
    conflicts: 'Conflicts',
    diverged: 'Diverged',
    detached: 'No branch',
    noUpstream: 'Not published',
    operation: 'Unfinished merge',
    busy: 'Agent at work',
    gone: 'Not found',
    failed: 'Failed',
    pulledNote: 'Pulled {commits} commits',
    pulledOne: 'Pulled 1 commit',
    changesNote: '{commits} commits wait until your local changes are committed',
    conflictsNote: 'Some files have conflicts to resolve first',
    divergedNote: 'Both sides have commits the other has not, so this one is yours to join',
    detachedNote: 'A commit is checked out, not a branch',
    noUpstreamNote: 'The branch has no branch on the remote to follow',
    operationNote: 'A merge, rebase or cherry-pick waits to be finished',
    busyNote: 'Waits until the running session is done',
    goneNote: 'There is no repository in this folder any more',
    never: 'Waiting',
    repository: 'Repository',
    branch: 'Branch',
    state: 'State',
    checked: 'Checked',
    fresh: 'New commits',
    pullNow: 'Pull now',
    pullAll: 'Pull all now',
    stop: 'Stop pulling it',
    stopAsk: 'Stop pulling {name}? The repository itself stays as it is.',
    title: 'Repositories',
    empty: 'No repository yet',
    emptyNote: 'Choose a project below. Only what you choose is ever pulled.',
    add: 'Add repositories',
    project: 'Project',
    find: 'Find its repositories',
    noProjects: 'Open a project in Kettu first.',
    found: 'Repositories in {name}',
    foundNote: 'The project’s own folder and the folders right in it were looked through.',
    choose: 'Pull these automatically',
    own: '{name} (the project itself)',
    save: 'Save',
    back: 'Back',
    none: 'No repository in {name}',
    noneNote: 'Neither the project’s folder nor a folder right in it is a Git repository.',
    saved: 'Saved',
    stopped: 'No longer pulled',
    notice: '{count} repositories have new commits',
    noticeOne: '{name} has new commits',
    running: 'A pull is under way already',
  },
  'zh-CN': {
    pulled: '{commits} 个新提交',
    current: '已是最新',
    changes: '有本地改动',
    conflicts: '有冲突',
    diverged: '已分叉',
    detached: '不在分支上',
    noUpstream: '未发布',
    operation: '合并未完成',
    busy: '智能体工作中',
    gone: '找不到',
    failed: '失败',
    pulledNote: '拉取了 {commits} 个提交',
    pulledOne: '拉取了 1 个提交',
    changesNote: '有 {commits} 个提交，等本地改动提交后再拉取',
    conflictsNote: '有文件存在冲突，需要先解决',
    divergedNote: '本地和远端都有对方没有的提交，需要你自己合并',
    detachedNote: '当前检出的是一个提交，不是分支',
    noUpstreamNote: '这个分支在远端没有对应的分支',
    operationNote: '有合并、变基或拣选还没有完成',
    busyNote: '等正在运行的会话结束',
    goneNote: '这个文件夹里已经没有仓库了',
    never: '等待中',
    repository: '仓库',
    branch: '分支',
    state: '状态',
    checked: '检查于',
    fresh: '上次更新',
    pullNow: '立即拉取',
    pullAll: '全部立即拉取',
    stop: '不再自动拉取',
    stopAsk: '不再自动拉取 {name}？仓库本身不受影响。',
    title: '仓库',
    empty: '还没有仓库',
    emptyNote: '在下面选择项目。只会拉取你选中的仓库。',
    add: '添加仓库',
    project: '项目',
    find: '查找其中的仓库',
    noProjects: '请先在 Kettu 里打开一个项目。',
    found: '{name} 里的仓库',
    foundNote: '查找范围是项目文件夹和它的下一层文件夹。',
    choose: '自动拉取这些仓库',
    own: '{name}（项目本身）',
    save: '保存',
    back: '返回',
    none: '{name} 里没有仓库',
    noneNote: '项目文件夹和它的下一层文件夹都不是 Git 仓库。',
    saved: '已保存',
    stopped: '已停止自动拉取',
    notice: '{count} 个仓库有新提交',
    noticeOne: '{name} 有新提交',
    running: '正在拉取中',
  },
}

/** @param {string} locale */
const words = (locale) => {
  const table = locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en
  return (/** @type {string} */ key, /** @type {Record<string, string | number>} */ values = {}) =>
    table[key].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))
}

/** @type {Record<Result, 'neutral' | 'info' | 'success' | 'warning' | 'danger'>} */
const TONES = {
  pulled: 'info',
  current: 'success',
  changes: 'warning',
  conflicts: 'warning',
  diverged: 'warning',
  detached: 'neutral',
  noUpstream: 'neutral',
  operation: 'warning',
  busy: 'neutral',
  gone: 'danger',
  failed: 'danger',
}

/** The line in which Git says what went wrong, or the first one. @param {any} error */
function firstLine(error) {
  const lines = String(error?.message ?? error).trim().split('\n')
  return (lines.find((line) => /^(error|fatal|错误|致命错误)\s*[:：]/.test(line)) ?? lines[0]).slice(0, 300)
}

/** @returns {Promise<Repo[]>} */
const readRepos = async () => /** @type {any} */ (await kettu.call('storage.get', 'repos')) ?? []
/** @returns {Promise<Record<string, Last>>} */
const readLast = async () => /** @type {any} */ (await kettu.call('storage.get', 'last')) ?? {}

/** @param {Repo} repo */
const place = (repo) => ({ project: repo.project, ...(repo.in ? { in: repo.in } : {}) })

/** Why a repository is left alone, or null when it can be pulled. @param {Status} status @returns {Result | null} */
function blocked(status) {
  if (status.operation !== null) return 'operation'
  if (status.changes.conflicted > 0) return 'conflicts'
  if (status.detached || status.branch === null) return 'detached'
  if (status.upstream === null) return 'noUpstream'
  return null
}

/** @param {string} project */
async function working(project) {
  const { sessions } = await kettu.call('sessions.list', {
    projectKey: project,
    origins: ['user', 'subagent', 'routine', 'task', 'bot_main', 'bot_work'],
    limit: 200,
  })
  return sessions.some(({ state }) => state === 'running' || state === 'awaiting_permission' || state === 'starting')
}

/** @param {Repo} repo @param {{ wait: boolean, dirty: boolean }} rules @returns {Promise<Last>} */
async function pull(repo, rules) {
  const at = Date.now()
  /** @type {Status | null} */
  let status = null
  try {
    status = await kettu.call('git.status', place(repo))
    if (status === null || (repo.in && status.folder !== '')) return { at, result: 'gone' }
    const { branch } = status
    const before = blocked(status)
    if (before) return { at, result: before, branch }
    if (rules.wait && (await working(repo.project))) return { at, result: 'busy', branch }

    status = (await kettu.call('git.fetch', place(repo))).status ?? (await kettu.call('git.status', place(repo)))
    if (status === null) return { at, result: 'gone' }
    const after = blocked(status)
    if (after) return { at, result: after, branch: status.branch }
    const { ahead, behind } = /** @type {NonNullable<Status['upstream']>} */ (status.upstream)
    if (behind === 0) return { at, result: 'current', branch }
    if (ahead > 0) return { at, result: 'diverged', branch, commits: behind }
    if (!rules.dirty && status.changes.files > 0) return { at, result: 'changes', branch, commits: behind }
    // A session may have started while the remote was asked.
    if (rules.wait && (await working(repo.project))) return { at, result: 'busy', branch }
    await kettu.call('git.pull', place(repo))
    return { at, result: 'pulled', branch, commits: behind, pulledAt: Date.now() }
  } catch (error) {
    return { at, result: 'failed', branch: status?.branch ?? null, detail: firstLine(error) }
  }
}

let running = false

/** Pulls the repositories one after another. @param {string} [only] The id of the one to pull, also while an agent works. */
async function pullAll(only) {
  if (running) return null
  running = true
  try {
    const [wait, dirty, notify] = await Promise.all(
      ['wait', 'dirty', 'notify'].map(async (key) => (await kettu.call('settings.get', key)) !== false),
    )
    /** @type {{ repo: Repo, last: Last }[]} */
    const done = []
    for (const repo of await readRepos()) {
      if (only !== undefined && repo.id !== only) continue
      const last = await pull(repo, { wait: wait && only === undefined, dirty })
      const all = await readLast()
      all[repo.id] = { ...last, pulledAt: last.pulledAt ?? all[repo.id]?.pulledAt }
      await kettu.call('storage.set', 'last', all)
      done.push({ repo, last })
      await kettu.call('views.refresh')
    }
    const fresh = done.filter(({ last }) => last.result === 'pulled')
    if (notify && only === undefined && fresh.length > 0) {
      const t = words(await kettu.call('app.locale'))
      await kettu.call('system.notify', {
        id: 'pulled',
        kind: 'pulled',
        title: (fresh.length === 1 ? t('noticeOne', { name: fresh[0].repo.name }) : t('notice', { count: fresh.length })).slice(0, 120),
        body: fresh.map(({ repo, last }) => `${repo.name}: ${note(last, t)}`).join('\n').slice(0, 500),
        onClick: 'open',
      })
    }
    return done
  } finally {
    running = false
  }
}

/** @param {Last} last @param {ReturnType<typeof words>} t */
function note(last, t) {
  if (last.result === 'failed') return last.detail ?? t('failed')
  if (last.result === 'current') return ''
  if (last.result === 'pulled' && last.commits === 1) return t('pulledOne')
  return t(`${last.result}Note`, { commits: last.commits ?? 0 })
}

/** The project's own repository and those in the folders right in it. @param {string} project */
async function findRepos(project) {
  /** @type {string[]} */
  const found = []
  if (await kettu.call('git.status', { project })) found.push('')
  /** @type {string | null} */
  let cursor = null
  /** @type {string[]} */
  const folders = []
  do {
    /** @type {{ entries: import('../../types/index.d.ts').PluginListedFile[], nextCursor: string | null }} */
    const page = await kettu.call('files.list', { project, ...(cursor ? { cursor } : {}) })
    for (const entry of page.entries) {
      if (entry.kind === 'folder' && !entry.path.startsWith('.') && entry.path !== 'node_modules') folders.push(entry.path)
    }
    cursor = page.nextCursor
  } while (cursor && folders.length < 200)
  for (let index = 0; index < Math.min(folders.length, 200); index += 4) {
    const statuses = await Promise.all(
      folders.slice(index, index + 4).map(async (folder) => {
        try {
          const status = await kettu.call('git.status', { project, in: folder })
          return status !== null && status.folder === '' ? folder : null
        } catch {
          return null
        }
      }),
    )
    for (const folder of statuses) if (folder !== null) found.push(folder)
  }
  return found.slice(0, 50)
}

const projects = async () =>
  (await kettu.call('workspace.projects')).projects.filter(
    (project) => project.projectKey !== null && !project.missing && !project.archived,
  )

/** @param {string} project @param {string} locale @returns {Promise<PageBlock[]>} */
async function choosePage(project, locale) {
  const t = words(locale)
  const name = (await projects()).find((entry) => entry.projectKey === project)?.projectName ?? project
  const [found, repos] = await Promise.all([findRepos(project), readRepos()])
  /** @type {PageBlock} */
  const back = { type: 'buttons', actions: [{ id: 'back', label: t('back'), open: { view: 'repos' } }] }
  if (found.length === 0) {
    return [{ type: 'empty', icon: 'branch', title: t('none', { name }), description: t('noneNote') }, back]
  }
  const chosen = repos.filter((repo) => repo.project === project).map((repo) => repo.in ?? '')
  return [
    { type: 'heading', text: t('found', { name }), description: t('foundNote'), icon: 'branch' },
    {
      type: 'form',
      id: 'choose',
      fields: [
        {
          key: 'repos',
          type: 'choices',
          label: t('choose'),
          options: found.map((folder) => ({ value: folder || '.', label: folder || t('own', { name }) })),
          value: chosen.map((folder) => folder || '.'),
        },
      ],
      submit: { id: 'save', label: t('save'), primary: true },
    },
    back,
  ]
}

kettu.on('view.data', async ({ params, locale, context }) => {
  const t = words(locale)
  if (params.project) return { blocks: await choosePage(params.project, locale) }
  const [repos, last, open] = await Promise.all([readRepos(), readLast(), projects()])
  /** @type {PageBlock[]} */
  const blocks = []
  if (repos.length === 0) {
    blocks.push({ type: 'empty', icon: 'branch', title: t('empty'), description: t('emptyNote') })
  } else {
    blocks.push({
      type: 'table',
      id: 'repos',
      title: t('title'),
      columns: [
        { key: 'name', label: t('repository') },
        { key: 'state', label: t('state') },
        { key: 'branch', label: t('branch'), mono: true },
        { key: 'fresh', label: t('fresh'), format: 'ago', align: 'end' },
        { key: 'checked', label: t('checked'), format: 'ago', align: 'end' },
      ],
      rows: repos.map((repo) => {
        const info = last[repo.id]
        return {
          id: repo.id,
          cells: {
            name: { value: repo.name, note: info ? note(info, t) : '' },
            state: info
              ? { value: t(info.result, { commits: info.commits ?? 0 }), tone: TONES[info.result] }
              : { value: t('never'), tone: 'neutral' },
            branch: info?.branch ?? null,
            fresh: info?.pulledAt ?? null,
            checked: info?.at ?? null,
          },
          actions: [
            { id: 'pull', label: t('pullNow'), icon: 'reload' },
            { id: 'stop', label: t('stop'), icon: 'trash', destructive: true, confirm: t('stopAsk', { name: repo.name }) },
          ],
        }
      }),
    })
    blocks.push({ type: 'buttons', id: 'all', actions: [{ id: 'pullAll', label: t('pullAll'), icon: 'reload' }] })
  }
  if (open.length === 0) {
    blocks.push({ type: 'notice', tone: 'info', text: t('noProjects') })
  } else {
    const options = open.slice(0, 50).map((project) => ({
      value: String(project.projectKey),
      label: (project.projectName ?? String(project.projectKey)).slice(0, 100),
    }))
    const front = context?.project?.projectKey ?? context?.session?.projectKey
    blocks.push({
      type: 'form',
      id: 'add',
      title: t('add'),
      fields: [
        {
          key: 'project',
          type: 'choice',
          label: t('project'),
          options,
          value: options.find(({ value }) => value === front)?.value ?? options[0].value,
        },
      ],
      submit: { id: 'find', label: t('find'), icon: 'search' },
    })
  }
  return { blocks, refreshSeconds: 60 }
})

/** @param {string} project @param {string[]} folders */
async function save(project, folders) {
  const name = (await projects()).find((entry) => entry.projectKey === project)?.projectName ?? project
  const repos = await readRepos()
  const kept = repos.filter((repo) => repo.project !== project || folders.includes(repo.in ?? ''))
  for (const folder of folders) {
    if (kept.some((repo) => repo.project === project && (repo.in ?? '') === folder)) continue
    const id = await kettu.call('random.bytes', 8)
    kept.push({ id, project, name: folder ? `${name}/${folder}` : name, ...(folder ? { in: folder } : {}) })
  }
  await store(kept)
}

/** @param {Repo[]} repos */
async function store(repos) {
  const last = await readLast()
  const kept = Object.fromEntries(Object.entries(last).filter(([id]) => repos.some((repo) => repo.id === id)))
  await kettu.call('storage.set', 'repos', repos)
  await kettu.call('storage.set', 'last', kept)
}

/** @param {{ repo: Repo, last: Last }[] | null} done @param {string} locale */
function told(done, locale) {
  const t = words(locale)
  if (done === null) return { error: t('running') }
  if (done.length !== 1) return {}
  const [{ repo, last }] = done
  const text = `${repo.name}: ${note(last, t) || t(last.result)}`
  return last.result === 'failed' ? { error: text } : { notice: text }
}

kettu.on('view.action', async ({ action, row, params, values, locale }) => {
  const t = words(locale)
  switch (action) {
    case 'find':
      return { open: { view: 'repos', params: { project: String(values?.project ?? '') } } }
    case 'save': {
      const picked = Array.isArray(values?.repos) ? values.repos.map(String) : []
      await save(params.project, picked.map((folder) => (folder === '.' ? '' : folder)))
      // The new ones are pulled right away, without keeping the page waiting for them.
      setTimeout(() => void pullAll().catch((error) => console.warn(firstLine(error))), 0)
      return { notice: t('saved'), open: { view: 'repos' } }
    }
    case 'pull':
      return told(await pullAll(row), locale)
    case 'pullAll':
      return told(await pullAll(), locale)
    case 'stop':
      await store((await readRepos()).filter((repo) => repo.id !== row))
      return { notice: t('stopped') }
    default:
      return { error: `No action ${action}` }
  }
})

kettu.on('action.run', async ({ action, locale }) => {
  if (action !== 'pull') return { open: { view: 'repos' } }
  const done = await pullAll()
  return { ...told(done, locale), ...(done ? { open: { view: 'repos' } } : {}) }
})

kettu.on('slot.item', async ({ session, locale }) => {
  const t = words(locale)
  const [repos, last] = await Promise.all([readRepos(), readLast()])
  return repos
    .filter((repo) => session?.projectKey && repo.project === session.projectKey)
    .slice(0, 50)
    .map((repo) => {
      const info = last[repo.id]
      return {
        id: repo.id,
        text: repo.name.slice(0, 80),
        value: (info ? t(info.result, { commits: info.commits ?? 0 }) : t('never')).slice(0, 24),
        detail: info ? note(info, t).slice(0, 200) : '',
        ...(info && ['warning', 'danger'].includes(TONES[info.result]) ? { tone: TONES[info.result] } : {}),
      }
    })
})

async function schedule() {
  const minutes = Math.max(1, Math.round(Number(await kettu.call('settings.get', 'minutes')) || 10))
  await kettu.call('background.schedule', 'default', { every: `${minutes}m` })
}

kettu.on('settings.changed', ({ key }) => (key === 'minutes' ? schedule() : undefined))
kettu.on('background.wake', async () => {
  await pullAll()
})
kettu.on('system.notificationClicked', () => kettu.call('ui.openView', 'repos'))
