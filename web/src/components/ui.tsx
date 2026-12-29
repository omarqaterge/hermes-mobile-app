// The app's own form controls. Nothing here uses the browser/Android defaults (no <select>, no native
// range or checkbox): every picker, slider and switch is drawn in the app's visual language.
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { haptic } from '../bridge'
import { useBackHandler } from '../backstack'
import { useSheetDrag } from './useSheetDrag'
import { Icon, iconOf, type IconName } from './icons'
import { lessMotion } from '../motion'

// ── grouped settings lists ──────────────────────────────────

export function Section({ title, footer, children }: { title?: string; footer?: ReactNode; children: ReactNode }) {
  // A titled section is a group named by its heading, so it can be found by role and name.
  const id = useId()
  return (
    <section className="set-section" role={title ? 'group' : undefined} aria-labelledby={title ? id : undefined}>
      {title && <h3 className="set-heading" id={id}>{title}</h3>}
      <div className="set-card">{children}</div>
      {footer && <div className="set-foot">{footer}</div>}
    </section>
  )
}

export type Tone = 'gold' | 'blue' | 'green' | 'purple' | 'red' | 'gray' | 'teal'

export function IconChip({ children, tone = 'gray', state = false }: { children: ReactNode; tone?: Tone; state?: boolean }) {
  return (
    <span className={`set-icon tone-${tone}${state ? ' set-icon-state' : ''}`} aria-hidden="true">
      {iconOf(children)}
    </span>
  )
}

/** One row of a Section: icon, title, optional subtitle, and a value / chevron / control on the right. */
export function Row({
  icon,
  tone,
  iconState,
  title,
  sub,
  value,
  onClick,
  chevron,
  trailing,
  danger,
  disabled
}: {
  icon?: ReactNode
  tone?: Tone
  iconState?: boolean
  title: ReactNode
  sub?: ReactNode
  value?: ReactNode
  onClick?: () => void
  chevron?: boolean
  trailing?: ReactNode
  danger?: boolean
  disabled?: boolean
}) {
  const body = (
    <>
      {icon != null && <IconChip tone={danger ? 'red' : tone} state={iconState}>{icon}</IconChip>}
      <span className="set-text">
        <span className={`set-title${danger ? ' danger' : ''}`}>{title}</span>
        {sub != null && <span className="set-sub">{sub}</span>}
      </span>
      {value != null && <span className="set-value">{value}</span>}
      {trailing}
      {chevron && <span className="set-chev"><Icon n="right" /></span>}
    </>
  )
  return onClick ? (
    <button className="set-row" onClick={() => { haptic(); onClick() }} disabled={disabled}>
      {body}
    </button>
  ) : (
    <div className="set-row static">{body}</div>
  )
}

/** What a list is and how to start it, when it is empty: a drawn icon, one or two sentences and at most one button.
 *  Solid, like the content around it (spec 3.20). */
export function EmptyState({ icon, title, text, action, onAction }: { icon: IconName; title: string; text: ReactNode; action?: string; onAction?: () => void }) {
  const id = useId()
  return (
    <div className="empty-state" role="group" aria-labelledby={id}>
      <span className="empty-state-icon" aria-hidden="true"><Icon n={icon} size={26} /></span>
      <div className="empty-state-title" id={id}>{title}</div>
      <div className="empty-state-text">{text}</div>
      {action && onAction && (
        <button className="btn primary empty-state-btn" onClick={() => { haptic(); onAction() }}>
          {action}
        </button>
      )}
    </div>
  )
}

// ── switch ───────────────────────────────────────────────────

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`switch${on ? ' on' : ''}`}
      onClick={e => {
        e.stopPropagation()
        haptic()
        onChange(!on)
      }}
    >
      <span />
    </button>
  )
}

/** A Row whose whole width toggles a switch. */
export function ToggleRow({ icon, tone, title, sub, on, onChange }: { icon?: ReactNode; tone?: Tone; title: ReactNode; sub?: ReactNode; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="set-row" role="presentation" onClick={() => { haptic(); onChange(!on) }}>
      {icon != null && <IconChip tone={tone}>{icon}</IconChip>}
      <span className="set-text">
        <span className="set-title">{title}</span>
        {sub != null && <span className="set-sub">{sub}</span>}
      </span>
      <Toggle on={on} onChange={onChange} label={typeof title === 'string' ? title : 'Toggle'} />
    </div>
  )
}

