export const TEXT = {
  en: {
    overview: 'Overview', processes: 'Processes', ports: 'Ports', disks: 'Disks',
    mac: 'macOS', linux: 'Linux', windows: 'Windows',
    loading: 'Reading system telemetry…', errorTitle: 'Unable to read system status', retry: 'Retry',
    refresh: 'Refresh', pause: 'Pause updates', resume: 'Resume updates', paused: 'Paused', live: 'Live · 5s',
    cpu: 'CPU', cpuUser: 'User', cpuSys: 'System', cpuIdle: 'Idle', cores: '{count} cores', loadAvg: 'Load {avg}',
    memory: 'Memory', memApp: 'App', memWired: 'Wired', memComp: 'Compressed', ofTotal: 'of {total}',
    pressureNormal: 'Normal', pressureHigh: 'Elevated', pressureCritical: 'High pressure',
    swap: 'Swap', swapNone: 'Not in use',
    uptime: 'Uptime', listeningCount: '{count} listening',
    historyTitle: 'CPU & Memory history', historySub: 'Last {count} samples',
    topProcesses: 'Busiest processes', activePorts: 'Listening ports', diskSummary: 'Storage',
    viewAll: 'View all', viewAllCount: 'View all ({count})',
    searchProcesses: 'Filter processes or PID…', searchPorts: 'Filter port, program or folder…',
    all: 'All', highLoad: 'Active', withPorts: 'With ports',
    scopeAll: 'All', scopeLocal: 'Local only', scopeNetwork: 'Network',
    colProcess: 'Process', colPid: 'PID', colCpu: 'CPU', colMemory: 'Memory', colPorts: 'Ports', colUptime: 'Started',
    colPort: 'Port', colScope: 'Access', colProgram: 'Program', colFolder: 'Directory',
    local: 'Local', network: 'Network', localLong: 'This computer only (loopback)', networkLong: 'Reachable on local network',
    tagKettu: 'Kettu', tagSystem: 'System', unknownProgram: 'Another user’s process',
    openBrowser: 'Open in browser', copyUrl: 'Copy URL', copyPid: 'Copy PID', copyPath: 'Copy directory',
    copied: 'Copied',
    stop: 'Stop', forceStop: 'Force stop', more: 'More actions', back: 'Back', close: 'Close inspector',
    confirmStopTitle: 'Stop {name} ({pid})?', confirmStopBody: 'Sends a termination signal so the process can save and exit cleanly.',
    confirmForceTitle: 'Force stop {name} ({pid})?', confirmForceBody: 'Ends the process immediately. Any unsaved work will be lost.',
    cancel: 'Cancel', confirm: 'Stop', confirmForceBtn: 'Force stop',
    protectedKettu: 'Kettu runs in this process and cannot be stopped here.',
    protectedInit: 'System root process (PID 1) cannot be stopped.',
    telemetry: 'Live usage', details: 'Process details', portDetails: 'Port details',
    parentPid: 'Parent PID', startedAt: 'Started', runningFor: 'Running for',
    addresses: 'Bind addresses', directory: 'Working directory', childProcesses: 'Child processes ({count})',
    openProcess: 'Inspect process',
    noProcesses: 'No matching processes', noProcessesDesc: 'Try another keyword or filter.',
    noPorts: 'No listening ports', noPortsDesc: 'No TCP program is currently listening on a port.',
    noPortMatch: 'No matching ports', noPortMatchDesc: 'Try another port number, program name, or scope filter.',
    portsNotice: 'Processes belonging to other users or system daemons may be hidden by the OS.',
    diskFree: '{free} available', diskUsedOf: '{used} used of {total}', diskCount: '{count} volumes',
    noDisks: 'No disks reported',
    statusProcesses: '{count} processes', statusPorts: '{count} ports',
    ago: '{time} ago', justNow: 'just now',
  },
  'zh-CN': {
    overview: '概览', processes: '进程', ports: '端口', disks: '磁盘',
    mac: 'macOS', linux: 'Linux', windows: 'Windows',
    loading: '正在读取本机状态…', errorTitle: '无法读取系统状态', retry: '重试',
    refresh: '刷新', pause: '暂停采样', resume: '恢复采样', paused: '已暂停', live: '实时 · 5 秒',
    cpu: '处理器', cpuUser: '用户', cpuSys: '系统', cpuIdle: '空闲', cores: '{count} 核', loadAvg: '负载 {avg}',
    memory: '内存', memApp: '应用', memWired: '联动', memComp: '已压缩', ofTotal: '共 {total}',
    pressureNormal: '正常', pressureHigh: '偏高', pressureCritical: '紧张',
    swap: '交换空间', swapNone: '未使用',
    uptime: '已开机', listeningCount: '{count} 个端口',
    historyTitle: '处理器与内存走势', historySub: '最近 {count} 次采样',
    topProcesses: '最忙进程', activePorts: '监听端口', diskSummary: '磁盘空间',
    viewAll: '查看全部', viewAllCount: '查看全部（{count}）',
    searchProcesses: '筛选进程名或 PID…', searchPorts: '筛选端口、程序或目录…',
    all: '全部', highLoad: '高活跃', withPorts: '占用端口',
    scopeAll: '全部', scopeLocal: '仅本机', scopeNetwork: '局域网',
    colProcess: '进程', colPid: 'PID', colCpu: 'CPU', colMemory: '内存', colPorts: '端口', colUptime: '启动于',
    colPort: '端口', colScope: '范围', colProgram: '程序', colFolder: '所在目录',
    local: '本机', network: '局域网', localLong: '仅本机可访问（回环地址）', networkLong: '局域网可访问',
    tagKettu: 'Kettu', tagSystem: '系统', unknownProgram: '其他用户的程序',
    openBrowser: '在浏览器打开', copyUrl: '复制地址', copyPid: '复制 PID', copyPath: '复制目录',
    copied: '已复制',
    stop: '停止', forceStop: '强制停止', more: '更多操作', back: '返回列表', close: '关闭面板',
    confirmStopTitle: '停止 {name}（PID {pid}）？', confirmStopBody: '向进程发送正常退出信号，它仍有机会保存当前工作。',
    confirmForceTitle: '强制结束 {name}（PID {pid}）？', confirmForceBody: '将立即终止该进程，未保存的内容会丢失。',
    cancel: '取消', confirm: '停止', confirmForceBtn: '强制停止',
    protectedKettu: 'Kettu 运行在该进程中，不能在这里停止。',
    protectedInit: '系统根进程（PID 1）不能停止。',
    telemetry: '实时占用', details: '进程信息', portDetails: '端口信息',
    parentPid: '父进程 PID', startedAt: '启动于', runningFor: '已运行',
    addresses: '绑定地址', directory: '工作目录', childProcesses: '子进程（{count}）',
    openProcess: '查看进程详情',
    noProcesses: '没有匹配的进程', noProcessesDesc: '试试其他进程名、PID 或筛选条件。',
    noPorts: '没有监听中的端口', noPortsDesc: '当前没有程序在监听 TCP 端口。',
    noPortMatch: '没有匹配的端口', noPortMatchDesc: '试试其他端口号、程序名或范围筛选。',
    portsNotice: '受操作系统权限限制，其他用户或系统守护进程的端口可能未列出。',
    diskFree: '可用 {free}', diskUsedOf: '已用 {used} / 共 {total}', diskCount: '{count} 个卷',
    noDisks: '未读取到磁盘信息',
    statusProcesses: '{count} 个进程', statusPorts: '{count} 个端口',
    ago: '{time}前', justNow: '刚刚',
  },
}

export function makeT(locale) {
  const dict = TEXT[locale] ?? TEXT.en
  return (key, values = {}) => (dict[key] ?? TEXT.en[key] ?? key).replace(/\{(\w+)\}/g, (_m, k) => String(values[k] ?? ''))
}

export function fmtBytes(amount) {
  if (!Number.isFinite(amount) || amount < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let u = 0
  let v = amount
  while (v >= 1000 && u < units.length - 1) { v /= 1024; u += 1 }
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
