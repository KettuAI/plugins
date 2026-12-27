import assert from 'node:assert/strict'
import { test } from 'node:test'
import { load } from '../test-support/load.mjs'

const NOW = Date.UTC(2026, 11, 24, 4, 0, 0)
/** Answers each program by the first part of its line that is a key here. */
const computer = (answers, options = {}) => {
  const ran = []
  const plugin = load('system-monitor', {
    now: NOW,
    processRun: ({ command, args = [] }) => {
      const line = [command, ...args].join(' ')
      ran.push(line)
      const key = Object.keys(answers).find((start) => line.includes(start))
      if (key === undefined) throw new Error(`${command}: not found`)
      const answer = typeof answers[key] === 'function' ? answers[key](line) : answers[key]
      return typeof answer === 'string' ? { stdout: answer } : answer
    },
    ...options,
  })
  return { plugin, ran }
}
const view = async (plugin, locale = 'en') => {
  const [page] = await plugin.emit('view.data', { view: 'monitor', params: {}, locale })
  const [overview, ports, processes] = page.blocks[0].tabs.map(({ blocks }) => blocks)
  return { overview, ports: ports[0].rows, processes: processes[0].rows }
}
const act = async (plugin, action, block, row) =>
  (await plugin.emit('view.action', { view: 'monitor', params: {}, action, block, row, locale: 'en' }))[0]
const cells = ({ port, program, folder }) => [port.value, port.note, program.value, folder?.note ?? null, program.note?.replace('PID ', '') ?? null]

const mac = (more = {}) => ({
  uname: 'Darwin\n',
  'ps -axo': `    1     0   0.1  20000 03-13:00:00 /sbin/launchd
  400     1   2.0 100000    01:00:00 /Applications/Kettu.app/Contents/MacOS/Kettu
  410   400   0.5  50000    01:00:00 /Applications/Kettu.app/Contents/MacOS/Kettu Helper
  500     1  71.5 300000       10:00 node
  510   500   0.0      0       00:01 <defunct>
  999   410   0.0   1000       00:00 ps
`,
  iostat: `      cpu    load average
 us sy id   1m   5m   15m
 37 12 51  6.15 8.93 7.65
 27  8 65  6.15 8.93 7.65
`,
  vm_stat: `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                   194035.
Pages wired down:                             300000.
Pages purgeable:                               10000.
Anonymous pages:                              500000.
Pages occupied by compressor:                 210000.
`,
  sysctl: `hw.memsize: 34359738368
hw.ncpu: 12
kern.boottime: { sec = ${NOW / 1000 - 3600}, usec = 0 } Thu Dec 24 03:00:00 2026
vm.loadavg: { 6.15 8.93 7.65 }
vm.swapusage: total = 2048.00M  used = 1024.00M  free = 1024.00M  (encrypted)
`,
  'df -kP': `Filesystem     1024-blocks      Used Available Capacity  Mounted on
/dev/disk3s1s1   239311296  13512964  95673256    13%    /
devfs                  224       224         0   100%    /dev
/dev/disk3s5     239311296 108581320  95673256    54%    /System/Volumes/Data
/dev/disk7s1    1953309696 700000000 1253309696   36%    /Volumes/My Data
`,
  'lsof -nP': `p410\ncKettu Helper\nf15\nn127.0.0.1:50995\np500\ncnode\nf20\nn*:3000\nf21\nn[::1]:3000\n`,
  'lsof -a': 'p410\nfcwd\nn/\np500\nfcwd\nn/Users/me/shop/web\n',
  'ps -ww': `  410 /Applications/Kettu.app/Contents/MacOS/Kettu Helper --type=utility\n  500 node --require hook.js /Users/me/shop/node_modules/.bin/vite --token=abc\n`,
  kill: '',
  ...more,
})

test('reads the load of a Mac', async () => {
  const { plugin } = computer(mac())
  const { overview, processes } = await view(plugin)
  const [cpu, memory, swap, up] = overview[0].items
  assert.deepEqual([cpu.value, cpu.note], [0.35, '12 cores · load 6.2'.replace('6.2', (6.15).toFixed(1))])
  assert.deepEqual([memory.value, memory.note, swap.value, up.value], ['15 GB', 'of 32 GB', '1.0 GB', 3_600_000])
  assert.deepEqual(overview.filter(({ type }) => type === 'progress').map(({ label, done }) => [label, done]), [['/', 60], ['My Data', 36]])
  assert.deepEqual(processes.map(({ cells: { name } }) => name), ['node', 'Kettu', 'Kettu Helper', 'launchd'])
})