// ── picker (replaces <select>) ───────────────────────────────

export interface Option {
  value: string
  label: string
  sub?: string
  group?: string
  /** Optional icon in front. */
  icon?: ReactNode
  tone?: Tone
  /** Show a trailing chevron (row opens another sheet or page). */
  chevron?: boolean
  /** Style as a destructive action. */
  danger?: boolean
}

export interface PickerQuickAction {
  value: string
  label: string
  icon: IconName
}

/** Bottom-sheet list with a check on the current choice, or quick-action tiles + rows for action sheets. */
export function PickerSheet({
  title,
  options,
  quickActions,
  value,
  onPick,
  onClose,
  footer
}: {
  title: string
  options: Option[]
  quickActions?: PickerQuickAction[]
  value: string
  onPick: (v: string) => void
  onClose: () => void
  footer?: ReactNode
}) {
  const drag = useSheetDrag(onClose)
  useBackHandler(onClose)
  const groups: Array<[string, Option[]]> = []
  for (const o of options) {
    const g = o.group || ''
    const last = groups[groups.length - 1]
    if (last && last[0] === g) last[1].push(o)
    else groups.push([g, [o]])
  }
  const showCheck = value !== ''
  return (
    <div className="sheet-backdrop picker-backdrop" onClick={onClose}>
      <div className="sheet picker" role="dialog" ref={drag.ref} {...drag.bind} onClick={e => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-title">{title}</div>
        <div className="picker-list">
          {quickActions && quickActions.length > 0 && (
            <div className="menu-actions">
              {quickActions.map(a => (
                <button
                  key={a.value}
                  className="menu-action picker-opt"
                  onClick={() => {
                    haptic()
                    onPick(a.value)
                    onClose()
                  }}
                >
                  <span className="menu-action-icon" aria-hidden="true"><Icon n={a.icon} size={22} /></span>
                  <span className="menu-action-label">{a.label}</span>
                </button>
              ))}
            </div>
          )}
          {groups.map(([g, list]) => (
            <div key={g || '_'}>
              {g && <div className="picker-group">{g}</div>}
              <div className="picker-card">
              {list.map(o => (
                <button
                  key={o.value}
                  className={`picker-opt${o.value === value ? ' on' : ''}${o.danger ? ' danger' : ''}`}
                  aria-pressed={showCheck ? o.value === value : undefined}
                  onClick={() => {
                    haptic()
                    onPick(o.value)
                    onClose()
                  }}
                >
                  {o.icon != null && <IconChip tone={o.tone}>{o.icon}</IconChip>}
                  <span className="set-text">
                    <span className="set-title">{o.label}</span>
                    {o.sub && <span className="set-sub">{o.sub}</span>}
                  </span>
                  {o.chevron ? (
                    <span className="set-chev" aria-hidden="true"><Icon n="right" /></span>
                  ) : showCheck ? (
                    <span className="picker-check">{o.value === value ? <Icon n="check" /> : null}</span>
                  ) : null}
                </button>
              ))}
              </div>
            </div>
          ))}
          {footer}
        </div>
      </div>
    </div>
  )
}

// ── menus (menu.css) ─────────────────────────────────────────
// One look for every menu of a thing (a chat's menu from the header, a chat row's menu in the list, the new-chat menu):
// a bottom sheet with the grip, a header, an optional strip of quick actions, then groups of rows. Spec 3.20.

/** A bottom sheet for a menu: the grip, then its parts. Dismissed like every sheet (tap outside, Back, drag down by the
 *  top strip). Every pop-up menu renders as translucent frosted glass when Glass effects are enabled. */
export function MenuSheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const drag = useSheetDrag(onClose)
  useBackHandler(onClose)
  return (
    <div className="sheet-backdrop menu-backdrop" onClick={onClose}>
      <div className="sheet menu-sheet" role="dialog" aria-label={label} ref={drag.ref} {...drag.bind} onClick={e => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="menu-body">{children}</div>
      </div>
    </div>
  )
}

/** The menu's title (two lines at most), an optional dim line under it, an optional icon button on the right. */
export function MenuHeader({ title, sub, action }: { title: ReactNode; sub?: ReactNode; action?: ReactNode }) {
  return (
    <div className="menu-head">
      <div className="menu-head-text">
        <div className="menu-head-title">{title}</div>
        {sub != null && sub !== '' && <div className="menu-head-sub dim">{sub}</div>}
      </div>
      {action}
    </div>
  )
}

/** A strip of up to four equal buttons, icon above a short label. */
export function MenuActions({ children }: { children: ReactNode }) {
  return <div className="menu-actions">{children}</div>
}

/** One quick action: `label` is what shows under the icon, `name` the accessible name when it says more (it starts with
 *  the label). `count` shows as a small number on the icon; `active` highlights the icon for toggled states (e.g. Pinned). */
export function MenuAction({ icon, label, name, count, active, onClick }: { icon: IconName; label: string; name?: string; count?: number; active?: boolean; onClick: () => void }) {
  return (
    <button className={`menu-action${active ? ' active' : ''}`} aria-label={name} onClick={() => { haptic(); onClick() }}>
      <span className="menu-action-icon">
        <Icon n={icon} size={22} />
        {count ? <span className="menu-action-count" aria-hidden="true">{count}</span> : null}
      </span>
      <span className="menu-action-label">{label}</span>
    </button>
  )
}

/** A group of rows on one card. */
export function MenuGroup({ children }: { children: ReactNode }) {
  return <div className="set-card menu-group">{children}</div>
}

/** One row of a menu: icon, title, an optional line under it, and on the right a chevron (`chevron`: it opens another
 *  sheet), a switch (`on` with `onSwitch`: the whole row is the switch, it flips in place) or nothing. `danger`: red;
 *  `disabled`: dimmed, with the reason as the line under it. The line is the row's description for screen readers, so
 *  its accessible name is the title alone. */
export function MenuRow({
  icon,
  title,
  sub,
  value,
  onClick,
  chevron,
  danger,
  disabled,
  on,
  onSwitch,
  className,
  style
}: {
  icon: IconName | ReactNode
  title: string
  sub?: ReactNode
  value?: ReactNode
  onClick?: () => void
  chevron?: boolean
  danger?: boolean
  disabled?: boolean
  on?: boolean
  onSwitch?: (v: boolean) => void
  className?: string
  style?: CSSProperties
}) {
  const subId = useId()
  const isSwitch = onSwitch != null
  return (
    <button
      className={`menu-row${danger ? ' danger' : ''}${className ? ` ${className}` : ''}`}
      style={style}
      disabled={disabled}
      {...(isSwitch ? { role: 'switch', 'aria-checked': Boolean(on) } : {})}
      aria-describedby={sub != null ? subId : undefined}
      onClick={() => {
        haptic()
        if (isSwitch) onSwitch(!on)
        else onClick?.()
      }}
    >
      <span className="menu-row-icon" aria-hidden="true">
        {typeof icon === 'string' ? <Icon n={icon as IconName} size={20} /> : icon}
      </span>
      <span className="menu-row-text">
        <span className="menu-row-title">{title}</span>
        {sub != null && <span className="menu-row-sub" id={subId}>{sub}</span>}
      </span>
      {value != null && <span className="set-value">{value}</span>}
      {isSwitch && <span className={`switch${on ? ' on' : ''}`} aria-hidden="true"><span /></span>}
      {chevron && <span className="set-chev" aria-hidden="true"><Icon n="right" /></span>}
    </button>
  )
}

/** A note at the end of a menu. */
export function MenuNote({ children }: { children: ReactNode }) {
  return <div className="menu-note dim">{children}</div>
}

/** A Row that shows the current choice and opens a PickerSheet. */
export function SelectRow({ icon, tone, title, options, value, onChange, placeholder, sub, footer }: { icon?: ReactNode; tone?: Tone; title: string; options: Option[]; value: string; onChange: (v: string) => void; placeholder?: string; sub?: string; footer?: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const cur = options.find(o => o.value === value)
  return (
    <>
      <Row icon={icon} tone={tone} title={title} sub={sub ?? cur?.label ?? placeholder ?? '—'} chevron onClick={() => setOpen(true)} />
      {open && <PickerSheet title={title} options={options} value={value} onPick={onChange} onClose={() => setOpen(false)} footer={footer?.(() => setOpen(false))} />}
    </>
  )
}

// ── slider (replaces <input type=range>) ─────────────────────

export function SliderRow({ icon, tone, title, sub, value, min, max, step, format, onChange, onCommit }: { icon?: ReactNode; tone?: Tone; title: string; sub?: string; value: number; min: number; max: number; step: number; format: (v: number) => string; onChange: (v: number) => void; onCommit?: (v: number) => void }) {
  const pct = ((value - min) / (max - min)) * 100
  const commit = onCommit ? (e: { currentTarget: HTMLInputElement }) => onCommit(Number(e.currentTarget.value)) : undefined
  return (
    <div className="set-row slider-row">
      <div className="slider-head">
        {icon != null && <IconChip tone={tone}>{icon}</IconChip>}
        {sub != null ? (
          <span className="set-text">
            <span className="set-title">{title}</span>
            <span className="set-sub">{sub}</span>
          </span>
        ) : (
          <span className="set-title">{title}</span>
        )}
        <span className="set-value strong">{format(value)}</span>
      </div>
      <input
        className="slider"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ ['--pct' as string]: `${pct}%` }}
        aria-label={title}
        aria-valuetext={format(value)}
        onChange={e => onChange(Number(e.target.value))}
        onPointerUp={commit}
        onPointerCancel={commit}
        onTouchEnd={commit}
        onKeyUp={commit}
      />
    </div>
  )
}

