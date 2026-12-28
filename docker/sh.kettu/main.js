// @ts-check

// Asks Docker's own program, only while a page of it is on screen, and keeps nothing. What a
// container was started with, its environment above all, is never read: it may hold secrets.

/** @typedef {import('../../types/index.d.ts').PageBlock} Block */
/** @typedef {import('../../types/index.d.ts').ViewAction} Action */
/**
 * @typedef {object} Container
 * @property {string} id
 * @property {string} name
 * @property {string} image
 * @property {string} imageId
 * @property {string} status `running`, `exited`, `paused`, `restarting`, `created` or `dead`
 * @property {number} exit
 * @property {boolean} oom
 * @property {string} started
 * @property {string} finished
 * @property {string | null} health
 * @property {string} project
 * @property {string} service
 * @property {string} folder
 * @property {Record<string, { HostIp: string, HostPort: string }[] | null> | null} ports
 * @property {{ Type: string, Name?: string, Source: string, Destination: string }[] | null} mounts
 * @property {number} restarts
 */
/** @typedef {{ cpu: number, memory: number, limit: number, net: string, disk: string }} Use */

/**
 * @typedef {object} Runner
 * @property {string} command
 * @property {string[]} prefix
 * @property {Record<string, string>} [env]
 * @property {string | null} wslDistro
 * @property {string} display
 */
/** @typedef {{ name: string, state: 'running' | 'stopped' | 'installing' | 'other', version: number, isDefault: boolean }} WslDistro */
/** @typedef {{ wslExe: string | null, running: WslDistro[], stopped: WslDistro[] }} WslDiscovery */

const TEXT = {
  en: {
    running: 'Running', of: 'of {count}', cpu: 'Processor', memory: 'Memory', allCores: '100 % is one core',
    noContainers: 'No containers yet', noContainersText: 'Containers show here once you or an agent start one.', single: 'Without a project',
    stopped: 'Docker is not running', stoppedText: 'Start Docker Desktop, OrbStack or the docker service (including in WSL 2). This page fills by itself.',
    missing: 'Docker was not found', missingText: 'Install Docker (or Docker in WSL 2), or configure the docker path or WSL 2 distribution in the settings of this plugin.', guide: 'How to install Docker',
    denied: 'You may not use Docker', deniedText: 'On Linux or WSL 2 your account has to be in the group “docker”. Sign in again after you added it.',
    stateRunning: 'Running', stateExited: 'Stopped', stateFailed: 'Exit code {code}', statePaused: 'Paused', stateRestarting: 'Restarting', stateCreated: 'Not started', stateDead: 'Dead', oom: 'Out of memory',
    healthy: 'Healthy', unhealthy: 'Unhealthy', starting: 'Starting',
    storage: 'Images and disk use', details: 'Details', logs: 'Logs', openPort: 'Open port {port}', start: 'Start', stop: 'Stop', restart: 'Restart', resume: 'Resume', remove: 'Remove',
    confirmStop: 'Stop {name}?', confirmRemove: 'Remove the container {name}? What it wrote outside its volumes is lost.', stopFirst: 'Stop it first',
    done_start: '{name} was started', done_stop: '{name} was stopped', done_restart: '{name} was restarted', done_unpause: '{name} goes on', done_rm: '{name} was removed',
    project: 'Project {name}', projectText: '{running} of {count} containers run.', startAll: 'Start all', stopAll: 'Stop all', restartAll: 'Restart all', confirmStopAll: 'Stop the {count} containers of {name}?',
    image: 'Image', service: 'Service', folder: 'Folder', startedAt: 'Started', finishedAt: 'Stopped', restarts: 'Restarts', ports: 'Ports', inside: '{port} (inside only)', volumes: 'Volumes and folders', about: 'About it', fullName: 'Name',
    network: 'Network', disk: 'Disk', inOut: 'in / out', readWrite: 'read / written', ofLimit: 'of {limit}', lastLines: 'The last lines', allLogs: 'Follow the logs', noLog: 'It has written nothing yet',
    gone: 'This container is no longer there', back: 'All containers', refused: 'Docker refused: {why}', failed: 'Docker did not answer as expected: {why}',
    images: 'Images', containers: 'Containers', buildCache: 'Build cache', unusedShare: '{size} can be freed', reading: 'Adding it up…', count: '{count} in all', volumeList: 'Volumes',
    size: 'Size', created: 'Created', usedBy: 'Used by', untagged: 'Without a name', inUse: 'A container uses it', noImages: 'No images', noVolumes: 'No volumes', cleanup: 'Free up space',
    cleanDangling: 'Remove images without a name', cleanDanglingText: 'Left over from earlier builds.', confirmDangling: 'Remove all images without a name that no container uses?',
    cleanCache: 'Clear the build cache', cleanCacheText: 'The next build takes longer.', confirmCache: 'Clear the build cache that is not in use?',
    cleanStopped: 'Remove stopped containers', cleanStoppedText: '{count} are stopped.', confirmStopped: 'Remove all {count} stopped containers? What they wrote outside their volumes is lost.',
    freed: 'Freed {size}', nothing: 'There was nothing to remove', confirmImage: 'Remove the image {name}? It has to be pulled or built again when it is needed.', confirmVolume: 'Delete the volume {name} with all data in it? This cannot be undone.', removed: '{name} was removed',
  },
  'zh-CN': {
    running: '运行中', of: '共 {count} 个', cpu: '处理器', memory: '内存', allCores: '100% 相当于占满一个核心',
    noContainers: '还没有容器', noContainersText: '你或智能体启动容器后，会显示在这里。', single: '不属于任何项目',
    stopped: 'Docker 没有运行', stoppedText: '请启动 Docker Desktop、OrbStack 或本机 / WSL2 中的 docker 服务，启动后这里会自动刷新。',
    missing: '没有找到 Docker', missingText: '请先安装 Docker（或在 WSL2 中安装），或在这个插件的设置里填写 docker 程序路径 / WSL2 发行版。', guide: '查看安装方法',
    denied: '没有使用 Docker 的权限', deniedText: '在 Linux 或 WSL2 上，你的账号需要加入 docker 用户组，加入后重新登录即可。',
    stateRunning: '运行中', stateExited: '已停止', stateFailed: '退出码 {code}', statePaused: '已暂停', stateRestarting: '正在重启', stateCreated: '未启动', stateDead: '已失效', oom: '内存不足',
    healthy: '健康', unhealthy: '不健康', starting: '启动中',
    storage: '镜像和磁盘占用', details: '详情', logs: '日志', openPort: '打开端口 {port}', start: '启动', stop: '停止', restart: '重启', resume: '继续运行', remove: '删除',
    confirmStop: '停止 {name}？', confirmRemove: '删除容器 {name}？没有写在数据卷里的内容会丢失。', stopFirst: '请先停止',
    done_start: '已启动 {name}', done_stop: '已停止 {name}', done_restart: '已重启 {name}', done_unpause: '{name} 已继续运行', done_rm: '已删除 {name}',
    project: '项目 {name}', projectText: '{count} 个容器中有 {running} 个在运行。', startAll: '全部启动', stopAll: '全部停止', restartAll: '全部重启', confirmStopAll: '停止 {name} 的 {count} 个容器？',
    image: '镜像', service: '服务', folder: '目录', startedAt: '启动于', finishedAt: '停止于', restarts: '重启次数', ports: '端口', inside: '{port}（仅容器内部）', volumes: '数据卷和目录', about: '基本信息', fullName: '名称',
    network: '网络', disk: '磁盘', inOut: '接收 / 发送', readWrite: '读取 / 写入', ofLimit: '上限 {limit}', lastLines: '最近的日志', allLogs: '查看实时日志', noLog: '还没有任何输出',
    gone: '这个容器已经不在了', back: '全部容器', refused: 'Docker 拒绝了操作：{why}', failed: 'Docker 返回异常：{why}',
    images: '镜像', containers: '容器', buildCache: '构建缓存', unusedShare: '可释放 {size}', reading: '正在统计…', count: '共 {count} 个', volumeList: '数据卷',
    size: '大小', created: '创建于', usedBy: '使用者', untagged: '未命名', inUse: '有容器在使用', noImages: '没有镜像', noVolumes: '没有数据卷', cleanup: '释放空间',
    cleanDangling: '删除未命名的镜像', cleanDanglingText: '以前构建留下的旧镜像。', confirmDangling: '删除所有没有被容器使用的未命名镜像？',
    cleanCache: '清空构建缓存', cleanCacheText: '下一次构建会慢一些。', confirmCache: '清空没有在使用的构建缓存？',
    cleanStopped: '删除已停止的容器', cleanStoppedText: '共有 {count} 个。', confirmStopped: '删除全部 {count} 个已停止的容器？没有写在数据卷里的内容会丢失。',
    freed: '已释放 {size}', nothing: '没有可以删除的内容', confirmImage: '删除镜像 {name}？以后要用时需要重新拉取或构建。', confirmVolume: '删除数据卷 {name} 和里面的全部数据？删除后无法恢复。', removed: '已删除 {name}',
  },
}
/** @typedef {keyof typeof TEXT.en} Word */
/** @typedef {(key: Word, values?: Record<string, string | number>) => string} Say */
/** @param {string} locale @returns {Say} */
const words =
  (locale) =>
  (key, values = {}) =>
    (locale === 'zh-CN' ? TEXT['zh-CN'] : TEXT.en)[key].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''))

