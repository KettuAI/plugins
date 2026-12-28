export const TEXT = {
  en: {
    containers: 'Containers', images: 'Images', volumes: 'Volumes', storage: 'Storage',
    running: 'Running', stopped: 'Stopped', starting: 'Starting…', offline: 'Offline', loading: 'Checking…',
    refresh: 'Refresh', retry: 'Retry', more: 'More actions',
    searchContainers: 'Filter containers…', searchImages: 'Filter images…', searchVolumes: 'Filter volumes…',
    all: 'All', onlyRunning: 'Running', onlyStopped: 'Stopped', inUse: 'In use', unused: 'Unused', untagged: 'Untagged',
    standalone: 'Standalone',
    noContainers: 'No containers', noContainersDesc: 'Containers will appear here once you or an agent starts one.',
    noMatch: 'No matching containers', noMatchDesc: 'Try another filter or keyword.',
    noImages: 'No images', noVolumes: 'No volumes',
    start: 'Start', stop: 'Stop', restart: 'Restart', resume: 'Resume', remove: 'Remove', logs: 'Logs',
    startAll: 'Start stack', stopAll: 'Stop stack', restartAll: 'Restart stack',
    openPort: 'Open :{port} in browser', stopFirst: 'Stop container first',
    tabLogs: 'Logs', tabOverview: 'Info', tabStack: 'Stack', back: 'Back', close: 'Close inspector',
    filterLogs: 'Filter logs…', times: 'Time', wrap: 'Wrap', clear: 'Clear logs', copy: 'Copy', copyLogs: 'Copy logs', copied: 'Copied',
    down: 'Jump to end', downNew: '{count} new', readingLog: 'Connecting to log stream…',
    noLog: 'No log output yet', noLogMatch: 'No matching lines', logEnded: 'Log stream ended', reconnect: 'Reconnect',
    telemetry: 'Resources', cpu: 'CPU', memory: 'Memory', network: 'Net I/O', diskIo: 'Disk I/O',
    details: 'Details', fullName: 'Name', containerId: 'Container ID', image: 'Image',
    project: 'Compose', folder: 'Directory', startedAt: 'Started', finishedAt: 'Stopped',
    restarts: 'Restarts', ports: 'Ports', insideOnly: '{port} (internal)', mounts: 'Mounts',
    stackSummary: '{running} of {count} running',
    colImage: 'Image', colSize: 'Size', colCreated: 'Created', colUsedBy: 'Used by', colVolume: 'Volume', colDriver: 'Driver',
    totalDisk: 'Docker disk usage', reclaimable: '{size} reclaimable', calculating: 'Calculating…',
    buildCache: 'Build cache', cleanupTitle: 'Storage cleanup',
    cleanDangling: 'Untagged images', cleanDanglingDesc: 'Remove dangling image layers left from earlier builds.',
    cleanStopped: 'Stopped containers', cleanStoppedDesc: '{count} stopped containers can be removed.',
    cleanCache: 'Unused build cache', cleanCacheDesc: 'Clears build cache layers not currently in use.',
    runClean: 'Clean…', cancel: 'Cancel', confirm: 'Confirm',
    confirmStopTitle: 'Stop {name}?', confirmStopBody: 'Active connections to this container will close.',
    confirmRemoveTitle: 'Remove {name}?', confirmRemoveBody: 'Data written outside mounted volumes will be permanently lost.',
    confirmStopAllTitle: 'Stop stack {name}?', confirmStopAllBody: 'Stops all {count} containers in this Compose project.',
    confirmImageTitle: 'Remove image {name}?', confirmImageBody: 'It will need to be pulled or built again when needed.',
    confirmVolumeTitle: 'Delete volume {name}?', confirmVolumeBody: 'All data inside this volume will be permanently deleted.',
    confirmDanglingTitle: 'Remove untagged images?', confirmDanglingBody: 'Deletes all unused dangling images.',
    confirmStoppedTitle: 'Remove {count} stopped containers?', confirmStoppedBody: 'Data written outside volumes will be permanently lost.',
    confirmCacheTitle: 'Clear unused build cache?', confirmCacheBody: 'Removes build cache layers not currently in use.',
    stoppedTitle: 'Docker is not running', stoppedDesc: 'Start Docker Desktop, OrbStack, or the local / WSL 2 docker daemon. This view reconnects automatically.',
    launchApp: 'Start {app}', launchingApp: 'Starting {app}…', chooseRuntime: 'Choose desktop client',
    missingTitle: 'Docker not found', missingDesc: 'Install Docker Desktop, OrbStack, or Docker in WSL 2, or configure the docker path or WSL 2 distribution in plugin settings.',
    installGuide: 'Install Docker',
    deniedTitle: 'Permission denied', deniedDesc: 'Add your Linux or WSL 2 user to the docker group and sign in again.',
    autoPoll: 'Auto-checking every 5s', fastPoll: 'Waiting for daemon…',
    statusRunning: '{running} / {total} running', statusFailed: '{failed} failed',
    upFor: 'Up {time}', stoppedAgo: 'Stopped {time} ago', ago: '{time} ago', justNow: 'just now',
    contextLabel: 'context: {name}',
  },
  'zh-CN': {
    containers: '容器', images: '镜像', volumes: '数据卷', storage: '存储',
    running: '运行中', stopped: '未运行', starting: '正在启动…', offline: '未连接', loading: '检测中…',
    refresh: '刷新', retry: '重试', more: '更多操作',
    searchContainers: '筛选容器…', searchImages: '筛选镜像…', searchVolumes: '筛选数据卷…',
    all: '全部', onlyRunning: '运行中', onlyStopped: '已停止', inUse: '使用中', unused: '未使用', untagged: '未命名',
    standalone: '独立容器',
    noContainers: '暂无容器', noContainersDesc: '你或智能体启动容器后会自动显示在这里。',
    noMatch: '没有匹配的容器', noMatchDesc: '试试其他关键词或状态筛选。',
    noImages: '暂无镜像', noVolumes: '暂无数据卷',
    start: '启动', stop: '停止', restart: '重启', resume: '继续运行', remove: '删除', logs: '查看日志',
    startAll: '启动整个项目', stopAll: '停止整个项目', restartAll: '重启整个项目',
    openPort: '在浏览器打开 :{port}', stopFirst: '请先停止容器',
    tabLogs: '日志', tabOverview: '信息', tabStack: '堆栈', back: '返回列表', close: '关闭面板',
    filterLogs: '过滤日志…', times: '时间', wrap: '换行', clear: '清空日志', copy: '复制', copyLogs: '复制日志', copied: '已复制',
    down: '跳到末尾', downNew: '{count} 行新日志', readingLog: '正在连接日志流…',
    noLog: '暂无日志输出', noLogMatch: '没有匹配的日志行', logEnded: '日志流已结束', reconnect: '重连',
    telemetry: '资源监控', cpu: 'CPU', memory: '内存', network: '网络', diskIo: '磁盘',
    details: '容器信息', fullName: '名称', containerId: '容器 ID', image: '镜像',
    project: 'Compose 项目', folder: '工作目录', startedAt: '启动于', finishedAt: '停止于',
    restarts: '重启次数', ports: '端口', insideOnly: '{port}（仅内部）', mounts: '挂载卷',
    stackSummary: '{running} / {count} 运行中',
    colImage: '镜像', colSize: '大小', colCreated: '创建于', colUsedBy: '使用者', colVolume: '数据卷', colDriver: '驱动',
    totalDisk: 'Docker 磁盘占用', reclaimable: '可释放 {size}', calculating: '正在统计…',
    buildCache: '构建缓存', cleanupTitle: '空间清理',
    cleanDangling: '未命名镜像', cleanDanglingDesc: '清理历史构建遗留的悬空镜像层。',
    cleanStopped: '已停止的容器', cleanStoppedDesc: '当前有 {count} 个已停止的容器可删除。',
    cleanCache: '未使用的构建缓存', cleanCacheDesc: '释放构建缓存空间，下次构建可能稍慢。',
    runClean: '清理…', cancel: '取消', confirm: '确定',
    confirmStopTitle: '停止容器 {name}？', confirmStopBody: '正在访问该容器的连接会被中断。',
    confirmRemoveTitle: '删除容器 {name}？', confirmRemoveBody: '未保存在挂载卷中的数据将永久丢失。',
    confirmStopAllTitle: '停止项目 {name}？', confirmStopAllBody: '将停止该项目中的全部 {count} 个容器。',
    confirmImageTitle: '删除镜像 {name}？', confirmImageBody: '以后使用时需要重新拉取或构建。',
    confirmVolumeTitle: '删除数据卷 {name}？', confirmVolumeBody: '数据卷内的全部数据将被永久删除且无法恢复。',
    confirmDanglingTitle: '删除未命名镜像？', confirmDanglingBody: '清理所有未被容器使用的悬空镜像。',
    confirmStoppedTitle: '删除 {count} 个已停止容器？', confirmStoppedBody: '未保存在挂载卷中的数据将永久丢失。',
    confirmCacheTitle: '清空未使用的构建缓存？', confirmCacheBody: '删除所有当前未使用的构建缓存层。',
    stoppedTitle: 'Docker 未运行', stoppedDesc: '启动 Docker Desktop、OrbStack 或本机 / WSL2 中的 docker 服务后，容器与日志会自动载入。',
    launchApp: '启动 {app}', launchingApp: '正在启动 {app}…', chooseRuntime: '切换要启动的客户端',
    missingTitle: '未找到 Docker', missingDesc: '请安装 Docker Desktop、OrbStack 或本机 / WSL2 中的 Docker，或在插件设置中指定 docker 路径或 WSL2 发行版。',
    installGuide: '安装指南',
    deniedTitle: '没有 Docker 权限', deniedDesc: '在 Linux 或 WSL2 上请将当前用户加入 docker 用户组并重新登录。',
    autoPoll: '每 5 秒自动检测', fastPoll: '正在等待服务就绪…',
    statusRunning: '{running} / {total} 运行中', statusFailed: '{failed} 个异常',
    upFor: '已运行 {time}', stoppedAgo: '{time}前停止', ago: '{time}前', justNow: '刚刚',
    contextLabel: 'context: {name}',
  },
}