// ── segmented choice ─────────────────────────────────────────

export function Segmented<T extends string | number>({ options, value, onChange, className, silent }: { options: Array<{ value: T; label: ReactNode }>; value: T; onChange: (v: T) => void; className?: string; silent?: boolean }) {
  return (
    <div className={className ? `seg ${className}` : 'seg'}>
      {options.map(o => (
        <button key={String(o.value)} className={o.value === value ? 'on' : ''} aria-pressed={o.value === value} onClick={() => { if (!silent) haptic(); onChange(o.value) }}>
          {o.label}
        </button>
      ))}
    </div>
  )
}


// ── motion ──────────────────────────────────────────────────

const COLLAPSE_MS = 180
const COLLAPSE_EASE = 'cubic-bezier(.2,.8,.2,1)'

// No sliding when the motion level is Reduced or Off (Appearance), or the phone asks for reduced motion.
const reducedMotion = lessMotion

/** Slides its children open and closed (height and opacity, Web Animations API). Under reduced motion it mounts and unmounts at once.
 *  A finished close holds height 0 inline until the unmount, so the body never shows at full size for a frame in between. */
export function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open)
  const el = useRef<HTMLDivElement>(null)
  const anim = useRef<Animation | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const first = useRef(true)
  const lastNode = useRef<HTMLDivElement | null>(null)
  if (open && !mounted) setMounted(true)

  useLayoutEffect(() => {
    const node = el.current
    const wasFirst = first.current
    first.current = false
    // A body mounted by this open starts from nothing; one already on screen starts where it is.
    const fresh = node !== lastNode.current
    lastNode.current = node
    const stop = () => {
      window.clearTimeout(timer.current)
      anim.current?.cancel()
      anim.current = null
      if (node) {
        node.style.overflow = ''
        node.style.height = ''
        node.style.opacity = ''
      }
    }
    if (!node || wasFirst || typeof node.animate !== 'function' || reducedMotion()) {
      stop()
      if (!open) setMounted(false)
      return stop
    }
    const from = fresh ? 0 : node.getBoundingClientRect().height
    const fromOp = fresh ? 0 : Number(getComputedStyle(node).opacity) || 0
    stop()
    node.style.overflow = 'hidden'
    const to = open ? node.scrollHeight : 0
    const a = node.animate(
      [{ height: `${from}px`, opacity: fromOp }, { height: `${to}px`, opacity: open ? 1 : 0 }],
      { duration: COLLAPSE_MS, easing: COLLAPSE_EASE }
    )
    anim.current = a
    const done = () => {
      if (anim.current !== a) return
      window.clearTimeout(timer.current)
      anim.current = null
      if (!open) {
        node.style.height = '0px'
        node.style.opacity = '0'
      }
      a.cancel()
      if (open) node.style.overflow = ''
      else setMounted(false)
    }
    a.onfinish = done
    timer.current = window.setTimeout(done, COLLAPSE_MS + 100)
    return () => {
      // A flip during the animation re-runs the effect, which starts from the current height.
      window.clearTimeout(timer.current)
    }
  }, [open])

  if (!mounted) return null
  return (
    <div ref={el} className="collapse">
      {children}
    </div>
  )
}

/** A right-pointing chevron that turns 90 degrees when open. */
export function Chevron({ open }: { open: boolean }) {
  return <Icon n="right" size={14} strokeWidth={2.6} className={`chevron${open ? ' open' : ''}`} />
}