test('names what holds a port, without the options that may be secret', async () => {
  const { plugin } = computer(mac())
  const { ports } = await view(plugin)
  assert.deepEqual(ports.map((row) => cells(row.cells)), [
    ['3000', 'Open to the network', 'node · vite', '~/shop/web', '500'],
    ['50995', 'This computer only', 'Kettu Helper', null, '410'],
  ])
  assert.ok(!JSON.stringify(ports).includes('abc'))
  await act(plugin, 'browse', 'ports', ports[0].id)
  assert.deepEqual(plugin.opened, [{ kind: 'url', url: 'http://localhost:3000/' }])
})

test('stops a process only while it is the one that was shown', async () => {
  let gone = false
  const table = mac()['ps -axo']
  const { plugin, ran } = computer(
    mac({
      'ps -axo': () => (gone ? table.replace(/^ {2}500 .*\n/m, '') : table),
      'kill -TERM 500': () => ((gone = true), ''),
    }),
  )
  const { ports } = await view(plugin)
  const [port, kettu] = ports.map(({ id }) => id)
  const kills = () => ran.filter((line) => line.startsWith('kill'))
  const wait = async (work) => {
    let done = false
    work.finally(() => (done = true))
    while (!done) await plugin.advance(500)
    return work
  }

  assert.deepEqual(await wait(act(plugin, 'stop', 'ports', kettu)), { error: 'Kettu runs in this process' })
  const launchd = (await view(plugin)).processes.at(-1)
  assert.equal(launchd.actions.every(({ disabled }) => disabled), true)
  assert.deepEqual(await wait(act(plugin, 'stop', 'processes', launchd.id)), { error: 'All others run under this process' })
  assert.deepEqual(await wait(act(plugin, 'stop', 'ports', port.replace(/\d+$/, (at) => String(Number(at) - 60_000)))), { error: 'That process has ended already' })
  assert.deepEqual(await wait(act(plugin, 'stop', 'ports', '3000@500; rm -rf /@1')), { error: 'That process has ended already' })
  assert.deepEqual(kills(), [])
  assert.deepEqual(await wait(act(plugin, 'stop', 'ports', port)), { notice: 'node was stopped' })
  assert.deepEqual(kills(), ['kill -TERM 500'])
})

test('reads Linux from /proc alone, with the load since the last reading', async () => {
  let turn = 0
  const reading = (busy, ticks) => `4096
100
80
#stat
cpu  ${busy} 0 0 ${10_000 - busy / 2} 0 0 0 0 0 0
cpu0 1 0 0 1 0 0 0 0 0 0
cpu1 1 0 0 1 0 0 0 0 0 0
#mem
MemTotal:       16000000 kB
MemAvailable:    4000000 kB
SwapTotal:             0 kB
SwapFree:              0 kB
#load
0.50 0.40 0.30 1/200 80
1000.00 1900.00
#df
Filesystem     1024-blocks    Used Available Capacity Mounted on
overlay          100000000 40000000  60000000      40% /
tmpfs                65536       0     65536       0% /dev
/dev/vda1        100000000 40000000  60000000      40% /etc/hosts
/dev/vdb1        500000000 50000000 450000000      10% /data
#processes
0 10 100 500 1 (sh)
1 ${ticks} 50000 25000 7 (my (odd) name)
0 0 200 0 9 (kworker/0:1)
1 5 99000 900 80 (sh)
80 1 99001 100 81 (awk)
`
  const { plugin } = computer({
    uname: 'Linux\n',
    getconf: () => reading(...[[1000, 1000], [2000, 1250]][Math.min(turn++, 1)]),
    '/proc/net/tcp': `port 0100007F:0BB8 111
port 00000000000000000000000000000000:1F90 222
port 00000000:0016 333
owner /proc/7/fd: socket:[111]
owner /proc/7/fd: socket:[222]
`,
    'readlink /proc': '7\t/srv/shop\tpython3.12\t-m\thttp.server\t3000\n',
  })
  await view(plugin)
  await plugin.advance(5000)
  const { overview, ports, processes } = await view(plugin)
  assert.equal(overview[0].items[0].value, 1)
  assert.deepEqual([overview[0].items[1].value, overview[0].items[2].value], ['11 GB', 'None'])
  assert.deepEqual(overview.filter(({ type }) => type === 'progress').map(({ label, done }) => [label, done]), [['/', 40], ['/data', 10]])
  assert.deepEqual(processes.map(({ cells: { name, cpu, pid } }) => [name, cpu, pid]), [['my (odd) name', 0.5, '7'], ['sh', 0, '1']])
  assert.deepEqual(ports.map((row) => cells(row.cells)), [
    ['22', 'Open to the network', 'Another user’s program', null, null],
    ['3000', 'This computer only', 'my (odd) name', '/srv/shop', '7'],
    ['8080', 'Open to the network', 'my (odd) name', '/srv/shop', '7'],
  ])
  assert.deepEqual(ports[0].actions.map(({ id }) => id), ['browse'])
})

