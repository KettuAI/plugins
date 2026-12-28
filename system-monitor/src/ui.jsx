import { useState } from 'react'
import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Menu } from '@base-ui/react/menu'
import { Tabs } from '@base-ui/react/tabs'
import { Tooltip } from '@base-ui/react/tooltip'
import { HugeiconsIcon } from '@hugeicons/react'

/** HugeIcons wrapper matching Kettu's exact optical weight (strokeWidth 1.65). */
export function Icon({ icon, size = 15, strokeWidth = 1.65, className = '' }) {
  return <HugeiconsIcon icon={icon} size={size} strokeWidth={strokeWidth} color="currentColor" className={className} aria-hidden />
}

/** Monochrome Activity Pulse mark for System Monitor. */
export function PulseMark({ className = '' }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M2.5 12.5h4.2l2.3-6.8 4.1 12.8 2.5-6h5.9" />
    </svg>
  )
}

/** Delayed Base UI tooltip with macOS styling. */
export function Tip({ label, side = 'bottom', children }) {
  if (!label) return children
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner side={side} sideOffset={6} className="ui-tip-pos">
          <Tooltip.Popup className="ui-tip">{label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

/** Base UI Tabs styled as a native macOS recessed segmented control with sliding thumb. */
export function Segmented({ value, onChange, options, ariaLabel }) {
  return (
    <Tabs.Root value={value} onValueChange={onChange} className="ui-seg-root">
      <Tabs.List className="ui-seg-list" aria-label={ariaLabel}>
        {options.map((opt) => (
          <Tabs.Tab key={opt.value} value={opt.value} className="ui-seg-tab">
            <span>{opt.label}</span>
            {opt.count !== undefined && <span className="ui-seg-count num">{opt.count}</span>}
          </Tabs.Tab>
        ))}
        <Tabs.Indicator className="ui-seg-thumb" />
      </Tabs.List>
    </Tabs.Root>
  )
}

/** Base UI popover menu for clean desktop overflow actions. */
export function ActionMenu({ trigger, items, align = 'end' }) {
  return (
    <Menu.Root>
      <Menu.Trigger render={trigger} />
      <Menu.Portal>
        <Menu.Positioner align={align} sideOffset={5} className="ui-menu-pos">
          <Menu.Popup className="ui-menu">
            {items.map((item, i) =>
              item.separator ? (
                <Menu.Separator key={`sep-${i}`} className="ui-menu-sep" />
              ) : (
                <Menu.Item
                  key={item.id}
                  disabled={item.disabled}
                  className={`ui-menu-item${item.danger ? ' danger' : ''}`}
                  onClick={item.onSelect}
                >
                  {item.icon && <Icon icon={item.icon} size={14} />}
                  <span>{item.label}</span>
                </Menu.Item>
              ),
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}

/** Base UI AlertDialog for process stop / force-stop confirmations. */
export function ConfirmDialog({ dialog, cancelLabel, onClose }) {
  return (
    <AlertDialog.Root open={Boolean(dialog)} onOpenChange={(open) => { if (!open) onClose() }}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="ui-dialog-backdrop" />
        <AlertDialog.Popup className="ui-dialog">
          <AlertDialog.Title className="ui-dialog-title">{dialog?.title}</AlertDialog.Title>
          <AlertDialog.Description className="ui-dialog-desc">{dialog?.body}</AlertDialog.Description>
          <div className="ui-dialog-actions">
            <AlertDialog.Close className="ui-btn">{cancelLabel}</AlertDialog.Close>
            <button
              type="button"
              className="ui-btn danger"
              onClick={() => {
                const fn = dialog?.onOk
                onClose()
                if (fn) fn()
              }}
            >
              {dialog?.okLabel}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}

/** Crisp SVG telemetry sparkline for per-process inspector. */
export function Sparkline({ values, colorVar }) {
  if (!values || values.length < 2) return null
  const max = Math.max(1, ...values)
  const step = 120 / (values.length - 1)
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(23 - (v / max) * 19).toFixed(1)}`).join(' ')
  return (
    <svg viewBox="0 0 120 26" preserveAspectRatio="none" className="spark" aria-hidden="true">
      <polygon points={`0,26 ${pts} 120,26`} fill={`color-mix(in srgb, var(${colorVar}) 13%, transparent)`} />
      <polyline points={pts} fill="none" stroke={`var(${colorVar})`} strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

const clockFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

/** Native dual-series real-time CPU & Memory history chart with crisp HTML axes and hover crosshair. */
export function HistoryChart({ points, cpuLabel, memLabel }) {
  const [hoverIdx, setHoverIdx] = useState(null)
  const W = 640
  const H = 108
  const padT = 6
  const padB = 4
  const plotH = H - padT - padB

  const count = points.length
  const xAt = (i) => (count <= 1 ? W : (i / (count - 1)) * W)
  const yAt = (v) => padT + plotH - Math.max(0, Math.min(1, v ?? 0)) * plotH

  const memPts = points.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.memory).toFixed(1)}`).join(' ')
  const cpuEntries = points.map((p, i) => (p.cpu === null ? null : { i, x: xAt(i), y: yAt(p.cpu) })).filter(Boolean)
  const cpuPts = cpuEntries.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')

  const hovered = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : null
  const hxPct = hovered && count > 1 ? (hoverIdx / (count - 1)) * 100 : 0

  const handleMove = (e) => {
    if (count < 2) return
    const rect = e.currentTarget.getBoundingClientRect()
    const norm = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    setHoverIdx(Math.round(norm * (count - 1)))
  }

  return (
    <div className="hist-shell">
      <div className="hist-y mono" aria-hidden="true">
        <span>100%</span>
        <span>50%</span>
        <span>0%</span>
      </div>
      <div className="hist-main">
        <div
          className="hist-plot"
          onMouseMove={handleMove}
          onMouseLeave={() => setHoverIdx(null)}
        >
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="hist-svg"
            preserveAspectRatio="none"
            role="img"
            aria-label={`${cpuLabel} & ${memLabel}`}
          >
            {[0, 0.25, 0.5, 0.75, 1].map((tick) => {
              const y = yAt(tick)
              return <line key={tick} x1={0} y1={y} x2={W} y2={y} className={tick === 0 ? 'hist-axis' : 'hist-grid'} />
            })}

            {count >= 2 && (
              <>
                <polygon
                  points={`0,${(padT + plotH).toFixed(1)} ${memPts} ${W},${(padT + plotH).toFixed(1)}`}
                  className="hist-area-mem"
                />
                <polyline points={memPts} className="hist-line-mem" />
              </>
            )}

            {cpuEntries.length >= 2 && (
              <>
                <polygon
                  points={`${cpuEntries[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} ${cpuPts} ${cpuEntries.at(-1).x.toFixed(1)},${(padT + plotH).toFixed(1)}`}
                  className="hist-area-cpu"
                />
                <polyline points={cpuPts} className="hist-line-cpu" />
              </>
            )}
          </svg>

          {hovered && (
            <>
              <span className="hist-cursor-line" style={{ left: `${hxPct}%` }} />
              <span className="hist-marker mem" style={{ left: `${hxPct}%`, top: `${(yAt(hovered.memory) / H) * 100}%` }} />
              {hovered.cpu !== null && (
                <span className="hist-marker cpu" style={{ left: `${hxPct}%`, top: `${(yAt(hovered.cpu) / H) * 100}%` }} />
              )}
              <div className="hist-tip" style={{ left: `${Math.min(82, Math.max(12, hxPct))}%` }}>
                <span className="hist-tip-time mono">{clockFmt.format(new Date(hovered.at))}</span>
                <span className="hist-tip-row">
                  <span className="lg-dot cpu" />
                  <span>{cpuLabel}</span>
                  <strong className="num mono">{hovered.cpu === null ? '—' : `${Math.round(hovered.cpu * 100)}%`}</strong>
                </span>
                <span className="hist-tip-row">
                  <span className="lg-dot mem" />
                  <span>{memLabel}</span>
                  <strong className="num mono">{Math.round(hovered.memory * 100)}%</strong>
                </span>
              </div>
            </>
          )}
        </div>

        {count >= 2 && (
          <div className="hist-x mono" aria-hidden="true">
            <span>{clockFmt.format(new Date(points[0].at))}</span>
            <span>{clockFmt.format(new Date(points[Math.floor(count / 2)].at))}</span>
            <span>{clockFmt.format(new Date(points[count - 1].at))}</span>
          </div>
        )}
      </div>
    </div>
  )
}
