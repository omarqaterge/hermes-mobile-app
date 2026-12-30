// Shared screen, sheet, and loader chrome decoupled from Screens.tsx and Canvas.tsx so
// main-bundle callers and lazy bundles share one lightweight shell without pulling hub pages.
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useBackHandler } from '../backstack'
import { haptic } from '../bridge'
import type { DocType } from '../canvas'
import { errText } from '../gateway'
import { useLang } from '../i18n'
import { openReport } from '../report-open'
import { closeScreen, setState } from '../store'
import { LOAD_LIMIT_MS, timeLimit, TimeLimitError } from '../timelimit'
import { Icon, type IconName } from './icons'
import { Linked } from './Linked'
import { useOverscrollBounce } from './useOverscrollBounce'
import { useSheetDrag } from './useSheetDrag'

export const TYPE_ICON: Record<DocType, IconName> = {
  markdown: 'note',
  html: 'globe',
  code: 'code',
  text: 'file',
  json: 'json',
  csv: 'table',
  svg: 'image',
  mermaid: 'branch'
}

/** Inside the Library page a part (Canvases, Files, Projects) is a ScreenShell without its own bar: its buttons go into
 *  the Library's top bar (`slot`) and its body is shown as it is. */
export const EmbeddedShell = createContext<{ slot: HTMLElement | null } | null>(null)

export function ScreenShell({
  title,
  actions,
  children,
  onBack,
  className,
  rubberBand = false,
  resetKey
}: {
  title: string
  actions?: ReactNode
  children: ReactNode
  onBack?: () => void
  className?: string
  rubberBand?: boolean
  resetKey?: string | number
}) {
  const { t } = useLang()
  const embedded = useContext(EmbeddedShell)
  const titleId = useId()
  const scrollRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  useOverscrollBounce(scrollRef, innerRef, rubberBand && !embedded, resetKey)
  if (embedded) return <>{embedded.slot && actions ? createPortal(actions, embedded.slot) : null}{children}</>
  // The page is a region named by its title, and the title its level-1 heading: screen readers and the browser checks
  // find the open page by role and name. Neither changes anything on screen.
  return (
    <div className={className ? `screen ${className}` : 'screen'} role="region" aria-labelledby={titleId}>
      <header className="topbar">
        <button className="back-btn" aria-label={t('common.back')} onClick={() => (onBack ? onBack() : closeScreen())}>
          <Icon n="left" size={22} strokeWidth={2.4} />
        </button>
        <div className="title-btn">
          <span className="title" id={titleId} role="heading" aria-level={1}>{title}</span>
        </div>
        {actions}
      </header>
      <div className="screen-body" ref={rubberBand ? scrollRef : undefined}>
        {rubberBand ? <div className="screen-body-inner" ref={innerRef}>{children}</div> : children}
      </div>
    </div>
  )
}

export function Sheet({ title, onClose, children, tall = true }: { title: ReactNode; onClose: () => void; children: ReactNode; tall?: boolean }) {
  const drag = useSheetDrag(onClose)
  useBackHandler(onClose)
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className={`sheet${tall ? ' tall' : ''}`} role="dialog" ref={drag.ref} {...drag.bind} onClick={e => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-title">{title}</div>
        {children}
      </div>
    </div>
  )
}

export function Sheetish({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const drag = useSheetDrag(onClose)
  useBackHandler(onClose)
  return (
    <div className="sheet-backdrop picker-backdrop" onClick={onClose}>
      <div className="sheet picker" role="dialog" ref={drag.ref} {...drag.bind} onClick={e => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-title">{title}</div>
        <div className="picker-list">{children}</div>
      </div>
    </div>
  )
}

/** A small "Report a problem" link under an error message. */
export function ReportLink() {
  const { t } = useLang()
  return (
    <button className="report-link" onClick={openReport}>
      {t('settings.about.reportProblem')}
    </button>
  )
}

/**
 * Loads once per `deps` change; `reload` loads again. A load that takes longer than LOAD_LIMIT_MS ends in an error (so
 * "Loading…" never stays), and its answer still fills the screen if it comes later. Only the latest load counts.
 */
export function useLoader<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const seq = useRef(0)
  const reload = useCallback(() => {
    const n = ++seq.current
    const mine = () => n === seq.current
    setLoading(true)
    setError('')
    const p = load()
    const got = (d: T) => {
      if (!mine()) return
      setData(d)
      setError('')
    }
    const failed = (e: unknown) => mine() && setError(errText(e))
    timeLimit(p, LOAD_LIMIT_MS)
      .then(got, e => {
        failed(e)
        if (e instanceof TimeLimitError) p.then(got, failed) // a late answer still counts
      })
      .finally(() => mine() && setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  useEffect(reload, [reload])
  return { data, error, loading, reload, setData }
}

/** Opens Setup check, like its other links (Back from it goes to the chat). */
function openSetupCheck() {
  haptic()
  setState({ sheet: null, screen: 'setup' })
}

/** A load's error with "Try again", in a notice. */
export function LoadError({ error, onRetry }: { error: string; onRetry?: () => void }) {
  const { t } = useLang()
  // The dashboard didn't answer at all (api.ts): Setup check finds and fixes what stopped it.
  const unreachable = error.startsWith('Hermux unreachable')
  return (
    <div className="notice notice-error load-error">
      <span>
        <Linked text={error} />{' '}
        {unreachable && (
          <>
            <button className="report-link" onClick={openSetupCheck}>
              {t('settings.connection.setupCheck')}
            </button>
            {' · '}
          </>
        )}
        <ReportLink />
      </span>
      {onRetry && (
        <button className="btn" onClick={onRetry}>
          {t('common.tryAgain')}
        </button>
      )}
    </div>
  )
}

/** A list's load state: the error, "Loading…", or when it is empty `emptyState` (an `EmptyState`, ui.tsx) or else the
 *  dim `emptyText`. */
export function Status({
  loading,
  error,
  empty,
  emptyText,
  emptyState,
  onRetry
}: {
  loading: boolean
  error: string
  empty: boolean
  emptyText: string
  emptyState?: ReactNode
  onRetry?: () => void
}) {
  const { t } = useLang()
  if (error) return <LoadError error={error} onRetry={onRetry} />
  if (loading && empty) return <div className="dim pad">{t('common.loading')}</div>
  if (empty && emptyState) return <>{emptyState}</>
  if (empty && emptyText) return <div className="dim pad">{emptyText}</div>
  return null
}