export function makeT(locale) {
  const dict = TEXT[locale] ?? TEXT.en
  return (key, values = {}) => (dict[key] ?? TEXT.en[key] ?? key).replace(/\{(\w+)\}/g, (_m, k) => String(values[k] ?? ''))
}

export function fmtSize(amount) {
  if (!Number.isFinite(amount) || amount < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let u = 0
  let v = amount
  while (v >= 1000 && u < units.length - 1) { v /= 1000; u += 1 }
  return `${v < 10 && u > 1 ? v.toFixed(1) : Math.round(v)} ${units[u]}`
}

export function fmtDuration(ms, locale) {
  if (!ms || ms < 0) return makeT(locale)('justNow')
  const zh = locale === 'zh-CN'
  const s = Math.floor(ms / 1000)
  if (s < 60) return zh ? `${s} 秒` : `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return zh ? `${m} 分钟` : `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) {
    const rem = m % 60
    return zh ? (rem ? `${h} 小时 ${rem} 分` : `${h} 小时`) : rem ? `${h}h ${rem}m` : `${h}h`
  }
  const d = Math.floor(h / 24)
  const rem = h % 24
  return zh ? (rem ? `${d} 天 ${rem} 小时` : `${d} 天`) : rem ? `${d}d ${rem}h` : `${d}d`
}

export function fmtDateTime(ms, locale) {
  if (!ms) return '—'
  try {
    return new Intl.DateTimeFormat(locale || 'en', { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(ms))
  } catch {
    return new Date(ms).toLocaleString()
  }
}
