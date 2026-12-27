import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Tooltip } from '@base-ui/react/tooltip'
import { Group, Panel, Separator } from 'react-resizable-panels'
import {
  Activity01Icon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowReloadHorizontalIcon,
  ArrowRight01Icon,
  ArrowUp01Icon,
  Cancel01Icon,
  Copy01Icon,
  CpuIcon,
  Delete02Icon,
  Globe02Icon,
  HardDriveIcon,
  LinkSquare02Icon,
  MoreHorizontalIcon,
  PauseCircleIcon,
  PlayIcon,
  Search01Icon,
  Shield01Icon,
  StopIcon,
} from '@hugeicons/core-free-icons'
import { fmtBytes, fmtDateTime, fmtDuration, makeT } from './i18n.js'
import { ActionMenu, ConfirmDialog, HistoryChart, Icon, PulseMark, Segmented, Sparkline, Tip } from './ui.jsx'
import './style.css'

const hostBridge = () => (typeof window.__sysmonDemoBridge === 'object' && window.__sysmonDemoBridge) || window.kettu

function pressureTone(pct) {
  if (pct >= 92) return 'danger'
  if (pct >= 80) return 'warning'
  return 'normal'
}

function useNarrow(breakpoint) {
  const [narrow, setNarrow] = useState(() => window.innerWidth <= breakpoint)
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${breakpoint}px)`)
    const update = () => setNarrow(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [breakpoint])
  return narrow
}

function App() {
  const [locale, setLocale] = useState(() => hostBridge()?.locale || 'en')
  const t = useMemo(() => makeT(locale), [locale])
  const isStacked = useNarrow(960)

  const [state, setState] = useState('loading') // 'loading' | 'ready' | 'error'
  const [errMsg, setErrMsg] = useState('')
  const [sys, setSys] = useState('mac')
  const [now, setNow] = useState(() => Date.now())
  const [load, setLoad] = useState(null)
  const [points, setPoints] = useState([])
  const [ports, setPorts] = useState([])
  const [processes, setProcesses] = useState([])
  const [totalProcesses, setTotalProcesses] = useState(0)
  const [procHistory, setProcHistory] = useState(() => new Map())

  const [tab, setTab] = useState('overview')
  const [paused, setPaused] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [busyPids, setBusyPids] = useState(() => new Set())

  const [procSearch, setProcSearch] = useState('')
  const [procFilter, setProcFilter] = useState('all')
  const [procSort, setProcSort] = useState({ col: 'cpu', desc: true })
  const [selectedPid, setSelectedPid] = useState(null)

  const [portSearch, setPortSearch] = useState('')
  const [portScope, setPortScope] = useState('all')
  const [selectedPortId, setSelectedPortId] = useState(null)

  const [confirmDlg, setConfirmDlg] = useState(null)
  const [toast, setToast] = useState(null)

  const pausedRef = useRef(paused)
  pausedRef.current = paused
  const toastTimerRef = useRef(null)

  const showToast = (text, tone = 'neutral') => {
    setToast({ text, tone })
    clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(null), 3200)
  }

  const copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text)
      showToast(t('copied'), 'success')
    } catch {
      showToast(text, 'neutral')
    }
  }

  const requestRefresh = (force = false) => {
    setSyncing(true)
    hostBridge().postMessage({ type: 'refresh', force })
  }

  const stopProcess = (proc, force) => {
    setBusyPids((prev) => new Set(prev).add(proc.pid))
    hostBridge().postMessage({ type: force ? 'force' : 'stop', pid: proc.pid, started: proc.started })
  }

  const askStop = (proc, force) => {
    setConfirmDlg({
      title: t(force ? 'confirmForceTitle' : 'confirmStopTitle', { name: proc.name, pid: proc.pid }),
      body: t(force ? 'confirmForceBody' : 'confirmStopBody'),
      okLabel: t(force ? 'confirmForceBtn' : 'confirm'),
      onOk: () => stopProcess(proc, force),
    })
  }

  const openPort = (portNum) => {
    hostBridge().postMessage({ type: 'browse', port: portNum })
  }

  useEffect(() => {
    hostBridge().onMessage((msg) => {
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'snapshot') {
        setSyncing(false)
        setBusyPids(new Set())
        setState('ready')
        setErrMsg('')
        setSys(msg.system || 'mac')
        setNow(msg.now || Date.now())
        setLoad(msg.load || null)
        setPoints(msg.points || [])
        setPorts(msg.ports || [])
        setProcesses(msg.processes || [])
        setTotalProcesses(msg.totalProcesses ?? (msg.processes?.length || 0))
        if (msg.processes) {
          setProcHistory((prev) => {
            const next = new Map(prev)
            const alive = new Set()
            for (const p of msg.processes) {
              alive.add(p.pid)
              const cur = next.get(p.pid) ?? { cpu: [], mem: [] }
              next.set(p.pid, {
                cpu: [...cur.cpu, p.cpu || 0].slice(-30),
                mem: [...cur.mem, p.memory || 0].slice(-30),
              })
            }
            for (const pid of next.keys()) if (!alive.has(pid)) next.delete(pid)
            return next
          })
        }
        return
      }
      if (msg.type === 'toast') {
        setBusyPids(new Set())
        showToast(msg.text || '', msg.tone || 'neutral')
        return
      }
      if (msg.type === 'error') {
        setSyncing(false)
        setBusyPids(new Set())
        if (state !== 'ready') {
          setState('error')
          setErrMsg(msg.text || '')
        } else {
          showToast(msg.text || '', 'danger')
        }
      }
    })

    hostBridge().onLocale?.((next) => setLocale(next || 'en'))
    hostBridge().postMessage({ type: 'init' })

    const timer = setInterval(() => {
      if (!document.hidden && !pausedRef.current) {
        hostBridge().postMessage({ type: 'refresh', force: false })
      }
    }, 5000)

    const onKey = (e) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') {
        const input = document.querySelector('.toolbar .ui-input')
        if (input instanceof HTMLInputElement) {
          e.preventDefault()
          input.focus()
        }
      } else if (e.key === 'Escape' && !document.querySelector('.ui-dialog')) {
        setSelectedPid(null)
        setSelectedPortId(null)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      clearInterval(timer)
      document.removeEventListener('keydown', onKey)
    }
  }, [])

  const memPct = load && load.memoryTotal > 0 ? Math.min(100, (load.memory / load.memoryTotal) * 100) : 0
  const cpuPct = load?.cpu ?? null
  const swapPct = load && load.swapTotal > 0 ? Math.min(100, (load.swap / load.swapTotal) * 100) : 0
  const maxDiskPct = useMemo(() => {
    if (!load?.disks?.length) return 0
    return Math.max(...load.disks.map((d) => (d.total > 0 ? (1 - d.free / d.total) * 100 : 0)))
  }, [load])

  const healthState = useMemo(() => {
    if (state === 'error') return 'error'
    if (state !== 'ready') return 'loading'
    if (memPct >= 92 || (cpuPct !== null && cpuPct >= 92)) return 'danger'
    if (memPct >= 80 || (cpuPct !== null && cpuPct >= 80)) return 'warning'
    return 'normal'
  }, [state, memPct, cpuPct])

  const selectedProc = useMemo(
    () => (selectedPid !== null ? processes.find((p) => p.pid === selectedPid) ?? null : null),
    [processes, selectedPid],
  )
  const selectedPort = useMemo(
    () => (selectedPortId !== null ? ports.find((p) => p.id === selectedPortId) ?? null : null),
    [ports, selectedPortId],
  )

  const navItems = [
    { id: 'overview', label: t('overview'), icon: Activity01Icon, count: cpuPct !== null ? `${Math.round(cpuPct)}%` : '' },
    { id: 'processes', label: t('processes'), icon: CpuIcon, count: totalProcesses > 0 ? String(totalProcesses) : '' },
    { id: 'ports', label: t('ports'), icon: Globe02Icon, count: state === 'ready' ? String(ports.length) : '' },
    { id: 'disks', label: t('disks'), icon: HardDriveIcon, count: load?.disks?.length ? `${Math.round(maxDiskPct)}%` : '', warn: maxDiskPct >= 85 },
  ]

  const jumpToProcess = (pid) => {
    setTab('processes')
    setSelectedPid(pid)
  }

  const jumpToPort = (portId) => {
    setTab('ports')
    setSelectedPortId(portId)
  }

  return (
    <Tooltip.Provider delay={420} closeDelay={80}>
      <div className="shell">
        <aside className="rail" aria-label="System monitor">
          <div className="rail-head">
            <span className="dot" data-state={healthState} />
            <span className="host-name">{t(sys)}</span>
            <span className="host-meta num">{load ? t('cores', { count: load.cores }) : ''}</span>
          </div>

          <nav className="nav-list" role="tablist">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                className="nav-item"
                aria-selected={state === 'ready' && tab === item.id}
                disabled={state !== 'ready'}
                onClick={() => setTab(item.id)}
              >
                <Icon icon={item.icon} size={15} />
                <span className="nav-label">{item.label}</span>
                {item.count && <span className={`nav-count num${item.warn ? ' warn' : ''}`}>{item.count}</span>}
              </button>
            ))}
          </nav>

          {state === 'ready' && load && (
            <div className="rail-foot">
              <div className="rail-stat">
                <div className="rail-stat-row">
                  <span>{t('cpu')}</span>
                  <span className="num mono">{cpuPct !== null ? `${cpuPct.toFixed(1)}%` : '—'}</span>
                </div>
                <div className="hair-track">
                  <span className="hair-fill cpu" style={{ width: `${Math.min(100, cpuPct ?? 0)}%` }} />
                </div>
              </div>
              <div className="rail-stat">
                <div className="rail-stat-row">
                  <span>{t('memory')}</span>
                  <span className="num mono">{`${fmtBytes(load.memory)} / ${fmtBytes(load.memoryTotal)}`}</span>
                </div>
                <div className="hair-track">
                  <span className={`hair-fill mem ${pressureTone(memPct)}`} style={{ width: `${memPct}%` }} />
                </div>
              </div>
              {load.swapTotal > 0 && (
                <div className="rail-stat">
                  <div className="rail-stat-row">
                    <span>{t('swap')}</span>
                    <span className="num mono">{fmtBytes(load.swap)}</span>
                  </div>
                  <div className="hair-track">
                    <span className="hair-fill swap" style={{ width: `${swapPct}%` }} />
                  </div>
                </div>
              )}
            </div>
          )}
        </aside>

        <main className="stage">
          {state !== 'ready' ? (
            <div className="empty-stage">
              <PulseMark className="empty-mark" />
              <h2 className="empty-title">{state === 'loading' ? t('loading') : t('errorTitle')}</h2>
              {errMsg && <p className="empty-desc">{errMsg}</p>}
              {state === 'error' && (
                <button type="button" className="ui-btn primary" onClick={() => requestRefresh(true)}>
                  <Icon icon={ArrowReloadHorizontalIcon} size={13} />
                  <span>{t('retry')}</span>
                </button>
              )}
            </div>
          ) : tab === 'overview' ? (
            <OverviewTab
              load={load}
              points={points}
              processes={processes}
              totalProcesses={totalProcesses}
              ports={ports}
              now={now}
              paused={paused}
              syncing={syncing}
              locale={locale}
              t={t}
              onTogglePause={() => setPaused((p) => !p)}
              onRefresh={() => requestRefresh(true)}
              onJumpProcesses={() => setTab('processes')}
              onJumpPorts={() => setTab('ports')}
              onJumpDisks={() => setTab('disks')}
              onSelectProcess={jumpToProcess}
              onSelectPort={jumpToPort}
              onOpenPort={openPort}
            />
          ) : tab === 'processes' ? (
            <ProcessesTab
              processes={processes}
              totalProcesses={totalProcesses}
              ports={ports}
              procHistory={procHistory}
              search={procSearch}
              onSearch={setProcSearch}
              filter={procFilter}
              onFilter={setProcFilter}
              sort={procSort}
              onSort={setProcSort}
              selected={selectedProc}
              onSelect={setSelectedPid}
              isStacked={isStacked}
              syncing={syncing}
              busyPids={busyPids}
              now={now}
              locale={locale}
              t={t}
              onRefresh={() => requestRefresh(true)}
              onAskStop={askStop}
              onOpenPort={openPort}
              onCopy={copyText}
            />
          ) : tab === 'ports' ? (
            <PortsTab
              ports={ports}
              processes={processes}
              search={portSearch}
              onSearch={setPortSearch}
              scope={portScope}
              onScope={setPortScope}
              selected={selectedPort}
              onSelect={setSelectedPortId}
              isStacked={isStacked}
              syncing={syncing}
              busyPids={busyPids}
              now={now}
              locale={locale}
              t={t}
              onRefresh={() => requestRefresh(true)}
              onOpenPort={openPort}
              onCopy={copyText}
              onAskStop={askStop}
              onJumpProcess={jumpToProcess}
            />
          ) : (
            <DisksTab
              disks={load.disks || []}
              syncing={syncing}
              t={t}
              onRefresh={() => requestRefresh(true)}
            />
          )}
        </main>
      </div>

      <ConfirmDialog dialog={confirmDlg} cancelLabel={t('cancel')} onClose={() => setConfirmDlg(null)} />

      {toast && (
        <div className="ui-toast" data-tone={toast.tone} role="status" aria-live="polite">
          {toast.text}
        </div>
      )}
    </Tooltip.Provider>
  )
}

function OverviewTab({
  load, points, processes, totalProcesses, ports, now, paused, syncing, locale, t,
  onTogglePause, onRefresh, onJumpProcesses, onJumpPorts, onJumpDisks, onSelectProcess, onSelectPort, onOpenPort,
}) {
  const cpuPct = load.cpu ?? 0
  const memPct = load.memoryTotal > 0 ? Math.min(100, (load.memory / load.memoryTotal) * 100) : 0
  const memTone = pressureTone(memPct)
  const swapPct = load.swapTotal > 0 ? Math.min(100, (load.swap / load.swapTotal) * 100) : 0
  const hasMacMem = Number.isFinite(load.memApp) && Number.isFinite(load.memWired) && load.memoryTotal > 0
  const hasCpuSplit = Number.isFinite(load.cpuUser) && Number.isFinite(load.cpuSys)
  const topProcs = useMemo(() => [...processes].sort((a, b) => b.cpu - a.cpu || b.memory - a.memory).slice(0, 6), [processes])
  const topPorts = useMemo(() => ports.slice(0, 5), [ports])

  return (
    <div className="view-col">
      <header className="toolbar">
        <span className="live-pill" data-paused={paused || undefined}>
          <span className="live-dot" />
          <span>{paused ? t('paused') : t('live')}</span>
        </span>
        {load.average?.length > 0 && (
          <span className="toolbar-meta mono">
            {t('loadAvg', { avg: load.average.slice(0, 3).map((v) => v.toFixed(2)).join('  ') })}
          </span>
        )}
        <span className="toolbar-spacer" />
        <Tip label={paused ? t('resume') : t('pause')}>
          <button type="button" className="ui-icon-btn" onClick={onTogglePause} aria-label={paused ? t('resume') : t('pause')}>
            <Icon icon={paused ? PlayIcon : PauseCircleIcon} size={14} />
          </button>
        </Tip>
        <Tip label={t('refresh')}>
          <button type="button" className={`ui-icon-btn${syncing ? ' spinning' : ''}`} onClick={onRefresh} aria-label={t('refresh')}>
            <Icon icon={ArrowReloadHorizontalIcon} size={14} />
          </button>
        </Tip>
      </header>

      <div className="scroll-pane">
        {/* Flat hairline-divided 4-column telemetry band */}
        <section className="metric-band" aria-label={t('overview')}>
          <div className="metric-cell">
            <div className="metric-head">
              <span className="metric-label">{t('cpu')}</span>
              <span className="metric-note num">{t('cores', { count: load.cores })}</span>
            </div>
            <div className="metric-val-row">
              <span className="metric-val num">{load.cpu === null ? '—' : `${cpuPct.toFixed(1)}%`}</span>
            </div>
            <div className="seg-bar">
              {hasCpuSplit ? (
                <>
                  <span className="seg-fill cpu-user" style={{ width: `${Math.min(100, load.cpuUser)}%` }} />
                  <span className="seg-fill cpu-sys" style={{ width: `${Math.min(100 - Math.min(100, load.cpuUser), load.cpuSys)}%` }} />
                </>
              ) : (
                <span className="seg-fill cpu-user" style={{ width: `${Math.min(100, cpuPct)}%` }} />
              )}
            </div>
            <div className="metric-sub">
              {hasCpuSplit ? (
                <>
                  <span className="sub-kv"><i className="sw cpu-user" />{t('cpuUser')} <b className="num">{Math.round(load.cpuUser)}%</b></span>
                  <span className="sub-kv"><i className="sw cpu-sys" />{t('cpuSys')} <b className="num">{Math.round(load.cpuSys)}%</b></span>
                </>
              ) : (
                <span>{load.average?.length ? t('loadAvg', { avg: load.average[0].toFixed(2) }) : t('cores', { count: load.cores })}</span>
              )}
            </div>
          </div>

          <div className="metric-cell">
            <div className="metric-head">
              <span className="metric-label">{t('memory')}</span>
              <span className={`pressure-tag ${memTone}`}>
                {t(memTone === 'danger' ? 'pressureCritical' : memTone === 'warning' ? 'pressureHigh' : 'pressureNormal')}
              </span>
            </div>
            <div className="metric-val-row">
              <span className="metric-val num">{fmtBytes(load.memory)}</span>
              <span className="metric-unit num">{t('ofTotal', { total: fmtBytes(load.memoryTotal) })}</span>
            </div>
            <div className="seg-bar">
              {hasMacMem ? (
                <>
                  <span className="seg-fill mem-app" style={{ width: `${(load.memApp / load.memoryTotal) * 100}%` }} />
                  <span className="seg-fill mem-wired" style={{ width: `${(load.memWired / load.memoryTotal) * 100}%` }} />
                  <span className="seg-fill mem-comp" style={{ width: `${((load.memCompressed || 0) / load.memoryTotal) * 100}%` }} />
                </>
              ) : (
                <span className={`seg-fill mem-app ${memTone}`} style={{ width: `${memPct}%` }} />
              )}
            </div>
            <div className="metric-sub">
              {hasMacMem ? (
                <>
                  <span className="sub-kv"><i className="sw mem-app" />{t('memApp')} <b className="num">{fmtBytes(load.memApp)}</b></span>
                  <span className="sub-kv"><i className="sw mem-wired" />{t('memWired')} <b className="num">{fmtBytes(load.memWired)}</b></span>
                  {load.memCompressed > 0 && (
                    <span className="sub-kv"><i className="sw mem-comp" />{t('memComp')} <b className="num">{fmtBytes(load.memCompressed)}</b></span>
                  )}
                </>
              ) : (
                <span className="num">{Math.round(memPct)}%</span>
              )}
            </div>
          </div>

          <div className="metric-cell">
            <div className="metric-head">
              <span className="metric-label">{t('swap')}</span>
              <span className="metric-note num">{load.swapTotal > 0 ? `${Math.round(swapPct)}%` : ''}</span>
            </div>
            <div className="metric-val-row">
              <span className="metric-val num">{load.swapTotal > 0 ? fmtBytes(load.swap) : t('swapNone')}</span>
              {load.swapTotal > 0 && <span className="metric-unit num">{t('ofTotal', { total: fmtBytes(load.swapTotal) })}</span>}
            </div>
            <div className="seg-bar">
              <span className="seg-fill swap-bar" style={{ width: `${swapPct}%` }} />
            </div>
            <div className="metric-sub">
              <span>{t('uptime')} <b className="num">{fmtDuration(now - load.booted, locale)}</b></span>
            </div>
          </div>

          <div className="metric-cell clickable" onClick={onJumpPorts} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onJumpPorts()}>
            <div className="metric-head">
              <span className="metric-label">{t('ports')}</span>
              <Icon icon={ArrowRight01Icon} size={13} className="metric-arrow" />
            </div>
            <div className="metric-val-row">
              <span className="metric-val num">{ports.length}</span>
              <span className="metric-unit">{t('listeningCount', { count: ports.length }).replace(String(ports.length), '').trim()}</span>
            </div>
            <div className="port-pills-preview">
              {ports.slice(0, 4).map((p) => (
                <span key={p.id} className="mono-chip">:{p.port}</span>
              ))}
              {ports.length > 4 && <span className="mono-chip muted">+{ports.length - 4}</span>}
            </div>
            <div className="metric-sub">
              <span>{t('statusProcesses', { count: totalProcesses })}</span>
            </div>
          </div>
        </section>

        {/* Full-bleed live dual-trace chart */}
        <section className="section-block">
          <div className="section-head">
            <span className="section-title">{t('historyTitle')}</span>
            <div className="chart-legend">
              <span className="lg-item"><span className="lg-dot cpu" />{t('cpu')}</span>
              <span className="lg-item"><span className="lg-dot mem" />{t('memory')}</span>
              <span className="section-meta num">{t('historySub', { count: points.length })}</span>
            </div>
          </div>
          <HistoryChart points={points} cpuLabel={t('cpu')} memLabel={t('memory')} />
        </section>

        {/* Bottom 2-column summary: Busiest Processes | Active Ports & Disks */}
        <section className="overview-grid">
          <div className="overview-col">
            <div className="section-head">
              <span className="section-title">{t('topProcesses')}</span>
              <button type="button" className="text-link" onClick={onJumpProcesses}>
                <span>{t('viewAllCount', { count: totalProcesses })}</span>
                <Icon icon={ArrowRight01Icon} size={12} />
              </button>
            </div>
            <div className="mini-list">
              {topProcs.map((p) => (
                <button key={p.id} type="button" className="mini-row" onClick={() => onSelectProcess(p.pid)}>
                  <span className="mini-name">
                    <span className="trunc">{p.name}</span>
                    {p.isOwn && <span className="badge-pill">{t('tagKettu')}</span>}
                    {p.ports?.length > 0 && <span className="mono-chip">:{p.ports[0]}</span>}
                  </span>
                  <span className="mini-pid mono">{p.pid}</span>
                  <span className="mini-cpu">
                    <span className="inline-bar"><span style={{ width: `${Math.min(100, p.cpu)}%` }} /></span>
                    <span className="num mono">{p.cpu.toFixed(1)}%</span>
                  </span>
                  <span className="mini-mem num mono">{fmtBytes(p.memory)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="overview-col">
            <div className="section-head">
              <span className="section-title">{t('activePorts')}</span>
              <button type="button" className="text-link" onClick={onJumpPorts}>
                <span>{t('viewAll')}</span>
                <Icon icon={ArrowRight01Icon} size={12} />
              </button>
            </div>
            <div className="mini-list">
              {topPorts.length === 0 ? (
                <div className="mini-empty">{t('noPorts')}</div>
              ) : (
                topPorts.map((p) => (
                  <div key={p.id} className="mini-row port-mini" onClick={() => onSelectPort(p.id)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onSelectPort(p.id)}>
                    <span className="port-num mono">:{p.port}</span>
                    <span className={`scope-dot ${p.local ? 'local' : 'net'}`} title={t(p.local ? 'localLong' : 'networkLong')} />
                    <span className="mini-prog trunc">{p.program || t('unknownProgram')}</span>
                    <span className="mini-folder trunc">{p.folderName || ''}</span>
                    <Tip label={t('openBrowser')}>
                      <button
                        type="button"
                        className="ui-icon-btn row-hover-act"
                        onClick={(e) => { e.stopPropagation(); onOpenPort(p.port) }}
                        aria-label={t('openBrowser')}
                      >
                        <Icon icon={LinkSquare02Icon} size={13} />
                      </button>
                    </Tip>
                  </div>
                ))
              )}
            </div>

            {load.disks?.length > 0 && (
              <>
                <div className="section-head sub-head">
                  <span className="section-title">{t('diskSummary')}</span>
                  <button type="button" className="text-link" onClick={onJumpDisks}>
                    <span>{t('diskCount', { count: load.disks.length })}</span>
                    <Icon icon={ArrowRight01Icon} size={12} />
                  </button>
                </div>
                <div className="disk-mini-list">
                  {load.disks.slice(0, 3).map((d) => {
                    const used = d.total > 0 ? Math.max(0, d.total - d.free) : 0
                    const pct = d.total > 0 ? Math.min(100, (used / d.total) * 100) : 0
                    const tone = pct >= 95 ? 'danger' : pct >= 85 ? 'warning' : 'normal'
                    return (
                      <div key={d.name} className="disk-mini-row">
                        <div className="disk-mini-top">
                          <span className="disk-mini-name mono">{d.name}</span>
                          <span className="disk-mini-meta num">{t('diskFree', { free: fmtBytes(d.free) })} · {Math.round(pct)}%</span>
                        </div>
                        <div className="hair-track">
                          <span className={`hair-fill disk ${tone}`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    )
                  })}
                </div>
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}

function ProcessesTab({
  processes, totalProcesses, ports, procHistory, search, onSearch, filter, onFilter, sort, onSort,
  selected, onSelect, isStacked, syncing, busyPids, now, locale, t, onRefresh, onAskStop, onOpenPort, onCopy,
}) {
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    const rows = processes.filter((p) => {
      if (filter === 'active' && p.cpu < 1) return false
      if (filter === 'ports' && (!p.ports || p.ports.length === 0)) return false
      if (!q) return true
      return p.name.toLowerCase().includes(q) || String(p.pid).includes(q) || (p.ports || []).some((pt) => String(pt).includes(q))
    })
    const dir = sort.desc ? -1 : 1
    return rows.sort((a, b) => {
      if (sort.col === 'name') return a.name.localeCompare(b.name) * dir
      if (sort.col === 'pid') return (a.pid - b.pid) * dir
      if (sort.col === 'memory') return (a.memory - b.memory) * dir
      if (sort.col === 'started') return (a.started - b.started) * dir
      return (a.cpu - b.cpu) * dir || b.memory - a.memory
    })
  }, [processes, search, filter, sort])

  const toggleSort = (col) => {
    onSort((cur) => (cur.col === col ? { col, desc: !cur.desc } : { col, desc: col !== 'name' && col !== 'pid' }))
  }

  const withPortsCount = useMemo(() => processes.filter((p) => p.ports?.length > 0).length, [processes])

  const tablePane = (
    <div className="view-col">
      <header className="toolbar">
        <div className="search-wrap">
          <Icon icon={Search01Icon} size={13} className="search-ic" />
          <input
            type="search"
            className="ui-input"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder={t('searchProcesses')}
            aria-label={t('searchProcesses')}
          />
        </div>
        <Segmented
          value={filter}
          onChange={onFilter}
          ariaLabel={t('processes')}
          options={[
            { value: 'all', label: t('all') },
            { value: 'active', label: t('highLoad') },
            { value: 'ports', label: t('withPorts'), count: withPortsCount },
          ]}
        />
        <span className="toolbar-spacer" />
        <span className="toolbar-meta num">{t('statusProcesses', { count: totalProcesses })}</span>
        <Tip label={t('refresh')}>
          <button type="button" className={`ui-icon-btn${syncing ? ' spinning' : ''}`} onClick={onRefresh} aria-label={t('refresh')}>
            <Icon icon={ArrowReloadHorizontalIcon} size={14} />
          </button>
        </Tip>
      </header>

      <div className="table-wrap">
        {filtered.length === 0 ? (
          <div className="list-empty">
            <h3>{t('noProcesses')}</h3>
            <p>{t('noProcessesDesc')}</p>
          </div>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <SortTh col="name" sort={sort} onSort={toggleSort}>{t('colProcess')}</SortTh>
                <SortTh col="pid" sort={sort} onSort={toggleSort} align="right" width="76px">{t('colPid')}</SortTh>
                <SortTh col="cpu" sort={sort} onSort={toggleSort} align="right" width="108px">{t('colCpu')}</SortTh>
                <SortTh col="memory" sort={sort} onSort={toggleSort} align="right" width="94px">{t('colMemory')}</SortTh>
                {!selected && <SortTh col="started" sort={sort} onSort={toggleSort} align="right" width="96px">{t('colUptime')}</SortTh>}
                <th className="act-col" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {filtered.map((p) => {
                const isSel = selected?.pid === p.pid
                const locked = p.isOwn || p.isInit
                const busy = busyPids.has(p.pid)
                return (
                  <tr key={p.id} className={isSel ? 'selected' : ''} onClick={() => onSelect(p.pid)}>
                    <td>
                      <div className="cell-main">
                        <span className="proc-name trunc">{p.name}</span>
                        {p.isOwn && <span className="badge-pill">{t('tagKettu')}</span>}
                        {p.isInit && <span className="badge-pill">{t('tagSystem')}</span>}
                        {p.ports?.slice(0, 2).map((pt) => (
                          <span key={pt} className="mono-chip">:{pt}</span>
                        ))}
                      </div>
                    </td>
                    <td className="num mono right muted">{p.pid}</td>
                    <td className="num mono right">
                      <span className="cpu-cell">
                        <span className="inline-bar"><span style={{ width: `${Math.min(100, p.cpu)}%` }} /></span>
                        <span className={p.cpu >= 50 ? 'hot' : ''}>{p.cpu.toFixed(1)}%</span>
                      </span>
                    </td>
                    <td className="num mono right">{fmtBytes(p.memory)}</td>
                    {!selected && <td className="num right muted">{t('ago', { time: fmtDuration(now - p.started, locale) })}</td>}
                    <td className="act-col" onClick={(e) => e.stopPropagation()}>
                      <div className="row-acts">
                        {!locked && (
                          <Tip label={t('stop')}>
                            <button
                              type="button"
                              className="ui-icon-btn danger"
                              disabled={busy}
                              onClick={() => onAskStop(p, false)}
                              aria-label={t('stop')}
                            >
                              <Icon icon={StopIcon} size={13} />
                            </button>
                          </Tip>
                        )}
                        <ActionMenu
                          trigger={
                            <button type="button" className="ui-icon-btn" aria-label={t('more')}>
                              <Icon icon={MoreHorizontalIcon} size={14} />
                            </button>
                          }
                          items={[
                            { id: 'copy-pid', label: t('copyPid'), icon: Copy01Icon, onSelect: () => onCopy(String(p.pid)) },
                            ...(p.ports?.length ? [{ id: 'open-port', label: `${t('openBrowser')} (:${p.ports[0]})`, icon: LinkSquare02Icon, onSelect: () => onOpenPort(p.ports[0]) }] : []),
                            { separator: true },
                            { id: 'stop', label: t('stop'), icon: StopIcon, danger: true, disabled: locked || busy, onSelect: () => onAskStop(p, false) },
                            { id: 'force', label: t('forceStop'), icon: Delete02Icon, danger: true, disabled: locked || busy, onSelect: () => onAskStop(p, true) },
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )

  const inspectorPane = selected ? (
    <ProcessInspector
      proc={selected}
      processes={processes}
      ports={ports}
      hist={procHistory.get(selected.pid)}
      busy={busyPids.has(selected.pid)}
      isStacked={isStacked}
      now={now}
      locale={locale}
      t={t}
      onClose={() => onSelect(null)}
      onSelectPid={onSelect}
      onAskStop={onAskStop}
      onOpenPort={onOpenPort}
      onCopy={onCopy}
    />
  ) : null

  if (isStacked) return inspectorPane || tablePane
  if (!inspectorPane) return tablePane

  return (
    <Group orientation="horizontal" className="split-group">
      <Panel defaultSize="62%" minSize="38%" className="split-panel">{tablePane}</Panel>
      <Separator className="split-handle" />
      <Panel defaultSize="38%" minSize="26%" className="split-panel">{inspectorPane}</Panel>
    </Group>
  )
}

function ProcessInspector({ proc, processes, ports, hist, busy, isStacked, now, locale, t, onClose, onSelectPid, onAskStop, onOpenPort, onCopy }) {
  const locked = proc.isOwn || proc.isInit
  const parentProc = useMemo(() => processes.find((p) => p.pid === proc.parent) ?? null, [processes, proc.parent])
  const children = useMemo(() => processes.filter((p) => p.parent === proc.pid), [processes, proc.pid])
  const ownPorts = useMemo(() => ports.filter((pt) => pt.pid === proc.pid), [ports, proc.pid])
  const folder = ownPorts.find((pt) => pt.shortFolder)?.shortFolder || null

  return (
    <aside className="inspector" aria-label={proc.name}>
      <header className="insp-head">
        {isStacked && (
          <Tip label={t('back')}>
            <button type="button" className="ui-icon-btn" onClick={onClose} aria-label={t('back')}>
              <Icon icon={ArrowLeft01Icon} size={15} />
            </button>
          </Tip>
        )}
        <div className="insp-title-wrap">
          <span className="insp-title trunc">{proc.name}</span>
          <button type="button" className="insp-sub mono" onClick={() => onCopy(String(proc.pid))} title={t('copyPid')}>
            PID {proc.pid}
          </button>
        </div>
        <div className="insp-acts">
          {!locked && (
            <>
              <button type="button" className="ui-btn sm subtle-danger" disabled={busy} onClick={() => onAskStop(proc, false)}>
                <Icon icon={StopIcon} size={12} />
                <span>{t('stop')}</span>
              </button>
              <ActionMenu
                trigger={
                  <button type="button" className="ui-icon-btn" aria-label={t('more')}>
                    <Icon icon={MoreHorizontalIcon} size={14} />
                  </button>
                }
                items={[
                  { id: 'copy-pid', label: t('copyPid'), icon: Copy01Icon, onSelect: () => onCopy(String(proc.pid)) },
                  { separator: true },
                  { id: 'force', label: t('forceStop'), icon: Delete02Icon, danger: true, disabled: busy, onSelect: () => onAskStop(proc, true) },
                ]}
              />
            </>
          )}
          {!isStacked && (
            <Tip label={t('close')}>
              <button type="button" className="ui-icon-btn" onClick={onClose} aria-label={t('close')}>
                <Icon icon={Cancel01Icon} size={14} />
              </button>
            </Tip>
          )}
        </div>
      </header>

      <div className="insp-body">
        {locked && (
          <div className="protect-banner">
            <Icon icon={Shield01Icon} size={14} />
            <span>{proc.isOwn ? t('protectedKettu') : t('protectedInit')}</span>
          </div>
        )}

        <div className="insp-section">
          <div className="insp-sec-title">{t('telemetry')}</div>
          <div className="spark-grid">
            <div className="spark-item">
              <div className="spark-top">
                <span>{t('colCpu')}</span>
                <strong className="num mono">{proc.cpu.toFixed(1)}%</strong>
              </div>
              <Sparkline values={hist?.cpu} colorVar="--accent" />
            </div>
            <div className="spark-item">
              <div className="spark-top">
                <span>{t('colMemory')}</span>
                <strong className="num mono">{fmtBytes(proc.memory)}</strong>
              </div>
              <Sparkline values={hist?.mem} colorVar="--agent-teal" />
            </div>
          </div>
        </div>

        <div className="insp-section">
          <div className="insp-sec-title">{t('details')}</div>
          <dl className="prop-list">
            <dt>{t('colPid')}</dt>
            <dd className="mono">
              <button type="button" className="copy-val" onClick={() => onCopy(String(proc.pid))}>
                <span>{proc.pid}</span>
                <Icon icon={Copy01Icon} size={12} />
              </button>
            </dd>
            {proc.parent > 0 && (
              <>
                <dt>{t('parentPid')}</dt>
                <dd className="mono">
                  {parentProc ? (
                    <button type="button" className="jump-link" onClick={() => onSelectPid(parentProc.pid)}>
                      {parentProc.name} ({parentProc.pid})
                    </button>
                  ) : (
                    <span>{proc.parent}</span>
                  )}
                </dd>
              </>
            )}
            <dt>{t('runningFor')}</dt>
            <dd className="num">{fmtDuration(now - proc.started, locale)}</dd>
            <dt>{t('startedAt')}</dt>
            <dd className="num">{fmtDateTime(proc.started, locale)}</dd>
            {folder && (
              <>
                <dt>{t('directory')}</dt>
                <dd className="mono">
                  <button type="button" className="copy-val" onClick={() => onCopy(folder)}>
                    <span className="trunc">{folder}</span>
                    <Icon icon={Copy01Icon} size={12} />
                  </button>
                </dd>
              </>
            )}
          </dl>
        </div>

        {ownPorts.length > 0 && (
          <div className="insp-section">
            <div className="insp-sec-title">{t('ports')}</div>
            <div className="insp-chips">
              {ownPorts.map((pt) => (
                <button key={pt.id} type="button" className="port-action-chip" onClick={() => onOpenPort(pt.port)}>
                  <span className="mono">:{pt.port}</span>
                  <span className="chip-scope">{t(pt.local ? 'local' : 'network')}</span>
                  <Icon icon={LinkSquare02Icon} size={12} />
                </button>
              ))}
            </div>
          </div>
        )}

        {children.length > 0 && (
          <div className="insp-section">
            <div className="insp-sec-title">{t('childProcesses', { count: children.length })}</div>
            <div className="child-list">
              {children.slice(0, 12).map((ch) => (
                <button key={ch.id} type="button" className="child-row" onClick={() => onSelectPid(ch.pid)}>
                  <span className="trunc">{ch.name}</span>
                  <span className="mono muted">{ch.pid}</span>
                  <span className="num mono">{fmtBytes(ch.memory)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}

function PortsTab({
  ports, processes, search, onSearch, scope, onScope, selected, onSelect, isStacked, syncing, busyPids,
  now, locale, t, onRefresh, onOpenPort, onCopy, onAskStop, onJumpProcess,
}) {
  const procByPid = useMemo(() => new Map(processes.map((p) => [p.pid, p])), [processes])
  const localCount = useMemo(() => ports.filter((p) => p.local).length, [ports])
  const netCount = ports.length - localCount

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return ports.filter((p) => {
      if (scope === 'local' && !p.local) return false
      if (scope === 'network' && p.local) return false
      if (!q) return true
      return (
        String(p.port).includes(q) ||
        (p.program || '').toLowerCase().includes(q) ||
        (p.shortFolder || '').toLowerCase().includes(q) ||
        String(p.pid ?? '').includes(q)
      )
    })
  }, [ports, search, scope])

  const tablePane = (
    <div className="view-col">
      <header className="toolbar">
        <div className="search-wrap">
          <Icon icon={Search01Icon} size={13} className="search-ic" />
          <input
            type="search"
            className="ui-input"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder={t('searchPorts')}
            aria-label={t('searchPorts')}
          />
        </div>
        <Segmented
          value={scope}
          onChange={onScope}
          ariaLabel={t('ports')}
          options={[
            { value: 'all', label: t('scopeAll'), count: ports.length },
            { value: 'local', label: t('scopeLocal'), count: localCount },
            { value: 'network', label: t('scopeNetwork'), count: netCount },
          ]}
        />
        <span className="toolbar-spacer" />
        <Tip label={t('refresh')}>
          <button type="button" className={`ui-icon-btn${syncing ? ' spinning' : ''}`} onClick={onRefresh} aria-label={t('refresh')}>
            <Icon icon={ArrowReloadHorizontalIcon} size={14} />
          </button>
        </Tip>
      </header>

      <div className="table-wrap">
        {ports.length === 0 ? (
          <div className="list-empty">
            <h3>{t('noPorts')}</h3>
            <p>{t('noPortsDesc')}</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="list-empty">
            <h3>{t('noPortMatch')}</h3>
            <p>{t('noPortMatchDesc')}</p>
          </div>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ width: '92px' }}>{t('colPort')}</th>
                <th style={{ width: '88px' }}>{t('colScope')}</th>
                <th>{t('colProgram')}</th>
                {!selected && <th>{t('colFolder')}</th>}
                {!selected && <th className="right" style={{ width: '96px' }}>{t('colUptime')}</th>}
                <th className="act-col" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {filtered.map((p) => {
                const isSel = selected?.id === p.id
                const proc = p.pid !== null ? procByPid.get(p.pid) : null
                const locked = p.isOwn || p.isInit || !proc
                const busy = p.pid !== null && busyPids.has(p.pid)
                return (
                  <tr key={p.id} className={isSel ? 'selected' : ''} onClick={() => onSelect(p.id)}>
                    <td className="mono port-strong">:{p.port}</td>
                    <td>
                      <span className={`scope-pill ${p.local ? 'local' : 'net'}`}>{t(p.local ? 'local' : 'network')}</span>
                    </td>
                    <td>
                      <div className="cell-main">
                        <span className="proc-name trunc">{p.program || t('unknownProgram')}</span>
                        {p.pid !== null && <span className="pid-inline mono">{p.pid}</span>}
                        {p.isOwn && <span className="badge-pill">{t('tagKettu')}</span>}
                      </div>
                    </td>
                    {!selected && (
                      <td className="muted trunc" title={p.shortFolder || ''}>
                        {p.shortFolder || '—'}
                      </td>
                    )}
                    {!selected && (
                      <td className="num right muted">
                        {p.started ? t('ago', { time: fmtDuration(now - p.started, locale) }) : '—'}
                      </td>
                    )}
                    <td className="act-col" onClick={(e) => e.stopPropagation()}>
                      <div className="row-acts">
                        <Tip label={t('openBrowser')}>
                          <button type="button" className="ui-icon-btn" onClick={() => onOpenPort(p.port)} aria-label={t('openBrowser')}>
                            <Icon icon={LinkSquare02Icon} size={13} />
                          </button>
                        </Tip>
                        {!locked && (
                          <Tip label={t('stop')}>
                            <button type="button" className="ui-icon-btn danger" disabled={busy} onClick={() => onAskStop(proc, false)} aria-label={t('stop')}>
                              <Icon icon={StopIcon} size={13} />
                            </button>
                          </Tip>
                        )}
                        <ActionMenu
                          trigger={
                            <button type="button" className="ui-icon-btn" aria-label={t('more')}>
                              <Icon icon={MoreHorizontalIcon} size={14} />
                            </button>
                          }
                          items={[
                            { id: 'open', label: t('openBrowser'), icon: LinkSquare02Icon, onSelect: () => onOpenPort(p.port) },
                            { id: 'copy-url', label: t('copyUrl'), icon: Copy01Icon, onSelect: () => onCopy(`http://localhost:${p.port}`) },
                            ...(p.shortFolder ? [{ id: 'copy-dir', label: t('copyPath'), icon: Copy01Icon, onSelect: () => onCopy(p.folder || p.shortFolder) }] : []),
                            ...(proc ? [
                              { separator: true },
                              { id: 'stop', label: t('stop'), icon: StopIcon, danger: true, disabled: locked || busy, onSelect: () => onAskStop(proc, false) },
                              { id: 'force', label: t('forceStop'), icon: Delete02Icon, danger: true, disabled: locked || busy, onSelect: () => onAskStop(proc, true) },
                            ] : []),
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      <footer className="foot-bar">
        <span>{t('portsNotice')}</span>
      </footer>
    </div>
  )

  const inspectorPane = selected ? (
    <PortInspector
      port={selected}
      proc={selected.pid !== null ? procByPid.get(selected.pid) ?? null : null}
      busy={selected.pid !== null && busyPids.has(selected.pid)}
      isStacked={isStacked}
      now={now}
      locale={locale}
      t={t}
      onClose={() => onSelect(null)}
      onOpenPort={onOpenPort}
      onCopy={onCopy}
      onAskStop={onAskStop}
      onJumpProcess={onJumpProcess}
    />
  ) : null

  if (isStacked) return inspectorPane || tablePane
  if (!inspectorPane) return tablePane

  return (
    <Group orientation="horizontal" className="split-group">
      <Panel defaultSize="62%" minSize="38%" className="split-panel">{tablePane}</Panel>
      <Separator className="split-handle" />
      <Panel defaultSize="38%" minSize="26%" className="split-panel">{inspectorPane}</Panel>
    </Group>
  )
}