/** Docker cannot be asked at all, which a page shows in place of what it would. */
class NoDocker extends Error {
  /**
   * @param {'stopped' | 'missing' | 'denied'} kind
   * @param {string} [hint]
   * @param {string | null} [wslDistro]
   * @param {string[]} [stoppedWsl]
   */
  constructor(kind, hint = '', wslDistro = null, stoppedWsl = []) {
    super(kind)
    this.kind = kind
    this.hint = hint
    this.wslDistro = wslDistro
    this.stoppedWsl = stoppedWsl
  }
}

const REFRESH_SECONDS = 5
/** A reading of what the containers use takes Docker about two seconds. */
const USE_FOR_MS = 4000
const SIZES_FOR_MS = 60_000
const APPS_FOR_MS = 60_000
const WSL_CACHE_MS = 4500
const WSL_MISSING_MS = 60_000
const ID = /^[a-f0-9]{12,64}$/
const VOLUME = /^[a-zA-Z0-9][\w.-]*$/
const WSL_DISTRO_NAME = /^[^\s\0\r\n-][^\0\r\n]{0,127}$/
const LAUNCHABLE = new Set(['Docker', 'OrbStack', 'Rancher Desktop'])
const INTERNAL_WSL = new Set(['docker-desktop', 'docker-desktop-data', 'rancher-desktop', 'rancher-desktop-data'])
const WSL_PREFIX = 'WSL2: '
const WSL_ENV = { WSL_UTF8: '1' }

// ---- Docker's program (native or inside WSL 2)

const PLACES = [
  'docker',
  '/usr/local/bin/docker',
  '/opt/homebrew/bin/docker',
  '/Applications/Docker.app/Contents/Resources/bin/docker',
  '/Applications/OrbStack.app/Contents/MacOS/xbin/docker',
  '/snap/bin/docker',
  'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe',
]
const WSL_PLACES = ['C:\\Windows\\System32\\wsl.exe', 'wsl.exe']
const WSL_DOCKER_PLACES = ['docker', '/usr/bin/docker', '/usr/local/bin/docker', '/snap/bin/docker']

/** @type {Runner | null} */
let runner = null
/** @type {string | null} */
let wslProgram = null
/** @type {string | null} */
let settingsSig = null
/** @type {Set<string>} */
let launchableWsl = new Set()
/** @type {{ at: number, ttl: number, result: WslDiscovery } | null} */
let wslCache = null
/** @type {Promise<WslDiscovery> | null} */
let wslInFlight = null

/** @param {string} command @returns {Runner} */
const nativeRunner = (command) => ({ command, prefix: [], wslDistro: null, display: command })
/** @param {string} wslExe @param {string} distro @param {string} dockerBin @returns {Runner} */
const wslRunner = (wslExe, distro, dockerBin) => ({
  command: wslExe,
  prefix: ['-d', distro, '--cd', '~', '--exec', dockerBin],
  env: WSL_ENV,
  wslDistro: distro,
  display: `wsl:${distro}`,
})

async function chosenSettings() {
  const [rawProgram, rawDistro] = await Promise.all([
    kettu.call('settings.get', 'program').catch(() => ''),
    kettu.call('settings.get', 'wslDistro').catch(() => ''),
  ])
  const chosenProgram = String(rawProgram ?? '').trim()
  const chosenWsl = String(rawDistro ?? '').trim()
  const sig = `${chosenProgram}\0${chosenWsl}`
  if (settingsSig !== null && settingsSig !== sig) {
    runner = null
    engineMeta = null
    use = null
    sizes = null
    wslCache = null
  }
  settingsSig = sig
  return { chosenProgram, chosenWsl }
}

/** @param {Runner} target @param {string[]} args @param {number} timeoutMs */
function runWith(target, args, timeoutMs) {
  return kettu.call('process.run', {
    command: target.command,
    args: [...target.prefix, ...args],
    ...(target.env ? { env: target.env } : {}),
    timeoutMs,
  })
}

/**
 * Classifies Docker CLI stderr when the daemon cannot be reached or permission is denied.
 * Checked before missing-binary heuristics so `dial unix /var/run/docker.sock: no such file`
 * is always reported as `stopped`, never `missing`.
 * @param {string} said @param {string | null} [distro] @returns {NoDocker | null}
 */
function classifyDockerError(said, distro = null) {
  if (/permission denied/i.test(said) && /sock|daemon|api/i.test(said)) return new NoDocker('denied', said, distro)
  if (/cannot connect to the docker daemon|failed to connect to the docker api|is the docker daemon running|docker desktop is not running|error during connect|connection refused|dial unix|npipe:\/\/|\/\/\.\/pipe\/docker/i.test(said)) {
    return new NoDocker('stopped', said, distro)
  }
  return null
}

/** @param {string} said */
const isWslDistroMissing = (said) => /WSL_E_DISTRO_NOT_FOUND|0x8004032d|no distribution with the supplied name|没有具有所提供名称的分发/i.test(said)

/** @param {{ exitCode: number | null, stderr: string }} answer */
const isWslCommandMissing = (answer) =>
  answer.exitCode !== 0 &&
  (answer.exitCode === 127 || /execvpe\([^)]*\)\s+failed|command not found|no such file or directory/i.test(answer.stderr))

/** Cleans `wsl.exe` output whether UTF-8 (`WSL_UTF8=1`) or legacy UTF-16LE with NUL bytes. @param {string} text */
const cleanWslText = (text) => text.replaceAll('\0', '').replace(/[\uFEFF\uFFFD]/g, '').replace(/\r\n?/g, '\n')

/** @param {string} raw @param {Set<string>} [runningNames] @param {string} [name] @returns {'running' | 'stopped' | 'installing' | 'other'} */
function classifyWslState(raw, runningNames, name) {
  if (runningNames && name && runningNames.has(name.toLowerCase())) return 'running'
  const s = raw.trim().toLowerCase()
  if (['running', '正在运行', '実行中', '실행 중', 'wird ausgeführt', 'en cours'].includes(s)) return 'running'
  if (['stopped', '已停止', '停止', '중지됨', 'beendet', 'arrêté'].includes(s)) return 'stopped'
  if (['installing', '正在安装', 'インストール中', '설치 중'].includes(s)) return 'installing'
  return runningNames ? 'stopped' : 'other'
}

/** Parses `wsl.exe --list --verbose` output into user WSL 2 distributions. @param {string} text @param {Set<string>} [runningNames] @returns {WslDistro[]} */
function parseWslVerbose(text, runningNames) {
  const lines = cleanWslText(text)
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .filter((line) => line.trim().length > 0)
  /** @type {WslDistro[]} */
  const distros = []
  /** @type {Set<string>} */
  const seen = new Set()
  for (const line of lines) {
    const match =
      /^\s*(\*?)\s+(.+?)\s{2,}(.+?)\s+([12])\s*$/.exec(line) ??
      /^\s*(\*?)\s*(\S+)\s+(\S+)\s+([12])\s*$/.exec(line)
    if (!match) continue
    const isDefault = match[1] === '*'
    const name = match[2].trim()
    const rawState = match[3].trim()
    const version = Number(match[4])
    if (version !== 2 || !WSL_DISTRO_NAME.test(name) || INTERNAL_WSL.has(name.toLowerCase())) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    distros.push({ name, state: classifyWslState(rawState, runningNames, name), version, isDefault })
  }
  return distros.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name))
}

