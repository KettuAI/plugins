import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Tooltip } from '@base-ui/react/tooltip'
import { Group, Panel, Separator } from 'react-resizable-panels'
import {
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowReloadHorizontalIcon,
  Cancel01Icon,
  CleanIcon,
  ComputerTerminal01Icon,
  Copy01Icon,
  CubeIcon,
  DatabaseIcon,
  Delete02Icon,
  Layers01Icon,
  LinkSquare02Icon,
  MoreHorizontalIcon,
  PieChart01Icon,
  PlayIcon,
  Search01Icon,
  StopIcon,
} from '@hugeicons/core-free-icons'
import { parts, plain } from '../sh.kettu/ui/terminal.js'
import { fmtDateTime, fmtDuration, fmtSize, makeT } from './i18n.js'
import { ActionMenu, ConfirmDialog, DockerMark, Icon, Segmented, Sparkline, Tip } from './ui.jsx'
import './style.css'

const hostBridge = () => (typeof window.__dockerDemoBridge === 'object' && window.__dockerDemoBridge) || window.kettu

const LOG_MOST = 4000
const LOG_LINE_MOST = 4000
const NAMED = { red: '--danger', green: '--success', yellow: '--warning', blue: '--primary-foreground', magenta: '--merged', cyan: '--agent-teal', black: '--text-primary', white: '--text-tertiary' }
const inkOf = ({ name, rgb }) => (name ? `var(${NAMED[name]})` : `color-mix(in oklab, rgb(${rgb.join(' ')}) 65%, var(--text-primary))`)
const groundOf = ({ name, rgb }) => `color-mix(in oklab, ${name ? `var(${NAMED[name]})` : `rgb(${rgb.join(' ')})`} 22%, transparent)`
const levelOf = (text) => /\b(?:(error|err|fatal|critical|panic|emerg|alert|exception)|(warn|warning))\b/i.exec(text.slice(0, 160))
const clockFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const todayStr = new Date().toDateString()