function PortInspector({ port, proc, busy, isStacked, now, locale, t, onClose, onOpenPort, onCopy, onAskStop, onJumpProcess }) {
  const locked = port.isOwn || port.isInit || !proc
  const url = `http://localhost:${port.port}`

  return (
    <aside className="inspector" aria-label={`:${port.port}`}>
      <header className="insp-head">
        {isStacked && (
          <Tip label={t('back')}>
            <button type="button" className="ui-icon-btn" onClick={onClose} aria-label={t('back')}>
              <Icon icon={ArrowLeft01Icon} size={15} />
            </button>
          </Tip>
        )}
        <div className="insp-title-wrap">
          <span className="insp-title mono">:{port.port}</span>
          <span className="insp-sub trunc">{port.program || t('unknownProgram')}</span>
        </div>
        <div className="insp-acts">
          <button type="button" className="ui-btn sm" onClick={() => onOpenPort(port.port)}>
            <Icon icon={LinkSquare02Icon} size={12} />
            <span>{t('openBrowser')}</span>
          </button>
          {!isStacked && (
            <Tip label={t('close')}>
              <button type="button" className="ui-icon-btn" onClick={onClose} aria-label={t('close')}>
                <Icon icon={Cancel01Icon} size={14} />
              </button>
            </Tip>
          )}
        </div>
      </header>

      <div className="insp-body">
        {port.isOwn && (
          <div className="protect-banner">
            <Icon icon={Shield01Icon} size={14} />
            <span>{t('protectedKettu')}</span>
          </div>
        )}

        <div className="insp-section">
          <div className="insp-sec-title">{t('portDetails')}</div>
          <dl className="prop-list">
            <dt>URL</dt>
            <dd className="mono">
              <button type="button" className="copy-val" onClick={() => onCopy(url)}>
                <span>{url}</span>
                <Icon icon={Copy01Icon} size={12} />
              </button>
            </dd>
            <dt>{t('colScope')}</dt>
            <dd>{t(port.local ? 'localLong' : 'networkLong')}</dd>
            <dt>{t('addresses')}</dt>
            <dd className="mono">{(port.addresses || []).map((a) => `${a}:${port.port}`).join(', ')}</dd>
            <dt>{t('colProgram')}</dt>
            <dd>{port.program || t('unknownProgram')}</dd>
            {port.pid !== null && (
              <>
                <dt>{t('colPid')}</dt>
                <dd className="mono">
                  {proc ? (
                    <button type="button" className="jump-link" onClick={() => onJumpProcess(proc.pid)}>
                      {port.pid} · {t('openProcess')}
                    </button>
                  ) : (
                    <span>{port.pid}</span>
                  )}
                </dd>
              </>
            )}
            {port.shortFolder && (
              <>
                <dt>{t('directory')}</dt>
                <dd className="mono">
                  <button type="button" className="copy-val" onClick={() => onCopy(port.folder || port.shortFolder)}>
                    <span className="trunc">{port.shortFolder}</span>
                    <Icon icon={Copy01Icon} size={12} />
                  </button>
                </dd>
              </>
            )}
            {port.started && (
              <>
                <dt>{t('runningFor')}</dt>
                <dd className="num">{fmtDuration(now - port.started, locale)}</dd>
              </>
            )}
          </dl>
        </div>

        {proc && (
          <div className="insp-section">
            <div className="insp-sec-title">{t('telemetry')}</div>
            <div className="inline-stats">
              <div><span>{t('colCpu')}</span><strong className="num mono">{proc.cpu.toFixed(1)}%</strong></div>
              <div><span>{t('colMemory')}</span><strong className="num mono">{fmtBytes(proc.memory)}</strong></div>
            </div>
            {!locked && (
              <div className="insp-danger-row">
                <button type="button" className="ui-btn sm subtle-danger" disabled={busy} onClick={() => onAskStop(proc, false)}>
                  <Icon icon={StopIcon} size={12} />
                  <span>{t('stop')}</span>
                </button>
                <button type="button" className="ui-btn sm subtle-danger" disabled={busy} onClick={() => onAskStop(proc, true)}>
                  <Icon icon={Delete02Icon} size={12} />
                  <span>{t('forceStop')}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  )
}

function DisksTab({ disks, syncing, t, onRefresh }) {
  const totalFree = disks.reduce((a, d) => a + (d.free || 0), 0)

  return (
    <div className="view-col">
      <header className="toolbar">
        <span className="toolbar-title">{t('disks')}</span>
        <span className="toolbar-meta num">{t('diskCount', { count: disks.length })} · {t('diskFree', { free: fmtBytes(totalFree) })}</span>
        <span className="toolbar-spacer" />
        <Tip label={t('refresh')}>
          <button type="button" className={`ui-icon-btn${syncing ? ' spinning' : ''}`} onClick={onRefresh} aria-label={t('refresh')}>
            <Icon icon={ArrowReloadHorizontalIcon} size={14} />
          </button>
        </Tip>
      </header>

      <div className="scroll-pane">
        {disks.length === 0 ? (
          <div className="list-empty"><h3>{t('noDisks')}</h3></div>
        ) : (
          <div className="disk-list">
            {disks.map((d) => {
              const used = Math.max(0, (d.total || 0) - (d.free || 0))
              const pct = d.total > 0 ? Math.min(100, (used / d.total) * 100) : 0
              const tone = pct >= 95 ? 'danger' : pct >= 85 ? 'warning' : 'normal'
              return (
                <div key={d.name} className="disk-row">
                  <div className="disk-row-top">
                    <div className="disk-title-group">
                      <Icon icon={HardDriveIcon} size={16} className="disk-ic" />
                      <span className="disk-name mono">{d.name}</span>
                    </div>
                    <div className="disk-nums num">
                      <strong>{t('diskFree', { free: fmtBytes(d.free) })}</strong>
                      <span className="muted">{Math.round(pct)}%</span>
                    </div>
                  </div>
                  <div className="disk-bar">
                    <span className={`disk-fill ${tone}`} style={{ width: `${pct}%` }} />
                  </div>
                  <div className="disk-row-sub num">
                    <span>{t('diskUsedOf', { used: fmtBytes(used), total: fmtBytes(d.total) })}</span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

function SortTh({ col, sort, onSort, align = 'left', width, children }) {
  const active = sort.col === col
  return (
    <th className={align === 'right' ? 'right' : ''} style={width ? { width } : undefined}>
      <button type="button" className={`sort-btn${active ? ' active' : ''}`} onClick={() => onSort(col)}>
        <span>{children}</span>
        {active && <Icon icon={sort.desc ? ArrowDown01Icon : ArrowUp01Icon} size={11} />}
      </button>
    </th>
  )
}

const root = document.getElementById('root')
if (root) createRoot(root).render(<App />)