/** Discovers local Windows WSL 2 distributions without waking stopped ones. @returns {Promise<WslDiscovery>} */
async function discoverWsl() {
  if (wslCache && Date.now() - wslCache.at < wslCache.ttl) return wslCache.result
  if (wslInFlight) return wslInFlight
  wslInFlight = (async () => {
    /** @type {string | null} */
    let foundExe = null
    let verboseAnswer = null
    for (const exe of wslProgram ? [wslProgram] : WSL_PLACES) {
      try {
        verboseAnswer = await kettu.call('process.run', { command: exe, args: ['--list', '--verbose'], env: WSL_ENV, timeoutMs: 6000 })
        foundExe = exe
        break
      } catch {
        continue
      }
    }
    if (!foundExe || !verboseAnswer) {
      /** @type {WslDiscovery} */
      const empty = { wslExe: null, running: [], stopped: [] }
      wslCache = { at: Date.now(), ttl: WSL_MISSING_MS, result: empty }
      return empty
    }
    if (verboseAnswer.exitCode !== 0) {
      /** @type {WslDiscovery} */
      const empty = { wslExe: null, running: [], stopped: [] }
      wslCache = { at: Date.now(), ttl: WSL_CACHE_MS, result: empty }
      return empty
    }
    wslProgram = foundExe
    let distros = parseWslVerbose(verboseAnswer.stdout)
    if (distros.some((d) => d.state === 'other')) {
      try {
        const runningRes = await kettu.call('process.run', { command: foundExe, args: ['--list', '--running', '--quiet'], env: WSL_ENV, timeoutMs: 6000 })
        if (runningRes.exitCode === 0) {
          const runningNames = new Set(
            cleanWslText(runningRes.stdout)
              .split('\n')
              .map((line) => line.trim().toLowerCase())
              .filter(Boolean),
          )
          distros = parseWslVerbose(verboseAnswer.stdout, runningNames)
        }
      } catch {
        // Keep initial classification.
      }
    }
    /** @type {WslDiscovery} */
    const result = {
      wslExe: foundExe,
      running: distros.filter((d) => d.state === 'running'),
      stopped: distros.filter((d) => d.state === 'stopped'),
    }
    wslCache = { at: Date.now(), ttl: WSL_CACHE_MS, result }
    return result
  })().finally(() => {
    wslInFlight = null
  })
  return wslInFlight
}

/** Runs docker inside a specific WSL 2 distribution, trying candidate docker binaries. @param {string} wslExe @param {string} distro @param {string[]} bins @param {string[]} args @param {number} timeoutMs */
async function probeWslDistro(wslExe, distro, bins, args, timeoutMs) {
  for (const bin of bins) {
    const target = wslRunner(wslExe, distro, bin)
    let answer
    try {
      answer = await runWith(target, args, timeoutMs)
    } catch {
      return { kind: /** @type {const} */ ('no-wsl') }
    }
    wslProgram = wslExe
    if (answer.exitCode !== 0) {
      if (isWslDistroMissing(answer.stderr)) return { kind: /** @type {const} */ ('distro-missing'), answer }
      const err = classifyDockerError(answer.stderr, distro)
      if (err) return { kind: /** @type {const} */ ('docker-error'), error: err }
      if (isWslCommandMissing(answer)) continue
    }
    return { kind: /** @type {const} */ ('ok'), runner: target, answer }
  }
  return { kind: /** @type {const} */ ('docker-missing') }
}

/** @param {string[]} args @param {number} [timeoutMs] */
async function ask(args, timeoutMs = 25_000) {
  const { chosenProgram, chosenWsl } = await chosenSettings()

  // 1. Explicit WSL 2 distribution configured in plugin settings.
  if (chosenWsl) {
    if (!WSL_DISTRO_NAME.test(chosenWsl)) throw new Error('Invalid WSL 2 distribution name')
    const bins = chosenProgram ? [chosenProgram] : WSL_DOCKER_PLACES
    if (runner && runner.wslDistro === chosenWsl) {
      try {
        const answer = await runWith(runner, args, timeoutMs)
        if (answer.exitCode !== 0) {
          if (isWslDistroMissing(answer.stderr)) {
            runner = null
            throw new NoDocker('missing', answer.stderr, chosenWsl)
          }
          const err = classifyDockerError(answer.stderr, chosenWsl)
          if (err) throw err
          if (isWslCommandMissing(answer)) runner = null
          else return answer
        } else {
          return answer
        }
      } catch (error) {
        if (error instanceof NoDocker) throw error
        runner = null
      }
    }
    for (const exe of wslProgram ? [wslProgram] : WSL_PLACES) {
      const probed = await probeWslDistro(exe, chosenWsl, bins, args, timeoutMs)
      if (probed.kind === 'no-wsl') continue
      if (probed.kind === 'ok') {
        runner = probed.runner
        return probed.answer
      }
      if (probed.kind === 'docker-error') throw probed.error
      if (probed.kind === 'distro-missing') throw new NoDocker('missing', probed.answer.stderr, chosenWsl)
      throw new NoDocker('missing', '', chosenWsl)
    }
    runner = null
    throw new NoDocker('missing', '', chosenWsl)
  }

  // 2. Explicit native Docker binary path configured in plugin settings.
  if (chosenProgram) {
    const target = nativeRunner(chosenProgram)
    let answer
    try {
      answer = await runWith(target, args, timeoutMs)
    } catch {
      runner = null
      throw new NoDocker('missing')
    }
    runner = target
    if (answer.exitCode !== 0) {
      const err = classifyDockerError(answer.stderr)
      if (err) throw err
    }
    return answer
  }

  // 3. Auto mode: try cached runner first; if it fails or stops, fall through to fresh discovery.
  if (runner) {
    let stillAlive = true
    if (runner.wslDistro) {
      const wsl = await discoverWsl()
      const distroKey = runner.wslDistro.toLowerCase()
      if (!wsl.running.some((d) => d.name.toLowerCase() === distroKey)) {
        stillAlive = false
        runner = null
        engineMeta = null
      }
    }
    if (stillAlive && runner) {
      try {
        const answer = await runWith(runner, args, timeoutMs)
        if (answer.exitCode === 0) return answer
        const err = classifyDockerError(answer.stderr, runner.wslDistro)
        const missingInWsl = Boolean(runner.wslDistro) && (isWslDistroMissing(answer.stderr) || isWslCommandMissing(answer))
        if (!err && !missingInWsl) return answer
        // Cached engine stopped or vanished: clear and rediscover so switching between Windows/WSL2 works.
        runner = null
        engineMeta = null
      } catch {
        runner = null
        engineMeta = null
      }
    }
  }

  // 4. Fresh auto-discovery: native Docker first, then running WSL 2 distributions.
  /** @type {NoDocker | null} */
  let nativeError = null
  for (const command of PLACES) {
    const target = nativeRunner(command)
    let answer
    try {
      answer = await runWith(target, args, timeoutMs)
    } catch {
      continue
    }
    if (answer.exitCode !== 0) {
      const err = classifyDockerError(answer.stderr)
      if (err) {
        nativeError = err
        break
      }
    }
    runner = target
    return answer
  }

  const wsl = await discoverWsl()
  /** @type {NoDocker | null} */
  let wslError = null
  if (wsl.wslExe) {
    for (const distro of wsl.running) {
      const probed = await probeWslDistro(wsl.wslExe, distro.name, WSL_DOCKER_PLACES, args, timeoutMs)
      if (probed.kind === 'ok') {
        runner = probed.runner
        return probed.answer
      }
      if (probed.kind === 'docker-error' && !wslError) wslError = probed.error
    }
  }

  runner = null
  if (nativeError) throw nativeError
  if (wslError) throw wslError
  if (wsl.stopped.length > 0) {
    throw new NoDocker('stopped', '', wsl.stopped[0].name, wsl.stopped.map((d) => d.name))
  }
  throw new NoDocker('missing')
}
/** The last line of what went wrong. @param {{ stderr: string, stdout: string, exitCode: number | null }} answer */
const why = ({ stderr, stdout, exitCode }) => ((stderr || stdout).trim().split(/\r?\n/).pop() || String(exitCode)).replace(/^Error response from daemon: /, '').slice(0, 300)

/** What Docker printed, or an error with its words. @param {string[]} args @param {number} [timeoutMs] */
async function docker(args, timeoutMs) {
  const answer = await ask(args, timeoutMs)
  if (answer.exitCode !== 0) throw new Error(why(answer))
  return answer.stdout
}
/** One JSON value a line. @param {string} text @returns {any[]} */
const jsonLines = (text) =>
  text.split('\n').flatMap((line) => {
    try {
      return line.trim() ? [JSON.parse(line)] : []
    } catch {
      return []
    }
  })