function logTimeOf(at) {
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.toDateString() === todayStr ? '' : `${d.getMonth() + 1}/${d.getDate()} `}${clockFmt.format(d)}`
}

let lineSeq = 0
function parseLogLine(raw) {
  const space = raw.indexOf(' ')
  const dated = /^\d{4}-\d\d-\d\dT/.test(raw)
  const at = dated ? raw.slice(0, space < 0 ? undefined : space) : ''
  const text = (dated ? (space < 0 ? '' : raw.slice(space + 1)) : raw).replace(/\r$/, '').replace(/^.*\r/, '').slice(0, LOG_LINE_MOST)
  const bare = plain(text)
  const lv = levelOf(bare)
  return {
    key: ++lineSeq,
    at,
    timeLabel: logTimeOf(at),
    text,
    plain: bare.toLowerCase(),
    level: lv ? (lv[1] ? 'bad' : 'warn') : '',
    spans: parts(text),
  }
}

function engineTitle(context) {
  const ctx = (context || '').toLowerCase()
  if (ctx.startsWith('wsl:')) return `WSL2 · ${context.slice(4)}`
  if (ctx.includes('orbstack')) return 'OrbStack'
  if (ctx.includes('rancher')) return 'Rancher Desktop'
  if (ctx.includes('desktop')) return 'Docker Desktop'
  if (ctx.includes('colima')) return 'Colima'
  return 'Docker'
}

const appDisplayName = (app) => (app === 'Docker' ? 'Docker Desktop' : app)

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

  const [mode, setMode] = useState('loading')
  const [engine, setEngine] = useState({ context: '', version: '', apps: [], program: '' })
  const [launching, setLaunching] = useState('')
  const [tab, setTab] = useState('containers')
  const [containers, setContainers] = useState([])
  const [useMap, setUseMap] = useState({})
  const [history, setHistory] = useState(() => new Map())
  const [storage, setStorage] = useState(null)
  const [df, setDf] = useState(null)
  const [syncing, setSyncing] = useState(false)
  const [busyIds, setBusyIds] = useState(() => new Set())
  const [collapsed, setCollapsed] = useState(() => new Set())

  const [search, setSearch] = useState({ containers: '', images: '', volumes: '' })
  const [filter, setFilter] = useState({ containers: 'all', images: 'all', volumes: 'all' })
  const [selectedId, setSelectedId] = useState(null)
  const [inspTab, setInspTab] = useState('logs')

  const [confirmDlg, setConfirmDlg] = useState(null)
  const [toast, setToast] = useState(null)

  // Live log stream state
  const [logLines, setLogLines] = useState([])
  const [logMeta, setLogMeta] = useState({ containerId: null, read: false, ended: false, error: '' })
  const [logFilter, setLogFilter] = useState('')
  const [logTimes, setLogTimes] = useState(false)
  const [logWrap, setLogWrap] = useState(true)
  const [logFollowing, setLogFollowing] = useState(true)
  const [logUnseen, setLogUnseen] = useState(0)

  const tabRef = useRef(tab)
  tabRef.current = tab
  const logIdRef = useRef(null)
  const logFollowRef = useRef(true)
  logFollowRef.current = logFollowing
  const logFilterRef = useRef('')
  logFilterRef.current = logFilter
  const fastPollsRef = useRef(0)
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

  const requestRefresh = (wantStorage = tabRef.current !== 'containers') => {
    setSyncing(true)
    hostBridge().postMessage({ type: 'refresh', wantStorage })
  }

  const runAction = (payload, busyKey) => {
    if (busyKey) setBusyIds((prev) => new Set(prev).add(busyKey))
    hostBridge().postMessage({ type: 'act', wantStorage: tabRef.current !== 'containers', ...payload })
  }

  const startFollowing = (id) => {
    logIdRef.current = id
    setLogLines([])
    setLogUnseen(0)
    setLogFollowing(true)
    setLogMeta({ containerId: id, read: false, ended: false, error: '' })
    hostBridge().postMessage({ type: 'follow', id })
  }

  const stopFollowing = () => {
    if (!logIdRef.current) return
    logIdRef.current = null
    setLogLines([])
    setLogMeta({ containerId: null, read: false, ended: false, error: '' })
    hostBridge().postMessage({ type: 'unfollow' })
  }

  const selectContainer = (id, openTab) => {
    const nextTab = openTab ?? inspTab
    const c = containers.find((one) => one.id === id)
    const resolvedTab = nextTab === 'stack' && (!c || !c.project) ? 'overview' : nextTab
    const changed = selectedId !== id
    setSelectedId(id)
    setInspTab(resolvedTab)
    if (resolvedTab === 'logs' && id) {
      if (changed || logIdRef.current !== id) startFollowing(id)
    } else {
      stopFollowing()
    }
  }

  const closeInspector = () => {
    setSelectedId(null)
    stopFollowing()
  }

  // Subscribe to Kettu plugin script messages + polling
  useEffect(() => {
    const recordUse = (u) => {
      if (!u) return
      setHistory((prev) => {
        const next = new Map(prev)
        for (const [id, item] of Object.entries(u)) {
          const cur = next.get(id) ?? { cpu: [], mem: [] }
          const cpu = [...cur.cpu, item.cpu || 0].slice(-30)
          const mem = [...cur.mem, item.memory || 0].slice(-30)
          next.set(id, { cpu, mem })
        }
        return next
      })
    }

    hostBridge().onMessage((msg) => {
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'snapshot') {
        setSyncing(false)
        setBusyIds(new Set())
        setMode('running')
        setLaunching('')
        fastPollsRef.current = 0
        setEngine((e) => ({ ...e, ...(msg.engine || {}) }))
        setContainers(msg.containers || [])
        setUseMap(msg.use || {})
        recordUse(msg.use)
        if (msg.df !== undefined) setDf(msg.df)
        return
      }
      if (msg.type === 'stats') {
        setUseMap(msg.use || {})
        recordUse(msg.use)
        return
      }
      if (msg.type === 'storage') {
        setSyncing(false)
        setBusyIds(new Set())
        setStorage(msg)
        if (msg.df !== undefined) setDf(msg.df)
        return
      }
      if (msg.type === 'df') {
        setDf(msg.df)
        return
      }
      if (msg.type === 'status') {
        setSyncing(false)
        setBusyIds(new Set())
        setMode(msg.kind || 'stopped')
        setEngine({ context: msg.context || '', version: '', apps: msg.apps || [], program: msg.program || '' })
        stopFollowing()
        return
      }
      if (msg.type === 'launching') {
        setLaunching(msg.app || '')
        return
      }
      if (msg.type === 'toast') {
        setBusyIds(new Set())
        showToast(msg.text || '', msg.tone || 'neutral')
        return
      }
      if (msg.type === 'error') {
        setSyncing(false)
        setBusyIds(new Set())
        showToast(msg.text || '', 'danger')
        return
      }
      if (msg.type === 'log-open') {
        if (msg.id && msg.id !== logIdRef.current) return
        setLogMeta((m) => ({ ...m, read: true, ended: false, error: '' }))
        return
      }
      if (msg.type === 'log-lines') {
        if (msg.id && msg.id !== logIdRef.current) return
        const added = String(msg.text || '').split('\n').map(parseLogLine)
        const word = logFilterRef.current.trim().toLowerCase()
        const visibleCount = added.filter((l) => !word || l.plain.includes(word)).length
        setLogMeta((m) => (m.read ? m : { ...m, read: true }))
        setLogLines((prev) => {
          const next = [...prev]
          for (const line of added) {
            let at = next.length
            while (line.at && at > 0 && next[at - 1].at > line.at) at -= 1
            next.splice(at, 0, line)
          }
          return next.length > LOG_MOST ? next.slice(-LOG_MOST) : next
        })
        if (!logFollowRef.current && visibleCount > 0) setLogUnseen((n) => n + visibleCount)
        return
      }
      if (msg.type === 'log-end') {
        if (msg.id && msg.id !== logIdRef.current) return
        setLogMeta((m) => ({ ...m, ended: true }))
        return
      }
      if (msg.type === 'log-error') {
        setLogMeta((m) => ({ ...m, error: msg.text || '' }))
      }
    })

    hostBridge().onLocale?.((next) => setLocale(next || 'en'))
    hostBridge().postMessage({ type: 'init' })

    let timer = null
    const tick = () => {
      const delay = fastPollsRef.current > 0 ? 1500 : 5000
      timer = setTimeout(() => {
        if (!document.hidden) {
          if (fastPollsRef.current > 0) fastPollsRef.current -= 1
          hostBridge().postMessage({ type: 'refresh', wantStorage: tabRef.current !== 'containers' })
        }
        tick()
      }, delay)
    }
    tick()

    const beat = setInterval(() => {
      if (logIdRef.current && !document.hidden) hostBridge().postMessage({ type: 'here' })
    }, 20_000)

    const onKey = (e) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') {
        const input = document.querySelector('.toolbar .ui-input')
        if (input instanceof HTMLInputElement) { e.preventDefault(); input.focus() }
      } else if (e.key === 'Escape' && !document.querySelector('.ui-dialog')) {
        setSelectedId((cur) => {
          if (cur) stopFollowing()
          return null
        })
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      clearTimeout(timer)
      clearInterval(beat)
      document.removeEventListener('keydown', onKey)
    }
  }, [])

  const selected = useMemo(() => (selectedId ? containers.find((c) => c.id === selectedId) ?? null : null), [containers, selectedId])
  useEffect(() => {
    if (selectedId && !selected) {
      setSelectedId(null)
      stopFollowing()
    }
  }, [selectedId, selected])

  const running = useMemo(() => containers.filter((c) => c.status === 'running'), [containers])
  const failedCount = useMemo(() => containers.filter((c) => c.state?.tone === 'danger').length, [containers])

  const totals = useMemo(() => {
    const stats = running.map((c) => useMap[c.id] || c.use).filter(Boolean)
    return {
      has: stats.length > 0,
      cpu: stats.reduce((a, b) => a + (b.cpu || 0), 0),
      mem: stats.reduce((a, b) => a + (b.memory || 0), 0),
      limit: stats.reduce((a, b) => Math.max(a, b.limit || 0), 0),
    }
  }, [running, useMap])

  const reclaimTotal = df
    ? (df.images.reclaimable || 0) + (df.containers.reclaimable || 0) + (df.volumes.reclaimable || 0) + (df.cache.reclaimable || 0)
    : 0

  const navItems = [
    { id: 'containers', label: t('containers'), icon: CubeIcon, count: mode === 'running' ? `${running.length}/${containers.length}` : '' },
    { id: 'images', label: t('images'), icon: Layers01Icon, count: storage ? String(storage.images.length) : df ? String(df.images.count) : '' },
    { id: 'volumes', label: t('volumes'), icon: DatabaseIcon, count: storage ? String(storage.volumes.length) : df ? String(df.volumes.count) : '' },
    { id: 'storage', label: t('storage'), icon: PieChart01Icon, count: reclaimTotal > 0 ? fmtSize(reclaimTotal) : '', warn: reclaimTotal > 500_000_000 },
  ]

  const switchTab = (next) => {
    if (tab === next) return
    setTab(next)
    if (next !== 'containers') stopFollowing()
    if (next !== 'containers' && !storage) hostBridge().postMessage({ type: 'storage' })
  }

  return (
    <Tooltip.Provider delay={420} closeDelay={80}>
      <div className="shell">
        <aside className="rail" aria-label="Docker">
          <div className="rail-head">
            <span className="dot" data-state={launching && mode !== 'running' ? 'starting' : mode} />
            <span className="engine-name">{engineTitle(engine.context)}</span>
            <span className="engine-ver num">{mode === 'running' && engine.version ? `v${engine.version}` : mode === 'running' ? '' : t('offline')}</span>
          </div>

          <nav className="nav-list" role="tablist">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                className="nav-item"
                aria-selected={mode === 'running' && tab === item.id}
                disabled={mode !== 'running'}
                onClick={() => switchTab(item.id)}
              >
                <Icon icon={item.icon} size={15} />
                <span className="nav-label">{item.label}</span>
                {item.count && <span className={`nav-count num${item.warn ? ' warn' : ''}`}>{item.count}</span>}
              </button>
            ))}
          </nav>

          {mode === 'running' && (
            <div className="rail-foot">
              <div className="rail-stat">
                <div className="rail-stat-row">
                  <span>{t('cpu')}</span>
                  <span className="num mono">{totals.has ? `${totals.cpu.toFixed(1)}%` : '—'}</span>
                </div>
                <div className="hair-track">
                  <span className="hair-fill cpu" style={{ width: `${Math.min(100, totals.cpu)}%` }} />
                </div>
              </div>
              <div className="rail-stat">
                <div className="rail-stat-row">
                  <span>{t('memory')}</span>
                  <span className="num mono">{totals.has ? fmtSize(totals.mem) : '—'}</span>
                </div>
                <div className="hair-track">
                  <span className="hair-fill mem" style={{ width: `${totals.limit ? Math.min(100, (totals.mem / totals.limit) * 100) : Math.min(100, (totals.mem / 2e9) * 100)}%` }} />
                </div>
              </div>
            </div>
          )}
        </aside>

        <main className="stage">
          {mode !== 'running' ? (
            <OfflineStage
              mode={mode}
              engine={engine}
              launching={launching}
              syncing={syncing}
              t={t}
              onRefresh={() => requestRefresh(false)}
              onLaunch={(app) => {
                setLaunching(app)
                fastPollsRef.current = 20
                hostBridge().postMessage({ type: 'launch', app })
              }}
              onGuide={() => hostBridge().postMessage({ type: 'guide' })}
              onCopy={copyText}
            />
          ) : tab === 'containers' ? (
            <ContainersView
              containers={containers}
              running={running}
              failedCount={failedCount}
              totals={totals}
              useMap={useMap}
              history={history}
              search={search.containers}
              onSearch={(v) => setSearch((s) => ({ ...s, containers: v }))}
              filter={filter.containers}
              onFilter={(v) => setFilter((f) => ({ ...f, containers: v }))}
              collapsed={collapsed}
              onToggleGroup={(k) => setCollapsed((prev) => { const n = new Set(prev); n.has(k) ? n.delete(k) : n.add(k); return n })}
              selected={selected}
              inspTab={inspTab}
              isStacked={isStacked}
              syncing={syncing}
              busyIds={busyIds}
              locale={locale}
              t={t}
              onRefresh={() => requestRefresh(false)}
              onSelect={selectContainer}
              onCloseInsp={closeInspector}
              onRunAction={runAction}
              onConfirm={setConfirmDlg}
              onCopy={copyText}
              logProps={{
                lines: logLines,
                meta: logMeta,
                filter: logFilter,
                onFilter: setLogFilter,
                times: logTimes,
                onTimes: () => setLogTimes((v) => !v),
                wrap: logWrap,
                onWrap: () => setLogWrap((v) => !v),
                following: logFollowing,
                onFollowing: setLogFollowing,
                unseen: logUnseen,
                onResetUnseen: () => setLogUnseen(0),
                onClear: () => { setLogLines([]); setLogUnseen(0) },
                onReconnect: () => selected && startFollowing(selected.id),
              }}
            />
          ) : tab === 'images' ? (
            <ImagesView
              storage={storage}
              search={search.images}
              onSearch={(v) => setSearch((s) => ({ ...s, images: v }))}
              filter={filter.images}
              onFilter={(v) => setFilter((f) => ({ ...f, images: v }))}
              syncing={syncing}
              busyIds={busyIds}
              locale={locale}
              t={t}
              onRefresh={() => requestRefresh(true)}
              onJumpContainer={(id) => { setTab('containers'); selectContainer(id, 'overview') }}
              onRunAction={runAction}
              onConfirm={setConfirmDlg}
            />
          ) : tab === 'volumes' ? (
            <VolumesView
              storage={storage}
              search={search.volumes}
              onSearch={(v) => setSearch((s) => ({ ...s, volumes: v }))}
              filter={filter.volumes}
              onFilter={(v) => setFilter((f) => ({ ...f, volumes: v }))}
              syncing={syncing}
              busyIds={busyIds}
              t={t}
              onRefresh={() => requestRefresh(true)}
              onJumpContainer={(id) => { setTab('containers'); selectContainer(id, 'overview') }}
              onRunAction={runAction}
              onConfirm={setConfirmDlg}
            />
          ) : (
            <StorageView
              df={df}
              storage={storage}
              containers={containers}
              syncing={syncing}
              busyIds={busyIds}
              t={t}
              onRefresh={() => requestRefresh(true)}
              onRunAction={runAction}
              onConfirm={setConfirmDlg}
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

function OfflineStage({ mode, engine, launching, syncing, t, onRefresh, onLaunch, onGuide, onCopy }) {
  const apps = engine.apps || []
  const ctx = (engine.context || '').toLowerCase()
  const preferredApp = ctx.includes('orbstack') && apps.includes('OrbStack')
    ? 'OrbStack'
    : ctx.includes('rancher') && apps.includes('Rancher Desktop')
      ? 'Rancher Desktop'
      : ctx.includes('desktop') && apps.includes('Docker')
        ? 'Docker'
        : apps[0] || ''
  const activeApp = launching || preferredApp
  const displayApp = appDisplayName(activeApp)
  const otherApps = apps.filter((a) => a !== preferredApp)

  return (
    <div className="offline">
      <div className="offline-bar">
        <span className="mono">{engine.context ? t('contextLabel', { name: engine.context }) : engineTitle(engine.context)}</span>
        <Tip label={t('refresh')}>
          <button type="button" className={`ui-icon-btn${syncing ? ' spinning' : ''}`} onClick={onRefresh} aria-label={t('refresh')}>
            <Icon icon={ArrowReloadHorizontalIcon} size={14} />
          </button>
        </Tip>
      </div>

      <div className="offline-center">
        <DockerMark className="offline-mark" />
        {mode === 'loading' ? (
          <h2 className="offline-title">{t('loading')}</h2>
        ) : (
          <>
            <h2 className="offline-title">{t(`${mode}Title`)}</h2>
            <p className="offline-desc">{t(`${mode}Desc`)}</p>
            {mode === 'denied' && (
              <div className="offline-cmd">
                <code className="mono">sudo usermod -aG docker $USER</code>
                <Tip label={t('copy')}>
                  <button type="button" className="ui-icon-btn" onClick={() => onCopy('sudo usermod -aG docker $USER')} aria-label={t('copy')}>
                    <Icon icon={Copy01Icon} size={14} />
                  </button>
                </Tip>
              </div>
            )}
            <div className="offline-actions">
              {mode === 'stopped' && preferredApp && (
                otherApps.length > 0 ? (
                  <div className="ui-split-btn">
                    <button type="button" className="ui-btn primary" disabled={Boolean(launching)} onClick={() => onLaunch(preferredApp)}>
                      <Icon icon={PlayIcon} size={13} />
                      <span>{launching ? t('launchingApp', { app: displayApp }) : t('launchApp', { app: displayApp })}</span>
                    </button>
                    <ActionMenu
                      align="end"
                      trigger={
                        <button type="button" className="ui-btn primary ui-split-caret" disabled={Boolean(launching)} aria-label={t('chooseRuntime')}>
                          <Icon icon={ArrowDown01Icon} size={13} />
                        </button>
                      }
                      items={apps.map((app) => ({
                        id: app,
                        label: t('launchApp', { app: appDisplayName(app) }),
                        icon: PlayIcon,
                        onSelect: () => onLaunch(app),
                      }))}
                    />
                  </div>
                ) : (
                  <button type="button" className="ui-btn primary" disabled={Boolean(launching)} onClick={() => onLaunch(preferredApp)}>
                    <Icon icon={PlayIcon} size={13} />
                    <span>{launching ? t('launchingApp', { app: displayApp }) : t('launchApp', { app: displayApp })}</span>
                  </button>
                )
              )}
              {mode === 'missing' && (
                <button type="button" className="ui-btn primary" onClick={onGuide}>
                  <Icon icon={LinkSquare02Icon} size={13} />
                  <span>{t('installGuide')}</span>
                </button>
              )}
              <button type="button" className={`ui-btn${mode !== 'stopped' || !preferredApp ? (mode === 'denied' ? ' primary' : !preferredApp && mode === 'stopped' ? ' primary' : '') : ''}`} onClick={onRefresh}>
                <Icon icon={ArrowReloadHorizontalIcon} size={13} />
                <span>{t('retry')}</span>
              </button>
            </div>
          </>
        )}
      </div>

      <div className="offline-foot">
        <span className="offline-poll">
          <span className="poll-dot" />
          <span>{launching ? t('fastPoll') : t('autoPoll')}</span>
        </span>
        {engine.program && <span className="mono">{engine.program}</span>}
      </div>
    </div>
  )
}

function ContainersView({
  containers, running, failedCount, totals, useMap, history,
  search, onSearch, filter, onFilter, collapsed, onToggleGroup,
  selected, inspTab, isStacked, syncing, busyIds, locale, t,
  onRefresh, onSelect, onCloseInsp, onRunAction, onConfirm, onCopy, logProps,
}) {
  const stoppedCount = containers.length - running.length
  const q = search.trim().toLowerCase()
  const filtered = useMemo(
    () =>
      containers.filter((c) => {
        if (filter === 'running' && c.status !== 'running') return false
        if (filter === 'stopped' && c.status === 'running') return false
        if (!q) return true
        const portStr = (c.ports || []).map((p) => String(p.port)).join(' ')
        return `${c.title} ${c.name} ${c.image} ${c.project} ${portStr}`.toLowerCase().includes(q)
      }),
    [containers, filter, q],
  )
  const groups = useMemo(() => [...new Set(filtered.map((c) => c.project))], [filtered])

  const masterPane = (
    <div className="master-col">
      <div className="toolbar">
        <div className="search-wrap">
          <Icon icon={Search01Icon} size={13.5} className="search-ic" />
          <input className="ui-input" type="search" value={search} placeholder={t('searchContainers')} onChange={(e) => onSearch(e.target.value)} />
        </div>
        <Segmented
          value={filter}
          onChange={onFilter}
          ariaLabel={t('containers')}
          options={[
            { value: 'all', label: t('all'), count: containers.length },
            { value: 'running', label: t('onlyRunning'), count: running.length },
            { value: 'stopped', label: t('onlyStopped'), count: stoppedCount },
          ]}
        />
        <div className="toolbar-spacer" />
        <Tip label={t('refresh')}>
          <button type="button" className={`ui-icon-btn${syncing ? ' spinning' : ''}`} onClick={onRefresh} aria-label={t('refresh')}>
            <Icon icon={ArrowReloadHorizontalIcon} size={14} />
          </button>
        </Tip>
      </div>

      <div className="list-pane">
        {containers.length === 0 ? (
          <div className="empty-box">
            <strong>{t('noContainers')}</strong>
            <p>{t('noContainersDesc')}</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty-box">
            <strong>{t('noMatch')}</strong>
            <p>{t('noMatchDesc')}</p>
          </div>
        ) : (
          groups.map((proj) => {
            const items = filtered.filter((c) => c.project === proj)
            const projRunning = items.filter((c) => c.status === 'running').length
            const groupKey = proj || '__standalone__'
            const isCollapsed = collapsed.has(groupKey)
            const busyProj = busyIds.has(`proj:${proj}`)
            return (
              <section key={groupKey} className={`sec-group${isCollapsed ? ' collapsed' : ''}`}>
                <div className="sec-head">
                  <button type="button" className="sec-toggle" aria-expanded={!isCollapsed} onClick={() => onToggleGroup(groupKey)}>
                    <Icon icon={ArrowDown01Icon} size={12.5} className="chev" />
                    <span className="sec-name">{proj || t('standalone')}</span>
                    <span className="sec-count num">{projRunning}/{items.length}</span>
                  </button>
                  {proj && (
                    <div className="sec-actions">
                      <ActionMenu
                        trigger={
                          <button type="button" className="ui-icon-btn" aria-label={t('more')} disabled={busyProj}>
                            <Icon icon={MoreHorizontalIcon} size={14} />
                          </button>
                        }
                        items={[
                          { id: 'start', label: t('startAll'), icon: PlayIcon, disabled: projRunning === items.length, onSelect: () => onRunAction({ action: 'all-start', project: proj }, `proj:${proj}`) },
                          { id: 'restart', label: t('restartAll'), icon: ArrowReloadHorizontalIcon, onSelect: () => onRunAction({ action: 'all-restart', project: proj }, `proj:${proj}`) },
                          { separator: true },
                          {
                            id: 'stop',
                            label: t('stopAll'),
                            icon: StopIcon,
                            danger: true,
                            disabled: projRunning === 0,
                            onSelect: () => onConfirm({ title: t('confirmStopAllTitle', { name: proj }), body: t('confirmStopAllBody', { count: items.length }), okLabel: t('stopAll'), onOk: () => onRunAction({ action: 'all-stop', project: proj }, `proj:${proj}`) }),
                          },
                        ]}
                      />
                    </div>
                  )}
                </div>
                {!isCollapsed &&
                  items.map((c) => (
                    <ContainerRow
                      key={c.id}
                      c={c}
                      used={c.status === 'running' ? (useMap[c.id] || c.use) : null}
                      selected={selected?.id === c.id}
                      busy={busyIds.has(c.id)}
                      locale={locale}
                      t={t}
                      onSelect={onSelect}
                      onRunAction={onRunAction}
                      onConfirm={onConfirm}
                    />
                  ))}
              </section>
            )
          })
        )}
      </div>

      <div className="status-bar num">
        <span>{t('statusRunning', { running: running.length, total: containers.length })}</span>
        {failedCount > 0 && <span className="st-warn">{t('statusFailed', { failed: failedCount })}</span>}
        <span className="spacer" />
        {totals.has && <span className="mono">CPU {totals.cpu.toFixed(1)}% · {fmtSize(totals.mem)}</span>}
      </div>
    </div>
  )

  const inspectorPane = selected ? (
    <InspectorPane
      c={selected}
      all={containers}
      used={selected.status === 'running' ? (useMap[selected.id] || selected.use) : null}
      hist={history.get(selected.id)}
      inspTab={inspTab}
      busy={busyIds.has(selected.id)}
      busyIds={busyIds}
      locale={locale}
      t={t}
      onSelect={onSelect}
      onClose={onCloseInsp}
      onRunAction={onRunAction}
      onConfirm={onConfirm}
      onCopy={onCopy}
      logProps={logProps}
    />
  ) : null

  if (!selected) return <div className="split">{masterPane}</div>
  if (isStacked) return <div className="split has-inspector">{inspectorPane}</div>

  return (
    <Group orientation="horizontal" className="split-group">
      <Panel id="master" defaultSize="54%" minSize="34%" className="split-panel">
        {masterPane}
      </Panel>
      <Separator className="split-handle" />
      <Panel id="inspector" defaultSize="46%" minSize="30%" className="split-panel">
        {inspectorPane}
      </Panel>
    </Group>
  )
}

function ContainerRow({ c, used, selected, busy, locale, t, onSelect, onRunAction, onConfirm }) {
  const isActive = c.status === 'running' || c.status === 'restarting'
  const abnormal = c.state.tone === 'danger' || c.state.tone === 'warning'

  const metaItems = []
  for (const p of (c.ports || []).slice(0, 2)) {
    if (p.web && c.status === 'running') {
      metaItems.push(
        <button
          key={`p-${p.port}`}
          type="button"
          className="port-link mono"
          onClick={(e) => { e.stopPropagation(); hostBridge().postMessage({ type: 'openPort', id: c.id, port: p.port }) }}
        >
          <span>:{p.port}</span>
          <Icon icon={LinkSquare02Icon} size={10.5} />
        </button>,
      )
    } else {
      metaItems.push(<span key={`p-${p.port}`} className="port-plain mono">:{p.port}</span>)
    }
  }
  if (c.status === 'running' && c.started) {
    metaItems.push(<span key="up" className="num">{t('upFor', { time: fmtDuration(Date.now() - c.started, locale) })}</span>)
  } else if (c.finished) {
    metaItems.push(<span key="fin" className="num">{t('stoppedAgo', { time: fmtDuration(Date.now() - c.finished, locale) })}</span>)
  } else if (!abnormal) {
    metaItems.push(<span key="st">{c.state.text}</span>)
  }

  return (
    <div
      className={`c-row${selected ? ' selected' : ''}`}
      role="button"
      tabIndex={0}
      onClick={() => onSelect(c.id)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(c.id) } }}
    >
      <span className="dot" data-tone={c.state.tone} />
      <div className="c-main">
        <div className="c-top">
          <span className="c-name">{c.title}</span>
          {abnormal && <span className="state-tag" data-tone={c.state.tone}>{c.state.text}</span>}
          <span className="c-img mono">{c.image}</span>
        </div>
        <div className="c-meta">
          {metaItems.map((node, i) => (
            <span key={node.key ?? i} className="c-meta-item">
              {i > 0 && <span className="c-sep">·</span>}
              {node}
            </span>
          ))}
        </div>
      </div>

      <div className="c-right">
        {used && (
          <div className="c-metrics num mono">
            <span className="m-cpu">{used.cpu.toFixed(1)}%</span>
            <span className="m-mem">{fmtSize(used.memory)}</span>
          </div>
        )}
        <div className="c-acts" onClick={(e) => e.stopPropagation()}>
          {c.status === 'paused' ? (
            <Tip label={t('resume')}>
              <button type="button" className="ui-icon-btn" disabled={busy} onClick={() => onRunAction({ action: 'unpause', id: c.id }, c.id)} aria-label={t('resume')}>
                <Icon icon={PlayIcon} size={13.5} />
              </button>
            </Tip>
          ) : isActive ? (
            <>
              <Tip label={t('restart')}>
                <button type="button" className="ui-icon-btn" disabled={busy} onClick={() => onRunAction({ action: 'restart', id: c.id }, c.id)} aria-label={t('restart')}>
                  <Icon icon={ArrowReloadHorizontalIcon} size={13.5} />
                </button>
              </Tip>
              <Tip label={t('stop')}>
                <button
                  type="button"
                  className="ui-icon-btn danger"
                  disabled={busy}
                  aria-label={t('stop')}
                  onClick={() => onConfirm({ title: t('confirmStopTitle', { name: c.title }), body: t('confirmStopBody'), okLabel: t('stop'), onOk: () => onRunAction({ action: 'stop', id: c.id }, c.id) })}
                >
                  <Icon icon={StopIcon} size={13.5} />
                </button>
              </Tip>
            </>
          ) : (
            <Tip label={t('start')}>
              <button type="button" className="ui-icon-btn" disabled={busy} onClick={() => onRunAction({ action: 'start', id: c.id }, c.id)} aria-label={t('start')}>
                <Icon icon={PlayIcon} size={13.5} />
              </button>
            </Tip>
          )}
          <Tip label={t('logs')}>
            <button type="button" className="ui-icon-btn" onClick={() => onSelect(c.id, 'logs')} aria-label={t('logs')}>
              <Icon icon={ComputerTerminal01Icon} size={13.5} />
            </button>
          </Tip>
        </div>
      </div>
    </div>
  )
}

function InspectorPane({ c, all, used, hist, inspTab, busy, busyIds, locale, t, onSelect, onClose, onRunAction, onConfirm, onCopy, logProps }) {
  const isActive = c.status === 'running' || c.status === 'restarting'
  const isStopped = !isActive && c.status !== 'paused'
  const siblings = useMemo(() => (c.project ? all.filter((one) => one.project === c.project) : []), [all, c.project])
  const webPort = (c.ports || []).find((p) => p.web)

  const tabOptions = [
    { value: 'logs', label: t('tabLogs') },
    { value: 'overview', label: t('tabOverview') },
    ...(siblings.length > 1 ? [{ value: 'stack', label: t('tabStack'), count: siblings.length }] : []),
  ]

  return (
    <aside className="inspector">
      <div className="insp-top">
        <Tip label={t('back')}>
          <button type="button" className="ui-icon-btn insp-back" onClick={onClose} aria-label={t('back')}>
            <Icon icon={ArrowLeft01Icon} size={14} />
          </button>
        </Tip>
        <span className="dot" data-tone={c.state.tone} />
        <span className="insp-title">{c.title}</span>
        <span className="state-tag" data-tone={c.state.tone}>{c.state.text}</span>
        <span className="insp-spacer" />

        <div className="insp-cluster">
          {c.status === 'paused' ? (
            <Tip label={t('resume')}>
              <button type="button" className="ui-icon-btn" disabled={busy} onClick={() => onRunAction({ action: 'unpause', id: c.id }, c.id)} aria-label={t('resume')}>
                <Icon icon={PlayIcon} size={14} />
              </button>
            </Tip>
          ) : isActive ? (
            <>
              <Tip label={t('restart')}>
                <button type="button" className="ui-icon-btn" disabled={busy} onClick={() => onRunAction({ action: 'restart', id: c.id }, c.id)} aria-label={t('restart')}>
                  <Icon icon={ArrowReloadHorizontalIcon} size={14} />
                </button>
              </Tip>
              <Tip label={t('stop')}>
                <button
                  type="button"
                  className="ui-icon-btn danger"
                  disabled={busy}
                  aria-label={t('stop')}
                  onClick={() => onConfirm({ title: t('confirmStopTitle', { name: c.title }), body: t('confirmStopBody'), okLabel: t('stop'), onOk: () => onRunAction({ action: 'stop', id: c.id }, c.id) })}
                >
                  <Icon icon={StopIcon} size={14} />
                </button>
              </Tip>
            </>
          ) : (
            <Tip label={t('start')}>
              <button type="button" className="ui-icon-btn" disabled={busy} onClick={() => onRunAction({ action: 'start', id: c.id }, c.id)} aria-label={t('start')}>
                <Icon icon={PlayIcon} size={14} />
              </button>
            </Tip>
          )}
          {c.status === 'running' && webPort && (
            <Tip label={t('openPort', { port: webPort.port })}>
              <button type="button" className="ui-icon-btn" onClick={() => hostBridge().postMessage({ type: 'openPort', id: c.id, port: webPort.port })} aria-label={t('openPort', { port: webPort.port })}>
                <Icon icon={LinkSquare02Icon} size={14} />
              </button>
            </Tip>
          )}
          <Tip label={isStopped ? t('remove') : t('stopFirst')}>
            <button
              type="button"
              className="ui-icon-btn danger"
              disabled={busy || !isStopped}
              aria-label={t('remove')}
              onClick={() => onConfirm({ title: t('confirmRemoveTitle', { name: c.title }), body: t('confirmRemoveBody'), okLabel: t('remove'), onOk: () => onRunAction({ action: 'rm', id: c.id }, c.id) })}
            >
              <Icon icon={Delete02Icon} size={14} />
            </button>
          </Tip>
          <span className="insp-divider insp-close" />
          <Tip label={t('close')}>
            <button type="button" className="ui-icon-btn insp-close" onClick={onClose} aria-label={t('close')}>
              <Icon icon={Cancel01Icon} size={14} />
            </button>
          </Tip>
        </div>
      </div>

      <div className="insp-subbar">
        <Segmented value={inspTab} onChange={(next) => onSelect(c.id, next)} options={tabOptions} ariaLabel={c.title} />
        <span className="insp-img mono">{c.image}</span>
      </div>

      <div className="insp-body">
        {inspTab === 'logs' ? (
          <LogConsole {...logProps} t={t} onCopy={onCopy} />
        ) : inspTab === 'overview' ? (
          <InspectorOverview c={c} used={used} hist={hist} locale={locale} t={t} onCopy={onCopy} />
        ) : (
          <InspectorStack c={c} siblings={siblings} busy={busyIds.has(`proj:${c.project}`)} t={t} onSelect={onSelect} onRunAction={onRunAction} onConfirm={onConfirm} />
        )}
      </div>
    </aside>
  )
}

function LogConsole({ lines, meta, filter, onFilter, times, onTimes, wrap, onWrap, following, onFollowing, unseen, onResetUnseen, onClear, onReconnect, t, onCopy }) {
  const scrollRef = useRef(null)
  const word = filter.trim().toLowerCase()
  const visibleLines = useMemo(() => (word ? lines.filter((l) => l.plain.includes(word)) : lines), [lines, word])

  useEffect(() => {
    const el = scrollRef.current
    if (el && following) el.scrollTop = el.scrollHeight
  }, [visibleLines.length, following])

  const emptyText = meta.error
    ? ''
    : !meta.read && lines.length === 0
      ? t('readingLog')
      : lines.length === 0
        ? t('noLog')
        : visibleLines.length === 0 && word
          ? t('noLogMatch')
          : ''

  return (
    <>
      <div className="log-bar">
        <div className="search-wrap">
          <Icon icon={Search01Icon} size={13} className="search-ic" />
          <input className="ui-input" type="search" value={filter} placeholder={t('filterLogs')} onChange={(e) => onFilter(e.target.value)} />
        </div>
        <button type="button" className="log-toggle" aria-pressed={times} onClick={onTimes}>{t('times')}</button>
        <button type="button" className="log-toggle" aria-pressed={wrap} onClick={onWrap}>{t('wrap')}</button>
        <Tip label={t('copyLogs')}>
          <button
            type="button"
            className="ui-icon-btn"
            aria-label={t('copyLogs')}
            onClick={() => onCopy(visibleLines.map((l) => (times && l.at ? `${l.at} ${plain(l.text)}` : plain(l.text))).join('\n'))}
          >
            <Icon icon={Copy01Icon} size={13.5} />
          </button>
        </Tip>
        <Tip label={t('clear')}>
          <button type="button" className="ui-icon-btn" onClick={onClear} aria-label={t('clear')}>
            <Icon icon={Delete02Icon} size={13.5} />
          </button>
        </Tip>
      </div>

      <div className="log-wrap-box">
        <div
          ref={scrollRef}
          className={`log-scroll${wrap ? ' wrap' : ''}${times ? ' times' : ''}`}
          role="log"
          tabIndex={0}
          onScroll={(e) => {
            const box = e.currentTarget
            const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 28
            onFollowing(atEnd)
            if (atEnd) onResetUnseen()
          }}
        >
          {visibleLines.map((line) => (
            <div key={line.key} className={`log-line${line.level ? ` ${line.level}` : ''}`}>
              <time>{line.timeLabel}</time>
              <span>
                {line.spans.map((seg, i) =>
                  !seg.fg && !seg.bg && !seg.bold && !seg.dim && !seg.italic && !seg.underline ? (
                    seg.text
                  ) : (
                    <span
                      key={i}
                      style={{
                        color: seg.fg ? inkOf(seg.fg) : undefined,
                        background: seg.bg ? groundOf(seg.bg) : undefined,
                        fontWeight: seg.bold ? 600 : undefined,
                        opacity: seg.dim ? 0.7 : undefined,
                        fontStyle: seg.italic ? 'italic' : undefined,
                        textDecoration: seg.underline ? 'underline' : undefined,
                      }}
                    >
                      {seg.text}
                    </span>
                  ),
                )}
              </span>
            </div>
          ))}
        </div>
        {emptyText && <p className="log-empty">{emptyText}</p>}
        {!following && visibleLines.length > 0 && (
          <button
            type="button"
            className="ui-btn sm log-down"
            onClick={() => {
              onFollowing(true)
              onResetUnseen()
              if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
            }}
          >
            {unseen > 0 ? t('downNew', { count: unseen }) : t('down')}
          </button>
        )}
      </div>

      {(meta.ended || meta.error) && (
        <div className={`log-foot${meta.error ? ' failed' : ''}`}>
          <span>{meta.error || t('logEnded')}</span>
          <button type="button" className="ui-btn sm" onClick={onReconnect}>{t('reconnect')}</button>
        </div>
      )}
    </>
  )
}

function InspectorOverview({ c, used, hist, locale, t, onCopy }) {
  const memPct = used?.limit ? Math.min(100, Math.round((used.memory / used.limit) * 100)) : 0
  const kvRow = (label, value, { mono = false, copy = '' } = {}) => (
    <div key={label} className="kv-row">
      <span className="kv-key">{label}</span>
      <span className={`kv-val${mono ? ' mono' : ''}`}>
        {copy && (
          <Tip label={t('copy')}>
            <button type="button" className="ui-icon-btn copy-hover" onClick={() => onCopy(copy)} aria-label={t('copy')}>
              <Icon icon={Copy01Icon} size={12.5} />
            </button>
          </Tip>
        )}
        <span>{value}</span>
      </span>
    </div>
  )

  return (
    <div className="insp-scroll">
      {used && (
        <section className="prop-sec">
          <div className="prop-heading">{t('telemetry')}</div>
          <div className="tel-pair">
            <div className="tel-col">
              <div className="tel-top">
                <span>{t('cpu')}</span>
                <strong className="num mono">{used.cpu.toFixed(1)}%</strong>
              </div>
              {hist?.cpu.length >= 2 ? (
                <Sparkline values={hist.cpu} colorVar="--accent" />
              ) : (
                <div className="hair-track"><span className="hair-fill cpu" style={{ width: `${Math.min(100, used.cpu)}%` }} /></div>
              )}
            </div>
            <div className="tel-col">
              <div className="tel-top">
                <span>{t('memory')}</span>
                <strong className="num mono">{fmtSize(used.memory)}</strong>
              </div>
              {hist?.mem.length >= 2 ? (
                <Sparkline values={hist.mem} colorVar="--agent-teal" />
              ) : (
                <div className="hair-track"><span className="hair-fill mem" style={{ width: `${memPct}%` }} /></div>
              )}
            </div>
          </div>
          <div className="io-line num">
            <span>{t('network')}<strong className="mono">{used.net || '—'}</strong></span>
            <span>{t('diskIo')}<strong className="mono">{used.disk || '—'}</strong></span>
          </div>
        </section>
      )}

      <section className="prop-sec">
        <div className="prop-heading">{t('details')}</div>
        <div className="kv-list">
          {kvRow(t('fullName'), c.name, { mono: true, copy: c.name })}
          {kvRow(t('containerId'), c.shortId, { mono: true, copy: c.id })}
          {kvRow(t('image'), c.image, { mono: true })}
          {c.project && kvRow(t('project'), c.service ? `${c.project} / ${c.service}` : c.project)}
          {c.folder && kvRow(t('folder'), c.folder, { mono: true, copy: c.folder })}
          {c.started && kvRow(t('startedAt'), fmtDateTime(c.started, locale))}
          {c.status !== 'running' && c.finished && kvRow(t('finishedAt'), fmtDateTime(c.finished, locale))}
          {c.restarts > 0 && kvRow(t('restarts'), String(c.restarts))}
        </div>
      </section>

      {((c.ports && c.ports.length > 0) || (c.insidePorts && c.insidePorts.length > 0)) && (
        <section className="prop-sec">
          <div className="prop-heading">{t('ports')}</div>
          <div className="kv-list">
            {(c.ports || []).map((p) => (
              <div key={p.port} className="kv-row">
                <span className="kv-key mono">{p.port} → {p.to}</span>
                {p.web && c.status === 'running' ? (
                  <button type="button" className="port-link mono" onClick={() => hostBridge().postMessage({ type: 'openPort', id: c.id, port: p.port })}>
                    <span>localhost:{p.port}</span>
                    <Icon icon={LinkSquare02Icon} size={11} />
                  </button>
                ) : (
                  <span className="port-plain mono">:{p.port}</span>
                )}
              </div>
            ))}
            {(c.insidePorts || []).map((p) => (
              <div key={`in-${p}`} className="kv-row">
                <span className="kv-key mono">{t('insideOnly', { port: p })}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {c.mounts && c.mounts.length > 0 && (
        <section className="prop-sec">
          <div className="prop-heading">{t('mounts')}</div>
          {c.mounts.map((m, i) => (
            <div key={i} className="mount-row">
              <div className="mount-dest mono">
                <span>{m.destination}</span>
                <span className="mount-kind">{m.type}</span>
              </div>
              <div className="mount-src mono">{m.type === 'volume' ? m.name || m.source : m.source}</div>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}

function InspectorStack({ c, siblings, busy, t, onSelect, onRunAction, onConfirm }) {
  const running = siblings.filter((one) => one.status === 'running').length
  return (
    <div className="insp-scroll">
      <section className="prop-sec">
        <div className="prop-heading">
          <span>{c.project} · {t('stackSummary', { running, count: siblings.length })}</span>
          <div className="insp-cluster">
            <Tip label={t('startAll')}>
              <button type="button" className="ui-icon-btn" disabled={busy || running === siblings.length} onClick={() => onRunAction({ action: 'all-start', project: c.project }, `proj:${c.project}`)}>
                <Icon icon={PlayIcon} size={13.5} />
              </button>
            </Tip>
            <Tip label={t('restartAll')}>
              <button type="button" className="ui-icon-btn" disabled={busy} onClick={() => onRunAction({ action: 'all-restart', project: c.project }, `proj:${c.project}`)}>
                <Icon icon={ArrowReloadHorizontalIcon} size={13.5} />
              </button>
            </Tip>
            <Tip label={t('stopAll')}>
              <button
                type="button"
                className="ui-icon-btn danger"
                disabled={busy || running === 0}
                onClick={() => onConfirm({ title: t('confirmStopAllTitle', { name: c.project }), body: t('confirmStopAllBody', { count: siblings.length }), okLabel: t('stopAll'), onOk: () => onRunAction({ action: 'all-stop', project: c.project }, `proj:${c.project}`) })}
              >
                <Icon icon={StopIcon} size={13.5} />
              </button>
            </Tip>
          </div>
        </div>
        {siblings.map((sib) => (
          <div key={sib.id} className={`c-row${sib.id === c.id ? ' selected' : ''}`} onClick={() => onSelect(sib.id)}>
            <span className="dot" data-tone={sib.state.tone} />
            <div className="c-main">
              <div className="c-top">
                <span className="c-name">{sib.title}</span>
                <span className="c-img mono">{sib.image}</span>
              </div>
            </div>
            <span className="state-tag" data-tone={sib.state.tone}>{sib.state.text}</span>
          </div>
        ))}
      </section>
    </div>
  )
}

function ImagesView({ storage, search, onSearch, filter, onFilter, syncing, busyIds, locale, t, onRefresh, onJumpContainer, onRunAction, onConfirm }) {
  const images = storage?.images || []
  const q = search.trim().toLowerCase()
  const filtered = images.filter((img) => {
    if (filter === 'inUse' && img.users.length === 0) return false
    if (filter === 'unused' && img.users.length > 0) return false
    if (filter === 'untagged' && !img.dangling) return false
    return !q || `${img.name} ${img.shortId}`.toLowerCase().includes(q)
  })
  const totalBytes = filtered.reduce((a, b) => a + (b.size || 0), 0)
  const maxBytes = Math.max(1, ...images.map((i) => i.size || 0))

  return (
    <>
      <div className="toolbar">
        <div className="search-wrap">
          <Icon icon={Search01Icon} size={13.5} className="search-ic" />
          <input className="ui-input" type="search" value={search} placeholder={t('searchImages')} onChange={(e) => onSearch(e.target.value)} />
        </div>
        <Segmented
          value={filter}
          onChange={onFilter}
          ariaLabel={t('images')}
          options={[
            { value: 'all', label: t('all') },
            { value: 'inUse', label: t('inUse') },
            { value: 'unused', label: t('unused') },
            { value: 'untagged', label: t('untagged') },
          ]}
        />
        <div className="toolbar-spacer" />
        <span className="toolbar-meta num mono">{filtered.length} · {fmtSize(totalBytes)}</span>
        <Tip label={t('refresh')}>
          <button type="button" className={`ui-icon-btn${syncing ? ' spinning' : ''}`} onClick={onRefresh} aria-label={t('refresh')}>
            <Icon icon={ArrowReloadHorizontalIcon} size={14} />
          </button>
        </Tip>
      </div>

      <div className="table-scroll">
        {!storage ? (
          <div className="empty-box"><strong>{t('loading')}</strong></div>
        ) : filtered.length === 0 ? (
          <div className="empty-box"><strong>{t('noImages')}</strong></div>
        ) : (
          <table className="native-table">
            <thead>
              <tr>
                <th>{t('colImage')}</th>
                <th className="right size-col">{t('colSize')}</th>
                <th>{t('colCreated')}</th>
                <th>{t('colUsedBy')}</th>
                <th className="right" />
              </tr>
            </thead>
            <tbody>
              {filtered.map((img) => {
                const display = img.name || t('untagged')
                const pct = Math.max(4, Math.round((img.size / maxBytes) * 100))
                return (
                  <tr key={img.rowId}>
                    <td>
                      <div className="img-main">
                        <span className="img-repo">{img.repo || t('untagged')}</span>
                        {img.tag && <span className="img-tag mono">:{img.tag}</span>}
                      </div>
                      <div className="img-sha mono">{img.shortId}</div>
                    </td>
                    <td className="right size-col">
                      <div className="size-cell num mono">
                        <div className="size-bar"><span style={{ width: `${pct}%` }} /></div>
                        <span>{fmtSize(img.size)}</span>
                      </div>
                    </td>
                    <td className="num toolbar-meta">{img.created ? t('ago', { time: fmtDuration(Date.now() - img.created, locale) }) : '—'}</td>
                    <td>
                      {img.users.length > 0 ? (
                        <div className="user-links">
                          {img.users.slice(0, 3).map((u) => (
                            <button key={u.id} type="button" className="user-link" onClick={() => onJumpContainer(u.id)}>{u.title}</button>
                          ))}
                        </div>
                      ) : (
                        <span className="toolbar-meta">—</span>
                      )}
                    </td>
                    <td className="right">
                      <Tip label={img.users.length > 0 ? t('inUse') : t('remove')}>
                        <button
                          type="button"
                          className="ui-icon-btn danger"
                          disabled={busyIds.has(img.rowId) || img.users.length > 0}
                          aria-label={t('remove')}
                          onClick={() => onConfirm({ title: t('confirmImageTitle', { name: display }), body: t('confirmImageBody'), okLabel: t('remove'), onOk: () => onRunAction({ action: 'remove-image', row: img.rowId }, img.rowId) })}
                        >
                          <Icon icon={Delete02Icon} size={14} />
                        </button>
                      </Tip>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}

function VolumesView({ storage, search, onSearch, filter, onFilter, syncing, busyIds, t, onRefresh, onJumpContainer, onRunAction, onConfirm }) {
  const volumes = storage?.volumes || []
  const q = search.trim().toLowerCase()
  const filtered = volumes.filter((v) => {
    if (filter === 'inUse' && v.users.length === 0) return false
    if (filter === 'unused' && v.users.length > 0) return false
    return !q || `${v.name} ${v.driver}`.toLowerCase().includes(q)
  })

  return (
    <>
      <div className="toolbar">
        <div className="search-wrap">
          <Icon icon={Search01Icon} size={13.5} className="search-ic" />
          <input className="ui-input" type="search" value={search} placeholder={t('searchVolumes')} onChange={(e) => onSearch(e.target.value)} />
        </div>
        <Segmented
          value={filter}
          onChange={onFilter}
          ariaLabel={t('volumes')}
          options={[
            { value: 'all', label: t('all') },
            { value: 'inUse', label: t('inUse') },
            { value: 'unused', label: t('unused') },
          ]}
        />
        <div className="toolbar-spacer" />
        <span className="toolbar-meta num">{filtered.length}</span>
        <Tip label={t('refresh')}>
          <button type="button" className={`ui-icon-btn${syncing ? ' spinning' : ''}`} onClick={onRefresh} aria-label={t('refresh')}>
            <Icon icon={ArrowReloadHorizontalIcon} size={14} />
          </button>
        </Tip>
      </div>

      <div className="table-scroll">
        {!storage ? (
          <div className="empty-box"><strong>{t('loading')}</strong></div>
        ) : filtered.length === 0 ? (
          <div className="empty-box"><strong>{t('noVolumes')}</strong></div>
        ) : (
          <table className="native-table">
            <thead>
              <tr>
                <th>{t('colVolume')}</th>
                <th>{t('colDriver')}</th>
                <th>{t('colUsedBy')}</th>
                <th className="right" />
              </tr>
            </thead>
            <tbody>
              {filtered.map((v) => (
                <tr key={v.name}>
                  <td className="mono">{v.name}</td>
                  <td className="toolbar-meta">{v.driver}</td>
                  <td>
                    {v.users.length > 0 ? (
                      <div className="user-links">
                        {v.users.slice(0, 3).map((u) => (
                          <button key={u.id} type="button" className="user-link" onClick={() => onJumpContainer(u.id)}>{u.title}</button>
                        ))}
                      </div>
                    ) : (
                      <span className="toolbar-meta">—</span>
                    )}
                  </td>
                  <td className="right">
                    <Tip label={v.users.length > 0 ? t('inUse') : t('remove')}>
                      <button
                        type="button"
                        className="ui-icon-btn danger"
                        disabled={busyIds.has(`vol:${v.name}`) || v.users.length > 0}
                        aria-label={t('remove')}
                        onClick={() => onConfirm({ title: t('confirmVolumeTitle', { name: v.name }), body: t('confirmVolumeBody'), okLabel: t('remove'), onOk: () => onRunAction({ action: 'remove-volume', row: v.name }, `vol:${v.name}`) })}
                      >
                        <Icon icon={Delete02Icon} size={14} />
                      </button>
                    </Tip>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}

function StorageView({ df, storage, containers, syncing, busyIds, t, onRefresh, onRunAction, onConfirm }) {
  const partsDf = [
    { key: 'images', label: t('images'), ...(df?.images ?? { size: 0, reclaimable: 0, count: 0 }) },
    { key: 'containers', label: t('containers'), ...(df?.containers ?? { size: 0, reclaimable: 0, count: 0 }) },
    { key: 'volumes', label: t('volumes'), ...(df?.volumes ?? { size: 0, reclaimable: 0, count: 0 }) },
    { key: 'cache', label: t('buildCache'), ...(df?.cache ?? { size: 0, reclaimable: 0, count: 0 }) },
  ]
  const total = partsDf.reduce((a, b) => a + b.size, 0)
  const reclaim = partsDf.reduce((a, b) => a + b.reclaimable, 0)
  const danglingCount = storage?.danglingCount ?? 0
  const stoppedCount = storage?.stoppedCount ?? containers.filter((c) => ['exited', 'created', 'dead'].includes(c.status)).length

  const cleanupRows = [
    {
      key: 'clean-images',
      title: `${t('cleanDangling')}${danglingCount ? ` (${danglingCount})` : ''}`,
      desc: t('cleanDanglingDesc'),
      disabled: Boolean(storage) && danglingCount === 0,
      confirmTitle: t('confirmDanglingTitle'),
      confirmBody: t('confirmDanglingBody'),
      action: 'clean-images',
    },
    {
      key: 'clean-containers',
      title: `${t('cleanStopped')}${stoppedCount ? ` (${stoppedCount})` : ''}`,
      desc: t('cleanStoppedDesc', { count: stoppedCount }),
      disabled: stoppedCount === 0,
      confirmTitle: t('confirmStoppedTitle', { count: stoppedCount }),
      confirmBody: t('confirmStoppedBody'),
      action: 'clean-containers',
    },
    {
      key: 'clean-cache',
      title: t('cleanCache'),
      desc: t('cleanCacheDesc'),
      disabled: false,
      confirmTitle: t('confirmCacheTitle'),
      confirmBody: t('confirmCacheBody'),
      action: 'clean-cache',
    },
  ]

  return (
    <>
      <div className="toolbar">
        <span className="toolbar-meta">{t('totalDisk')}</span>
        <div className="toolbar-spacer" />
        <Tip label={t('refresh')}>
          <button type="button" className={`ui-icon-btn${syncing ? ' spinning' : ''}`} onClick={onRefresh} aria-label={t('refresh')}>
            <Icon icon={ArrowReloadHorizontalIcon} size={14} />
          </button>
        </Tip>
      </div>

      <div className="storage-wrap">
        <section className="storage-hero">
          <div className="storage-top">
            <div className="storage-total num">{df ? fmtSize(total) : t('calculating')}</div>
            {reclaim > 0 && <span className="storage-reclaim num">{t('reclaimable', { size: fmtSize(reclaim) })}</span>}
          </div>

          <div className="disk-bar">
            {total > 0 &&
              partsDf.filter((p) => p.size > 0).map((p) => (
                <Tip key={p.key} label={`${p.label}: ${fmtSize(p.size)}`}>
                  <span className={`disk-seg ${p.key}`} style={{ width: `${((p.size / total) * 100).toFixed(2)}%` }} />
                </Tip>
              ))}
          </div>

          <div className="disk-breakdown">
            {partsDf.map((p) => (
              <div key={p.key} className="disk-item">
                <div className="disk-item-head">
                  <span className={`swatch ${p.key}`} />
                  <span>{p.label}</span>
                </div>
                <strong className="num mono">{df ? fmtSize(p.size) : '—'}</strong>
                <small className="num">{!df ? t('calculating') : p.reclaimable > 0 ? t('reclaimable', { size: fmtSize(p.reclaimable) }) : String(p.count)}</small>
              </div>
            ))}
          </div>
        </section>

        <section className="settings-group">
          <h3 className="settings-group-title">{t('cleanupTitle')}</h3>
          {cleanupRows.map((row) => (
            <div key={row.key} className="settings-row">
              <div className="settings-row-text">
                <strong>{row.title}</strong>
                <span>{row.desc}</span>
              </div>
              <button
                type="button"
                className="ui-btn sm subtle-danger"
                disabled={row.disabled || busyIds.has(row.key)}
                onClick={() => onConfirm({ title: row.confirmTitle, body: row.confirmBody, okLabel: t('confirm'), onOk: () => onRunAction({ action: row.action }, row.key) })}
              >
                <Icon icon={CleanIcon} size={13} />
                <span>{t('runClean')}</span>
              </button>
            </div>
          ))}
        </section>
      </div>
    </>
  )
}

createRoot(document.getElementById('root')).render(<App />)