test('reads Windows through PowerShell', async () => {
  const { plugin, ran } = computer({
    'Win32_PerfFormattedData_PerfOS_Processor': JSON.stringify({
      cpu: 12, cores: 8, total: 16_000_000, free: 8_000_000, swap: null, swapTotal: null, up: 7200, own: [50, 40],
      disks: { name: 'C:', total: 1000, free: 250 },
      processes: [{ pid: 40, name: 'Kettu', cpu: 1, memory: 5e8, age: 100 }, { pid: 70, name: 'node#1', cpu: 30, memory: 1e8, age: 60 }],
    }),
    'Get-NetTCPConnection': JSON.stringify({
      ports: [{ port: 3000, address: '::', pid: 70 }],
      names: { 70: { name: 'node.exe', line: '"C:\\Program Files\\nodejs\\node.exe" "C:\\shop\\node_modules\\vite\\bin\\vite.js"' } },
    }),
    taskkill: { exitCode: 1, stderr: 'ERROR: Access is denied.\r\n' },
  })
  const { overview, ports } = await view(plugin, 'zh-CN')
  assert.deepEqual([overview[0].items[0].value, overview[0].items[1].value], [0.12, '7.6 GB'])
  assert.deepEqual(cells(ports[0].cells), ['3000', '局域网可访问', 'node · vite.js', null, '70'])
  assert.deepEqual(await act(plugin, 'stop', 'ports', ports[0].id), { error: 'node could not be stopped: ERROR: Access is denied.' })
  assert.ok(ran.includes('taskkill /PID 70'))
})

test('workbench ui.message returns live snapshot, opens ports, and guards process stops', async () => {
  let gone = false
  const table = mac()['ps -axo']
  const { plugin, ran } = computer(
    mac({
      'ps -axo': () => (gone ? table.replace(/^ {2}500 .*\n/m, '') : table),
      'kill -TERM 500': () => ((gone = true), ''),
    }),
  )
  await plugin.emit('ui.message', { view: 'monitor', frame: 'f1', message: { type: 'init' }, locale: 'en' })
  const snap = plugin.posted.find((m) => m.frame === 'f1' && m.message?.type === 'snapshot')?.message
  assert.ok(snap)
  assert.equal(snap.system, 'mac')
  assert.equal(snap.load.cpu, 35)
  assert.equal(snap.load.cpuUser, 27)
  assert.equal(snap.load.cpuSys, 8)
  assert.ok(snap.load.memApp > 0 && snap.load.memWired > 0 && snap.load.memCompressed > 0)
  assert.equal(snap.ports.length, 2)
  assert.equal(snap.ports[0].program, 'node · vite')
  assert.ok(!JSON.stringify(snap).includes('abc'))

  await plugin.emit('ui.message', { view: 'monitor', frame: 'f1', message: { type: 'browse', port: 3000 }, locale: 'en' })
  assert.deepEqual(plugin.opened, [{ kind: 'url', url: 'http://localhost:3000/' }])

  const nodeProc = snap.processes.find((p) => p.pid === 500)
  const kettuProc = snap.processes.find((p) => p.pid === 410)
  assert.equal(kettuProc.isOwn, true)

  const wait = async (work) => {
    let done = false
    work.finally(() => (done = true))
    while (!done) await plugin.advance(500)
    return work
  }
  await wait(plugin.emit('ui.message', { view: 'monitor', frame: 'f1', message: { type: 'stop', pid: kettuProc.pid, started: kettuProc.started }, locale: 'en' }))
  assert.equal(plugin.posted.filter((m) => m.message?.type === 'toast').at(-1)?.message.tone, 'danger')

  await wait(plugin.emit('ui.message', { view: 'monitor', frame: 'f1', message: { type: 'stop', pid: nodeProc.pid, started: nodeProc.started }, locale: 'en' }))
  assert.equal(plugin.posted.filter((m) => m.message?.type === 'toast').at(-1)?.message.tone, 'success')
  assert.ok(ran.includes('kill -TERM 500'))
})