/** @type {{ at: number, apps: string[] } | null} */
let desktopApps = null
/** On macOS, checks which desktop Docker apps are installed so a stopped page can offer to open one. */
async function findDesktopApps() {
  if (desktopApps && Date.now() - desktopApps.at < APPS_FOR_MS) return desktopApps.apps
  /** @type {string[]} */
  const found = []
  for (const app of ['Docker', 'OrbStack', 'Rancher Desktop']) {
    try {
      const res = await kettu.call('process.run', { command: '/usr/bin/open', args: ['-Ra', app], timeoutMs: 3000 })
      if (res.exitCode === 0) found.push(app)
    } catch {
      // Not macOS or /usr/bin/open unavailable.
      break
    }
  }
  desktopApps = { at: Date.now(), apps: found }
  return found
}

/** @type {{ at: number, context: string, version: string } | null} */
let engineMeta = null
/** Reads the current Docker context name and server version when available. */
async function readEngineMeta() {
  if (engineMeta && Date.now() - engineMeta.at < 30_000) return engineMeta
  const [ctx, ver] = await Promise.all([
    ask(['context', 'show'], 4000).then((r) => (r.exitCode === 0 ? r.stdout.trim() : '')).catch(() => ''),
    ask(['version', '--format', '{{.Server.Version}}'], 4000).then((r) => (r.exitCode === 0 ? r.stdout.trim() : '')).catch(() => ''),
  ])
  const wsl = runner?.wslDistro
  const context = wsl ? (ctx && ctx !== 'default' ? `wsl:${wsl}/${ctx}` : `wsl:${wsl}`) : ctx
  engineMeta = { at: Date.now(), context, version: ver }
  return engineMeta
}

/** What compose wrote on a container; `with` because one may have no labels at all. @param {string} name */
const label = (name) => `{{with .Config.Labels}}{{json (index . "com.docker.compose.${name}")}}{{else}}""{{end}}`
/** Only what is shown is asked for, and nothing of the environment. */
const CONTAINER = `{${[
  '"id":{{json .Id}}',
  '"name":{{json .Name}}',
  '"image":{{json .Config.Image}}',
  '"imageId":{{json .Image}}',
  '"status":{{json .State.Status}}',
  '"exit":{{json .State.ExitCode}}',
  '"oom":{{json .State.OOMKilled}}',
  '"started":{{json .State.StartedAt}}',
  '"finished":{{json .State.FinishedAt}}',
  // Without a check there is no such field, which `.State.Health` fails on.
  '"health":{{with index .State "Health"}}{{json .Status}}{{else}}null{{end}}',
  `"project":${label('project')}`,
  `"service":${label('service')}`,
  `"folder":${label('project.working_dir')}`,
  '"ports":{{json .NetworkSettings.Ports}}',
  '"mounts":{{json .Mounts}}',
  '"restarts":{{json .RestartCount}}',
].join(',')}}`

