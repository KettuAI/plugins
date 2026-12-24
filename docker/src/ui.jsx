import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Menu } from '@base-ui/react/menu'
import { Tabs } from '@base-ui/react/tabs'
import { Tooltip } from '@base-ui/react/tooltip'
import { HugeiconsIcon } from '@hugeicons/react'

/** HugeIcons wrapper matching Kettu's exact optical weight (strokeWidth 1.65). */
export function Icon({ icon, size = 15, strokeWidth = 1.65, className = '' }) {
  return <HugeiconsIcon icon={icon} size={size} strokeWidth={strokeWidth} color="currentColor" className={className} aria-hidden />
}

/** Official Docker Moby monochrome mark. */
export function DockerMark({ className = '' }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M13.983 11.078h2.119a.186.186 0 00.186-.185V9.006a.186.186 0 00-.186-.186h-2.119a.185.185 0 00-.185.185v1.888c0 .102.083.185.185.185m-2.954-5.43h2.118a.186.186 0 00.186-.186V3.574a.186.186 0 00-.186-.185h-2.118a.185.185 0 00-.185.185v1.888c0 .102.082.185.185.185m0 2.716h2.118a.187.187 0 00.186-.186V6.29a.186.186 0 00-.186-.185h-2.118a.185.185 0 00-.185.185v1.887c0 .102.082.185.185.186m-2.93 0h2.12a.186.186 0 00.184-.186V6.29a.185.185 0 00-.185-.185H8.1a.185.185 0 00-.185.185v1.887c0 .102.083.185.185.186m-2.964 0h2.119a.186.186 0 00.185-.186V6.29a.185.185 0 00-.185-.185H5.136a.186.186 0 00-.186.185v1.887c0 .102.084.185.186.186m5.893 2.715h2.118a.186.186 0 00.186-.185V9.006a.186.186 0 00-.186-.186h-2.118a.185.185 0 00-.185.185v1.888c0 .102.082.185.185.185m-2.93 0h2.12a.185.185 0 00.184-.185V9.006a.185.185 0 00-.184-.186h-2.12a.185.185 0 00-.184.185v1.888c0 .102.083.185.185.185m-2.964 0h2.119a.185.185 0 00.185-.185V9.006a.185.185 0 00-.184-.186h-2.12a.186.186 0 00-.186.186v1.887c0 .102.084.185.186.185m-2.92 0h2.12a.185.185 0 00.184-.185V9.006a.185.185 0 00-.184-.186h-2.12a.185.185 0 00-.184.185v1.888c0 .102.082.185.185.185M23.763 9.89c-.065-.051-.672-.51-1.954-.51-.338.001-.676.03-1.01.087-.248-1.7-1.653-2.53-1.716-2.566l-.344-.199-.226.327c-.284.438-.49.922-.612 1.43-.23.97-.09 1.882.403 2.661-.595.332-1.55.413-1.744.42H.751a.751.751 0 00-.75.748 11.376 11.376 0 00.692 4.062c.545 1.428 1.355 2.48 2.41 3.124 1.18.723 3.1 1.137 5.275 1.137.983.003 1.963-.086 2.93-.266a12.248 12.248 0 003.823-1.389c.98-.567 1.86-1.288 2.61-2.136 1.252-1.418 1.998-2.997 2.553-4.4h.221c1.372 0 2.215-.549 2.68-1.009.309-.293.55-.65.707-1.046l.098-.288Z" />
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

/** Base UI AlertDialog for destructive actions (stop, remove, prune). */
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

/** Crisp SVG telemetry sparkline. */
export function Sparkline({ values, colorVar }) {
  if (!values || values.length < 2) return null
  const max = Math.max(1, ...values)
  const step = 120 / (values.length - 1)
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(23 - (v / max) * 19).toFixed(1)}`).join(' ')
  return (
    <svg viewBox="0 0 120 26" preserveAspectRatio="none" className="spark" aria-hidden="true">
      <polygon points={`0,26 ${pts} 120,26`} fill={`color-mix(in srgb, var(${colorVar}) 12%, transparent)`} />
      <polyline points={pts} fill="none" stroke={`var(${colorVar})`} strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