/** @param {string[]} ids @returns {Promise<Container[]>} */
async function inspect(ids) {
  if (ids.length === 0) return []
  // One that was removed in between makes it fail, with the others answered all the same.
  const answer = await ask(['container', 'inspect', '--format', CONTAINER, ...ids])
  if (answer.exitCode !== 0 && !/no such (?:container|object)/i.test(answer.stderr)) throw new Error(why(answer))
  return jsonLines(answer.stdout).map((container) => ({ ...container, project: container.project ?? '', service: container.service ?? '', name: String(container.name).replace(/^\//, '') }))
}

/** @returns {Promise<Container[]>} */
async function containers() {
  const ids = (await docker(['ps', '--all', '--quiet', '--no-trunc'])).split(/\r?\n/).map((id) => id.trim()).filter((id) => ID.test(id))
  const found = await inspect(ids)
  const rank = (/** @type {Container} */ { status }) => (status === 'running' || status === 'restarting' ? 0 : status === 'paused' ? 1 : 2)
  return found.sort((a, b) => (a.project ? 0 : 1) - (b.project ? 0 : 1) || a.project.localeCompare(b.project) || rank(a) - rank(b) || titleOf(a).localeCompare(titleOf(b)))
}
/** @param {unknown} id @returns {Promise<Container | null>} */
const containerOf = async (id) => (typeof id === 'string' && ID.test(id) ? ((await inspect([id]))[0] ?? null) : null)

/** `1.5GB` of an image and `1.5GiB` of memory, in bytes. @param {string} text */
function bytes(text) {
  const [, amount, unit = ''] = /^([\d.]+)\s*([a-zA-Z]*)$/.exec(text.trim()) ?? []
  const power = 'bkmgt'.indexOf(unit[0]?.toLowerCase() ?? 'b')
  return Number(amount ?? 0) * (/ib$/i.test(unit) ? 1024 : 1000) ** Math.max(0, power)
}
/** @param {number} amount */
function size(amount) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let unit = 0
  for (; amount >= 1000 && unit < units.length - 1; unit += 1) amount /= 1000
  return `${amount < 10 && unit > 1 ? amount.toFixed(1) : Math.round(amount)} ${units[unit]}`
}

/** @type {{ at: number, use: Map<string, Use> } | null} */
let use = null
/** @type {Promise<void> | null} */
let measuring = null
/** Reads in the background what the containers use, so that a page never waits for it. */
function measure() {
  if (measuring || (use && Date.now() - use.at < USE_FOR_MS)) return
  measuring = docker(['stats', '--no-stream', '--no-trunc', '--format', '{{json .}}'])
    .then(async (text) => {
      const first = use === null
      const map = new Map(
        jsonLines(text).map(({ ID: id, Container: other, CPUPerc = '', MemUsage = '', NetIO = '', BlockIO = '' }) => {
          const [memory = '', limit = ''] = MemUsage.split('/')
          return [String(id ?? other), { cpu: parseFloat(CPUPerc) || 0, memory: bytes(memory), limit: bytes(limit), net: NetIO, disk: BlockIO }]
        }),
      )
      use = { at: Date.now(), use: map }
      if (first) for (const view of ['overview', 'container']) await kettu.call('views.refresh', { view }).catch(() => {})
      await kettu.call('ui.postMessage', { type: 'stats', use: Object.fromEntries(map) }, { view: 'containers' }).catch(() => {})
    })
    .catch(() => {})
    .then(() => {
      measuring = null
    })
}

/** @param {number | null} running */
function syncBadge(running) {
  kettu.call('ui.setBadge', 'containers', running && running > 0 ? running : null).catch(() => {})
}

// ---- What a container is called and how it is doing

/** A service by its name, and its second container as `web-2`. @param {Container} container */
const titleOf = ({ project, service, name }) =>
  !service ? name : !/[-_](?:[2-9]|\d{2,})$/.test(name) ? service : name.startsWith(project) ? name.slice(project.length + 1) : name
/** @param {Container} container @param {Say} say @returns {{ text: string, tone: 'success' | 'neutral' | 'warning' | 'danger' }} */
function stateOf({ status, exit, oom, health }, say) {
  if (status === 'running') {
    if (health === 'unhealthy') return { text: say('unhealthy'), tone: 'danger' }
    if (health === 'starting') return { text: say('starting'), tone: 'warning' }
    return { text: say(health === 'healthy' ? 'healthy' : 'stateRunning'), tone: 'success' }
  }
  if (status === 'paused') return { text: say('statePaused'), tone: 'warning' }
  if (status === 'restarting') return { text: say('stateRestarting'), tone: 'warning' }
  if (status === 'created') return { text: say('stateCreated'), tone: 'neutral' }
  if (status === 'dead') return { text: say('stateDead'), tone: 'danger' }
  if (oom) return { text: say('oom'), tone: 'danger' }
  // 137 and 143: it was stopped, by force or not.
  return [0, 137, 143, 130].includes(exit) ? { text: say('stateExited'), tone: 'neutral' } : { text: say('stateFailed', { code: exit }), tone: 'danger' }
}
/** Its ports: those open on this computer, once each, and those only other containers reach. @param {Container} container */
function portsOf({ ports }) {
  /** @type {Map<number, string>} */
  const open = new Map()
  /** @type {string[]} */
  const inside = []
  for (const [port, places] of Object.entries(ports ?? {})) {
    if (!places?.length) inside.push(port.replace(/\/tcp$/, ''))
    for (const { HostPort } of places ?? []) if (Number(HostPort)) open.set(Number(HostPort), port)
  }
  return { open: [...open].map(([port, to]) => ({ port, to })).sort((a, b) => a.port - b.port), inside }
}
/** Ports that speak something else than the web. */
const NOT_WEB = new Set([22, 25, 53, 1433, 1521, 2181, 3306, 5432, 5672, 6379, 9042, 9092, 11211, 27017])
/** @param {Container} container */
const pagesOf = (container) => (container.status === 'running' ? portsOf(container).open.filter(({ to }) => to.endsWith('/tcp') && !NOT_WEB.has(parseInt(to, 10))) : [])

const timeOf = (/** @type {string} */ text) => {
  const at = Date.parse(text)
  // Docker writes the year 1 for what has not happened.
  return at > 0 ? at : null
}

/** @param {Container} container @param {Say} say @returns {Action[]} */
function switches(container, say) {
  const name = titleOf(container)
  if (container.status === 'paused') return [{ id: 'unpause', label: say('resume'), icon: 'play' }]
  if (container.status === 'running' || container.status === 'restarting') {
    return [
      { id: 'restart', label: say('restart'), icon: 'reload' },
      { id: 'stop', label: say('stop'), destructive: true, confirm: say('confirmStop', { name }) },
    ]
  }
  return [{ id: 'start', label: say('start'), icon: 'play' }]
}

/** @param {unknown} error @param {string} locale @returns {{ blocks: Block[], refreshSeconds: number }} */
function trouble(error, locale) {
  const say = words(locale)
  if (!(error instanceof NoDocker)) throw new Error(say('failed', { why: error instanceof Error ? error.message : String(error) }))
  syncBadge(null)
  return {
    refreshSeconds: REFRESH_SECONDS,
    blocks: [
      {
        type: 'empty',
        icon: 'alert',
        title: say(error.kind),
        description: say(/** @type {Word} */ (`${error.kind}Text`)),
        ...(error.kind === 'missing' ? { actions: [{ id: 'guide', label: say('guide'), icon: /** @type {const} */ ('globe') }] } : {}),
      },
    ],
  }
}

// ---- Fallback block pages (mobile & non-custom clients)

/** @param {string} locale */
async function overview(locale) {
  const say = words(locale)
  const all = await containers()
  measure()
  const running = all.filter(({ status }) => status === 'running')
  syncBadge(running.length)
  if (all.length === 0) {
    return {
      refreshSeconds: REFRESH_SECONDS,
      blocks: [
        /** @type {Block} */ ({ type: 'empty', icon: 'database', title: say('noContainers'), description: say('noContainersText'), actions: [{ id: 'storage', label: say('storage'), icon: 'folder', open: { view: 'storage' } }] }),
      ],
    }
  }
  const known = running.flatMap(({ id }) => use?.use.get(id) ?? [])
  const sum = (/** @type {'cpu' | 'memory'} */ key) => known.reduce((total, one) => total + one[key], 0)
  const projects = [...new Set(all.map(({ project }) => project))]
  /** @type {Block[]} */
  const blocks = [
    {
      type: 'stats',
      items: [
        { label: say('running'), value: running.length, note: say('of', { count: all.length }) },
        { label: say('cpu'), value: known.length ? sum('cpu') / 100 : '—', format: 'percent', note: say('allCores') },
        { label: say('memory'), value: known.length ? sum('memory') : '—', format: 'bytes' },
      ],
    },
    {
      type: 'list',
      id: 'containers',
      groups: projects.map((project) => {
        const own = all.filter((container) => container.project === project)
        return { id: project || ' ', title: project || say('single'), end: `${own.filter(({ status }) => status === 'running').length} / ${own.length}` }
      }),
      rows: all.slice(0, 1000).map((container) => {
        const { id, image, project, status } = container
        const state = stateOf(container, say)
        const used = use?.use.get(id)
        const { open } = portsOf(container)
        const started = status === 'running' ? timeOf(container.started) : null
        const [page] = pagesOf(container)
        /** @type {Action[]} */
        const actions = [
          { id: 'details', label: say('details'), icon: 'info', open: { view: 'container', params: { id } } },
          { id: 'logs', label: say('logs'), icon: 'list', open: { view: 'logs', params: { id } } },
          ...(page ? [/** @type {Action} */ ({ id: `open-${page.port}`, label: say('openPort', { port: page.port }), icon: 'globe' })] : []),
          ...switches(container, say).slice(-1),
        ]
        return {
          id,
          group: project || ' ',
          title: titleOf(container),
          subtitle: [image.replace(/@sha256:.*$/, ''), [open.map(({ port }) => `:${port}`).join(' '), status === 'running' && used ? `${used.cpu.toFixed(1)} % · ${size(used.memory)}` : ''].filter(Boolean).join(' · ')].filter(Boolean).join('\n'),
          badges: [state],
          ...(started ? { since: started } : {}),
          actions,
        }
      }),
    },
    { type: 'buttons', actions: [{ id: 'storage', label: say('storage'), icon: 'folder', open: { view: 'storage' } }] },
  ]
  return { refreshSeconds: REFRESH_SECONDS, blocks }
}

/** @param {unknown} id @param {string} locale */
async function details(id, locale) {
  const say = words(locale)
  const container = await containerOf(id)
  if (!container) {
    return { blocks: [/** @type {Block} */ ({ type: 'empty', icon: 'database', title: say('gone'), actions: [{ id: 'back', label: say('back'), open: { view: 'overview' } }] })] }
  }
  measure()
  const [lines, others] = await Promise.all([logOf(container.id, 40), container.project ? containers() : []])
  const used = container.status === 'running' ? use?.use.get(container.id) : undefined
  const { open, inside } = portsOf(container)
  const name = titleOf(container)
  const own = others.filter(({ project }) => project === container.project)
  const stopped = !['running', 'restarting', 'paused'].includes(container.status)
  const started = timeOf(container.started)
  const finished = timeOf(container.finished)
  const mounts = (container.mounts ?? []).slice(0, 12)
  /** @type {Block[]} */
  const blocks = [
    { type: 'heading', level: 1, text: name, badges: [stateOf(container, say)], description: container.image },
    {
      type: 'buttons',
      actions: [
        { id: 'logs', label: say('allLogs'), icon: 'list', primary: true, open: { view: 'logs', params: { id: container.id } } },
        ...pagesOf(container).slice(0, 3).map(({ port }) => ({ id: `open-${port}`, label: say('openPort', { port }), icon: /** @type {const} */ ('globe') })),
        ...switches(container, say),
        { id: 'rm', label: say('remove'), icon: 'trash', destructive: true, confirm: say('confirmRemove', { name }), disabled: !stopped, ...(stopped ? {} : { description: say('stopFirst') }) },
      ],
    },
  ]
  if (used) {
    blocks.push({
      type: 'stats',
      items: [
        { label: say('cpu'), value: used.cpu / 100, format: 'percent' },
        { label: say('memory'), value: used.memory, format: 'bytes', note: say('ofLimit', { limit: size(used.limit) }), progress: { done: used.limit ? Math.min(100, Math.round((used.memory / used.limit) * 100)) : 0 } },
        { label: say('network'), value: used.net, note: say('inOut') },
        { label: say('disk'), value: used.disk, note: say('readWrite') },
      ],
    })
  }
  blocks.push(
    { type: 'heading', level: 3, text: say('lastLines') },
    lines ? { type: 'code', language: 'log', code: lines } : { type: 'text', muted: true, text: say('noLog') },
    {
      type: 'fields',
      title: say('about'),
      items: [
        ...(name === container.name ? [] : [{ label: say('fullName'), value: container.name, mono: true }]),
        ...(open.length + inside.length ? [{ label: say('ports'), value: [...open.map(({ port, to }) => `${port} → ${to}`), ...inside.map((port) => say('inside', { port }))].join('\n'), mono: true }] : []),
        ...(started ? [{ label: say('startedAt'), value: started, format: /** @type {const} */ ('dateTime') }] : []),
        ...(stopped && finished ? [{ label: say('finishedAt'), value: finished, format: /** @type {const} */ ('dateTime') }] : []),
        ...(container.restarts ? [{ label: say('restarts'), value: container.restarts }] : []),
        ...(container.folder ? [{ label: say('folder'), value: container.folder, mono: true }] : []),
        ...(mounts.length ? [{ label: say('volumes'), value: mounts.map(({ Type, Name, Source, Destination }) => `${Type === 'volume' ? (Name ?? Source).slice(0, 40) : Source} → ${Destination}`).join('\n'), mono: true }] : []),
      ],
    },
  )
  if (own.length > 1) {
    const running = own.filter(({ status }) => status === 'running').length
    blocks.push(
      { type: 'heading', level: 3, text: say('project', { name: container.project }), description: say('projectText', { running, count: own.length }) },
      {
        type: 'buttons',
        actions: [
          { id: 'all-start', label: say('startAll'), icon: 'play', disabled: running === own.length },
          { id: 'all-restart', label: say('restartAll'), icon: 'reload' },
          { id: 'all-stop', label: say('stopAll'), destructive: true, confirm: say('confirmStopAll', { name: container.project, count: own.length }), disabled: running === 0 },
        ],
      },
    )
  }
  return { refreshSeconds: REFRESH_SECONDS, scope: [container.project || name], blocks }
}

/** @type {{ at: number, rows: any[] } | null} */
let sizes = null
let adding = false
/** With many images Docker needs up to a minute to add up what they take. */
function addUp() {
  if (adding || (sizes && Date.now() - sizes.at < SIZES_FOR_MS)) return
  adding = true
  docker(['system', 'df', '--format', '{{json .}}'], 180_000)
    .then((text) => (sizes = { at: Date.now(), rows: jsonLines(text) }))
    .catch(() => {})
    .then(async () => {
      adding = false
      await kettu.call('views.refresh', { view: 'storage' }).catch(() => {})
      await kettu.call('ui.postMessage', { type: 'df', df: formatDf(sizes?.rows ?? null), loading: false }, { view: 'containers' }).catch(() => {})
    })
    .catch(() => {})
}

/** @param {any[] | null} rows */
function formatDf(rows) {
  if (!rows) return null
  const pick = (/** @type {string} */ type) => {
    const row = rows.find(({ Type }) => Type === type)
    if (!row) return { size: 0, reclaimable: 0, count: 0, active: 0 }
    return {
      size: bytes(String(row.Size ?? '0')),
      reclaimable: bytes(String(row.Reclaimable ?? '').replace(/\s*\(.*$/, '')),
      count: Number(row.TotalCount ?? 0) || 0,
      active: Number(row.Active ?? 0) || 0,
    }
  }
  return {
    images: pick('Images'),
    containers: pick('Containers'),
    volumes: pick('Local Volumes'),
    cache: pick('Build Cache'),
  }
}

/** Reads images, volumes and stopped-container counts for both block and custom storage views. @param {Container[]} [knownContainers] */
async function readStorage(knownContainers) {
  const list = ['image', 'ls', '--no-trunc', '--format', '{{json .}}']
  const [listed, nameless, rawVolumes, all] = await Promise.all([
    docker(list).then(jsonLines),
    // Docker lists these by itself up to version 28 and leaves them out since.
    docker([...list, '--filter', 'dangling=true']).then(jsonLines),
    docker(['volume', 'ls', '--format', '{{json .}}']).then(jsonLines),
    knownContainers ? Promise.resolve(knownContainers) : containers(),
  ])
  addUp()
  const usersOf = (/** @type {(container: Container) => boolean} */ uses) => all.filter(uses).map((container) => ({ id: container.id, name: container.name, title: titleOf(container) }))
  const stopped = all.filter(({ status }) => status === 'exited' || status === 'created' || status === 'dead')
  const merged = [...listed.filter(({ ID: id }) => !nameless.some((image) => image.ID === id)), ...nameless]
  const images = merged
    .map((image) => {
      const id = String(image.ID ?? '')
      const repo = String(image.Repository ?? '<none>')
      const tag = String(image.Tag ?? '<none>')
      const named = repo !== '<none>'
      const name = named ? `${repo}${tag === '<none>' ? '' : `:${tag}`}` : ''
      const amount = bytes(String(image.Size ?? '0'))
      const created = timeOf(String(image.CreatedAt ?? '').replace(/^(\S+) (\S+) ([+-]\d{2})(\d{2}).*$/, '$1T$2$3:$4'))
      const users = usersOf(({ imageId }) => imageId === id)
      return {
        rowId: `${id} ${named && tag !== '<none>' ? name : ''}`,
        id,
        shortId: id.replace('sha256:', '').slice(0, 12),
        repo: named ? repo : '',
        tag: tag !== '<none>' ? tag : '',
        name,
        dangling: !named,
        size: amount,
        created,
        users,
      }
    })
    .sort((a, b) => b.size - a.size)
  const volumes = rawVolumes.slice(0, 500).map(({ Name, Driver }) => {
    const name = String(Name ?? '')
    const users = usersOf(({ mounts }) => (mounts ?? []).some((mount) => mount.Name === name))
    return { name, driver: String(Driver ?? 'local'), users }
  })
  return {
    images: images.slice(0, 500),
    volumes,
    danglingCount: nameless.length,
    stoppedCount: stopped.length,
    df: formatDf(sizes?.rows ?? null),
    dfLoading: adding,
  }
}

/** @param {string} locale */
async function storage(locale) {
  const say = words(locale)
  const data = await readStorage()
  const tile = (/** @type {string} */ type, /** @type {string} */ label) => {
    const row = sizes?.rows.find(({ Type }) => Type === type)
    const free = bytes(String(row?.Reclaimable ?? '').replace(/\s*\(.*$/, ''))
    return { label, value: row ? bytes(String(row.Size)) : '—', format: /** @type {const} */ ('bytes'), note: !row ? say('reading') : free > 0 ? say('unusedShare', { size: size(free) }) : say('count', { count: row.TotalCount }) }
  }
  /** @type {Block[]} */
  const blocks = [
    { type: 'stats', items: [tile('Images', say('images')), tile('Containers', say('containers')), tile('Local Volumes', say('volumeList')), tile('Build Cache', say('buildCache'))] },
    { type: 'heading', level: 3, text: say('cleanup') },
    {
      type: 'buttons',
      actions: [
        { id: 'clean-images', label: say('cleanDangling'), description: say('cleanDanglingText'), destructive: true, confirm: say('confirmDangling'), disabled: data.danglingCount === 0 },
        { id: 'clean-cache', label: say('cleanCache'), description: say('cleanCacheText'), destructive: true, confirm: say('confirmCache') },
        { id: 'clean-containers', label: say('cleanStopped'), description: say('cleanStoppedText', { count: data.stoppedCount }), destructive: true, confirm: say('confirmStopped', { count: data.stoppedCount }), disabled: data.stoppedCount === 0 },
      ],
    },
    {
      type: 'table',
      id: 'images',
      title: say('images'),
      columns: [
        { key: 'name', label: say('image'), sortable: true },
        { key: 'size', label: say('size'), format: 'bytes', sortable: true },
        { key: 'created', label: say('created'), format: 'ago', sortable: true },
        { key: 'used', label: say('usedBy') },
      ],
      sort: { column: 'size', descending: true },
      rows: data.images.map((image) => {
        const display = image.name || say('untagged')
        return {
          id: image.rowId,
          cells: { name: { value: display, note: image.shortId }, size: image.size, created: image.created, used: image.users.map((u) => u.name).slice(0, 3).join(', ') },
          actions: [{ id: 'remove-image', label: say('remove'), icon: 'trash', destructive: true, confirm: say('confirmImage', { name: display }), disabled: image.users.length > 0, ...(image.users.length ? { description: say('inUse') } : {}) }],
        }
      }),
      empty: { title: say('noImages') },
    },
    {
      type: 'table',
      id: 'volumes',
      title: say('volumeList'),
      columns: [
        { key: 'name', label: say('fullName'), sortable: true, mono: true },
        { key: 'used', label: say('usedBy') },
      ],
      rows: data.volumes.map((volume) => ({
        id: volume.name,
        cells: { name: volume.name, used: volume.users.map((u) => u.name).slice(0, 3).join(', ') },
        actions: [{ id: 'remove-volume', label: say('remove'), icon: 'trash', destructive: true, confirm: say('confirmVolume', { name: volume.name }), disabled: volume.users.length > 0, ...(volume.users.length ? { description: say('inUse') } : {}) }],
      })),
      empty: { title: say('noVolumes') },
    },
  ]
  return { scope: [say('storage')], blocks }
}

// ---- Custom workbench snapshot

/** Serializes a container for the high-fidelity custom workbench UI. @param {Container} container @param {Say} say */
function serializeContainer(container, say) {
  const { open, inside } = portsOf(container)
  const web = new Set(pagesOf(container).map(({ port }) => port))
  const used = container.status === 'running' ? (use?.use.get(container.id) ?? null) : null
  return {
    id: container.id,
    shortId: container.id.slice(0, 12),
    name: container.name,
    title: titleOf(container),
    image: container.image.replace(/@sha256:.*$/, ''),
    imageId: container.imageId,
    status: container.status,
    exit: container.exit,
    oom: container.oom,
    health: container.health,
    state: stateOf(container, say),
    project: container.project,
    service: container.service,
    folder: container.folder,
    started: timeOf(container.started),
    finished: timeOf(container.finished),
    restarts: container.restarts,
    ports: open.map(({ port, to }) => ({ port, to, web: web.has(port) })),
    insidePorts: inside,
    mounts: (container.mounts ?? []).slice(0, 16).map(({ Type, Name, Source, Destination }) => ({
      type: Type,
      name: Name ?? '',
      source: Source,
      destination: Destination,
    })),
    use: used,
  }
}

/** @param {string} frame @param {string} locale @param {boolean} [wantStorage] */
async function sendSnapshot(frame, locale, wantStorage = false) {
  const reply = (/** @type {object} */ message) => kettu.call('ui.postMessage', /** @type {any} */ (message), { frame }).catch(() => 0)
  const say = words(locale)
  try {
    const [all, meta] = await Promise.all([containers(), readEngineMeta()])
    measure()
    const runningCount = all.filter(({ status }) => status === 'running').length
    syncBadge(runningCount)
    const payload = {
      type: 'snapshot',
      engine: {
        status: 'running',
        context: meta.context || 'default',
        version: meta.version,
      },
      containers: all.slice(0, 1000).map((c) => serializeContainer(c, say)),
      use: use ? Object.fromEntries(use.use) : {},
      df: formatDf(sizes?.rows ?? null),
      dfLoading: adding,
    }
    await reply(payload)
    if (wantStorage) {
      const st = await readStorage(all)
      await reply({ type: 'storage', ...st })
    }
  } catch (error) {
    if (error instanceof NoDocker) {
      syncBadge(null)
      launchableWsl = new Set(error.stoppedWsl)
      const [desktop, ctx] = await Promise.all([
        error.kind === 'stopped' && !error.wslDistro ? findDesktopApps() : Promise.resolve([]),
        error.kind === 'stopped' && !error.wslDistro ? ask(['context', 'show'], 2500).then((r) => (r.exitCode === 0 ? r.stdout.trim() : '')).catch(() => '') : Promise.resolve(''),
      ])
      const wslApps = error.kind === 'stopped' ? error.stoppedWsl.map((d) => `${WSL_PREFIX}${d}`) : []
      const apps = [...desktop, ...wslApps]
      const hintContext = error.wslDistro
        ? `wsl:${error.wslDistro}`
        : ctx || (/orbstack/i.test(error.hint) ? 'orbstack' : /rancher/i.test(error.hint) ? 'rancher-desktop' : /docker\.raw\.sock|desktop/i.test(error.hint) ? 'desktop-linux' : '')
      await reply({
        type: 'status',
        kind: error.kind,
        context: hintContext,
        apps,
        program: runner?.display ?? (error.wslDistro ? `wsl:${error.wslDistro}` : ''),
      })
      return
    }
    await reply({
      type: 'error',
      text: say('failed', { why: error instanceof Error ? error.message : String(error) }),
    })
  }
}

// ---- Logs

/** @param {string} text */
const plain = (text) => text.replace(/\x1b(?:\[[\d;:]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\^_])/g, '').replace(/\r/g, '')
/**
 * The last lines of a log as text. Docker gives what went to each of the two outputs by itself, so
 * they are put in order by their times.
 * @param {string} id @param {number} count @param {number} [most]
 */
async function logOf(id, count, most = 45_000) {
  const answer = await ask(['logs', '--timestamps', '--tail', String(count), id])
  const lines = [answer.stdout, answer.exitCode === 0 ? answer.stderr : ''].flatMap((text) => text.split('\n')).filter((line) => /^\d{4}-/.test(line))
  // Times are written with as many digits each, so they sort as text.
  const at = (/** @type {string} */ line) => line.slice(0, line.indexOf(' '))
  lines.sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0))
  return plain(lines.slice(-count).map((line) => line.slice(line.indexOf(' ') + 1)).join('\n')).slice(-most)
}

/** The logs that pages follow, by the program that reads each. @type {Map<string, { frame: string, prefix: string, seen: number, container: string, locale: string, rest: Record<string, string> }>} */
const followed = new Map()
/** A page says every while that it is still there; a program without one has nobody to read for. */
const SILENT_MS = 50_000
let watching = false
function watch() {
  if (watching || followed.size === 0) return
  watching = true
  setTimeout(() => {
    watching = false
    for (const [id, { seen }] of followed) if (Date.now() - seen > SILENT_MS) stopFollowing(id)
    watch()
  }, 15_000)
}
/** @param {string} id */
function stopFollowing(id) {
  followed.delete(id)
  kettu.call('process.kill', { id }).catch(() => {})
}
/** @param {string} frame */
function stopFrameLogs(frame) {
  for (const [other, one] of followed) if (one.frame === frame) stopFollowing(other)
}

/** @param {string} frame @param {unknown} id @param {string} locale @param {string} [prefix] */
async function follow(frame, id, locale, prefix = '') {
  stopFrameLogs(frame)
  const say = words(locale)
  const reply = (/** @type {object} */ message) => kettu.call('ui.postMessage', /** @type {any} */ (message), { frame })
  try {
    const container = await containerOf(id)
    if (!container) return void (await reply({ type: `${prefix}error`, text: say('gone') }))
    const active = runner
    if (!active) throw new NoDocker('missing')
    await reply({ type: `${prefix}open`, id: container.id, name: titleOf(container), state: stateOf(container, say) })
    const { id: reader } = await kettu.call('process.start', {
      command: active.command,
      args: [...active.prefix, 'logs', '--timestamps', '--follow', '--tail', '1000', container.id],
      ...(active.env ? { env: active.env } : {}),
    })
    followed.set(reader, { frame, prefix, seen: Date.now(), container: container.id, locale, rest: { stdout: '', stderr: '' } })
    watch()
  } catch (error) {
    await reply({ type: `${prefix}error`, text: error instanceof NoDocker ? say(error.kind) : say('failed', { why: error instanceof Error ? error.message : String(error) }) })
  }
}

kettu.on('process.output', async ({ id, stream, text }) => {
  const log = followed.get(id)
  if (!log) return
  const lines = (log.rest[stream] + text).split('\n')
  log.rest[stream] = lines.pop() ?? ''
  if (lines.length === 0) return
  const pages = await kettu.call('ui.postMessage', { type: `${log.prefix}lines`, id: log.container, stream, text: lines.join('\n') }, { frame: log.frame }).catch(() => 1)
  if (pages === 0) stopFollowing(id)
})
kettu.on('process.exit', async ({ id }) => {
  const log = followed.get(id)
  followed.delete(id)
  if (!log) return
  for (const [stream, text] of Object.entries(log.rest)) if (text) await kettu.call('ui.postMessage', { type: `${log.prefix}lines`, id: log.container, stream, text }, { frame: log.frame }).catch(() => 0)
  const say = words(log.locale)
  const container = await containerOf(log.container).catch(() => null)
  await kettu.call('ui.postMessage', { type: `${log.prefix}end`, id: log.container, state: container ? stateOf(container, say) : { text: say('gone'), tone: 'neutral' } }, { frame: log.frame }).catch(() => 0)
})

kettu.on('ui.message', async ({ view, frame, message, params, locale }) => {
  const msg = /** @type {Record<string, any>} */ (message ?? {})
  if (view === 'logs') {
    if (msg.type === 'open') return follow(frame, params?.id, locale)
    if (msg.type === 'here') for (const log of followed.values()) if (log.frame === frame) log.seen = Date.now()
    return
  }
  if (view !== 'containers') return
  const reply = (/** @type {object} */ payload) => kettu.call('ui.postMessage', /** @type {any} */ (payload), { frame }).catch(() => 0)
  const say = words(locale)
  if (msg.type === 'init' || msg.type === 'refresh') {
    await sendSnapshot(frame, locale, Boolean(msg.wantStorage))
    return
  }
  if (msg.type === 'storage') {
    try {
      const st = await readStorage()
      await reply({ type: 'storage', ...st })
    } catch (error) {
      if (error instanceof NoDocker) return void (await sendSnapshot(frame, locale, false))
      await reply({ type: 'toast', tone: 'danger', text: say('failed', { why: error instanceof Error ? error.message : String(error) }) })
    }
    return
  }
  if (msg.type === 'follow') {
    await follow(frame, msg.id, locale, 'log-')
    return
  }
  if (msg.type === 'unfollow') {
    stopFrameLogs(frame)
    return
  }
  if (msg.type === 'here') {
    for (const log of followed.values()) if (log.frame === frame) log.seen = Date.now()
    return
  }
  if (msg.type === 'guide') {
    await kettu.call('system.open', 'https://docs.docker.com/get-started/get-docker/').catch(() => {})
    return
  }
  if (msg.type === 'launch') {
    const app = String(msg.app ?? '')
    if (LAUNCHABLE.has(app)) {
      try {
        await kettu.call('process.run', { command: '/usr/bin/open', args: ['-a', app], timeoutMs: 8000 })
        await reply({ type: 'launching', app })
      } catch (error) {
        await reply({ type: 'toast', tone: 'danger', text: say('failed', { why: error instanceof Error ? error.message : String(error) }) })
      }
      return
    }
    if (app.startsWith(WSL_PREFIX)) {
      const distro = app.slice(WSL_PREFIX.length)
      if (!launchableWsl.has(distro) || !WSL_DISTRO_NAME.test(distro) || !wslProgram) return
      try {
        await kettu.call('process.run', {
          command: wslProgram,
          args: ['-d', distro, '--cd', '~', '--exec', 'true'],
          env: WSL_ENV,
          timeoutMs: 15_000,
        })
        wslCache = null
        await reply({ type: 'launching', app })
      } catch (error) {
        await reply({ type: 'toast', tone: 'danger', text: say('failed', { why: error instanceof Error ? error.message : String(error) }) })
      }
    }
    return
  }
  if (msg.type === 'openPort') {
    const container = await containerOf(msg.id).catch(() => null)
    const port = Number(msg.port)
    if (container && portsOf(container).open.some((one) => one.port === port)) {
      await kettu.call('system.open', `http://localhost:${port}`).catch(() => {})
    }
    return
  }
  if (msg.type === 'act') {
    const action = String(msg.action ?? '')
    const isStorage = ['clean-images', 'clean-cache', 'clean-containers', 'remove-image', 'remove-volume'].includes(action)
    try {
      let result
      if (['all-start', 'all-restart', 'all-stop'].includes(action) && typeof msg.project === 'string' && msg.project) {
        const command = action.slice('all-'.length)
        const own = (await containers()).filter(({ project, status }) => project === msg.project && (command !== 'stop' || status !== 'exited'))
        if (own.length > 0) {
          await docker([command, ...own.map(({ id }) => id)], 110_000)
          use = null
          result = { notice: say(/** @type {Word} */ (`done_${command}`), { name: msg.project }) }
        }
      } else {
        result = await act({
          view: isStorage ? 'storage' : 'containers',
          action,
          row: typeof msg.row === 'string' ? msg.row : typeof msg.id === 'string' ? msg.id : undefined,
          params: typeof msg.id === 'string' ? { id: msg.id } : {},
          locale,
        })
      }
      if (result && 'error' in result && result.error) {
        await reply({ type: 'toast', tone: 'danger', text: result.error })
      } else if (result && 'notice' in result && result.notice) {
        await reply({ type: 'toast', tone: 'success', text: result.notice })
      }
      if (action === 'rm') stopFrameLogs(frame)
      await sendSnapshot(frame, locale, isStorage || Boolean(msg.wantStorage))
    } catch (error) {
      await reply({
        type: 'toast',
        tone: 'danger',
        text: error instanceof NoDocker ? say(error.kind) : say('refused', { why: error instanceof Error ? error.message : String(error) }),
      })
    }
  }
})

// ---- What the user does (block views)

kettu.on('view.data', async ({ view, params, locale }) => {
  try {
    if (view === 'containers' || view === 'overview') return await overview(locale)
    if (view === 'container') return await details(params.id, locale)
    if (view === 'storage') return await storage(locale)
    if (view === 'log') {
      const say = words(locale)
      const container = await containerOf(params.id)
      if (!container) return await details(params.id, locale)
      const lines = await logOf(container.id, 400)
      return {
        refreshSeconds: REFRESH_SECONDS,
        blocks: [
          { type: 'heading', level: 1, text: titleOf(container), badges: [stateOf(container, say)] },
          lines ? { type: 'code', language: 'log', code: lines } : { type: 'text', muted: true, text: say('noLog') },
        ],
      }
    }
  } catch (error) {
    return trouble(error, locale)
  }
})

/** Tells of what Docker removed. @param {string} text @param {Say} say */
function freed(text, say) {
  sizes = null
  const amount = /(?:Total reclaimed space|Total):\s*([\d.]+\s*\w+)/.exec(text)?.[1]
  return { notice: amount && bytes(amount) > 0 ? say('freed', { size: size(bytes(amount)) }) : say('nothing') }
}

/** @param {{ view: string, action: string, row?: string, params: Record<string, string>, locale: string }} request */
async function act({ view, action, row, params, locale }) {
  const say = words(locale)
  if (action === 'guide') return void (await kettu.call('system.open', 'https://docs.docker.com/get-started/get-docker/'))
  if (view === 'storage') {
    if (action === 'clean-images') return freed(await docker(['image', 'prune', '--force'], 110_000), say)
    if (action === 'clean-cache') return freed(await docker(['builder', 'prune', '--all', '--force'], 110_000), say)
    if (action === 'clean-containers') return freed(await docker(['container', 'prune', '--force'], 110_000), say)
    if (action === 'remove-image') {
      // By its name, so that an image with a second one stays under that.
      const [id = '', name = ''] = (row ?? '').split(' ')
      if (!/^sha256:[a-f0-9]{64}$/.test(id) || name.startsWith('-')) return
      await docker(['image', 'rm', name || id], 110_000)
      sizes = null
      return { notice: say('removed', { name: name || id.slice(7, 19) }) }
    }
    if (action === 'remove-volume' && row && VOLUME.test(row)) {
      await docker(['volume', 'rm', row], 110_000)
      sizes = null
      return { notice: say('removed', { name: row }) }
    }
    return
  }
  const container = await containerOf(row ?? params.id)
  if (!container) return { error: say('gone') }
  if (action.startsWith('open-')) {
    const port = Number(action.slice('open-'.length))
    if (portsOf(container).open.some((one) => one.port === port)) await kettu.call('system.open', `http://localhost:${port}`)
    return
  }
  if (['all-start', 'all-restart', 'all-stop'].includes(action) && container.project) {
    const command = action.slice('all-'.length)
    const own = (await containers()).filter(({ project, status }) => project === container.project && (command !== 'stop' || status !== 'exited'))
    await docker([command, ...own.map(({ id }) => id)], 110_000)
    use = null
    return { notice: say(/** @type {Word} */ (`done_${command}`), { name: container.project }) }
  }
  if (!['start', 'stop', 'restart', 'unpause', 'rm'].includes(action)) return
  await docker([action, container.id], 110_000)
  use = null
  return { notice: say(/** @type {Word} */ (`done_${action}`), { name: titleOf(container) }), ...(action === 'rm' ? { open: { view: 'overview' } } : {}) }
}
kettu.on('view.action', async ({ view, action, row, params, locale }) => {
  const say = words(locale)
  try {
    return await act({ view, action, row, params: params ?? {}, locale })
  } catch (error) {
    return { error: error instanceof NoDocker ? say(error.kind) : say('refused', { why: error instanceof Error ? error.message : String(error) }) }
  }
})

kettu.on('action.run', async ({ action }) => (action === 'open' ? { open: { view: 'containers' } } : undefined))

// ---- `@` in a message: what a container is doing and what it wrote last

kettu.on('mention.search', async ({ query, locale }) => {
  const say = words(locale)
  const typed = query.trim().toLowerCase()
  try {
    const all = (await containers()).filter(({ name, image, project }) => `${name} ${image} ${project}`.toLowerCase().includes(typed))
    all.sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running'))
    return {
      items: all.slice(0, 20).map((container) => ({
        id: container.id,
        title: titleOf(container).slice(0, 200),
        subtitle: container.project ? `${container.project} · ${container.image}`.slice(0, 200) : container.image.slice(0, 200),
        end: stateOf(container, say).text,
        icon: /** @type {const} */ ('list'),
        word: `${container.name}-logs`,
      })),
    }
  } catch {
    return { items: [] }
  }
})
kettu.on('mention.content', async ({ item }) => {
  const container = await containerOf(item)
  if (!container) throw new Error(TEXT.en.gone)
  const lines = await logOf(container.id, 200, 15_000)
  const { text } = stateOf(container, words('en'))
  return { title: `Logs of ${container.name}`.slice(0, 200), text: `Docker container ${container.name} (image ${container.image}). State: ${text}. Its last log lines:\n\n${lines || '(none)'}` }
})
