// In-app confirmation / text-entry dialogs, styled like the rest of the app (bottom sheets).
// They replace the browser's confirm()/prompt(), which show a foreign "The page at file:// says" box.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { haptic } from './bridge'
import { useBackHandler } from './backstack'
import { useSheetDrag } from './components/useSheetDrag'
import { iconOf, type IconName } from './components/icons'
import { useLang } from './i18n'
import { motionLevel } from './motion'

interface Base {
  title: string
  message?: string
  /** Lines shown under the message, left-aligned (e.g. the files a restore changes). */
  list?: string[]
  /** Replaces the default icon (the bin for danger, warning triangle for warn). */
  icon?: IconName
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  /** Highlights the dialog as a warning card (amber accent + callout surface). */
  warn?: boolean
}
export interface DialogChoice<T extends string = string> {
  value: T
  label: string
  sub?: string
  icon?: IconName
  tone?: 'default' | 'primary' | 'danger'
}
interface ConfirmReq extends Base {
  kind: 'confirm'
  resolve: (ok: boolean) => void
}
interface PromptReq extends Base {
  kind: 'prompt'
  placeholder?: string
  value?: string
  /** When set, the confirm button stays disabled until the text equals this (type-the-name deletes). */
  match?: string
  resolve: (v: string | null) => void
}
interface ChoiceReq extends Base {
  kind: 'choice'
  choices: DialogChoice<string>[]
  resolve: (v: string | null) => void
}
type Req = ConfirmReq | PromptReq | ChoiceReq

let queue: Req[] = []
const subs = new Set<() => void>()
const emit = () => subs.forEach(f => f())
const push = (r: Req) => {
  queue = [...queue, r]
  emit()
}
const pop = () => {
  queue = queue.slice(1)
  emit()
}

export const confirmDialog = (o: Base): Promise<boolean> => new Promise(resolve => push({ kind: 'confirm', ...o, resolve }))
export const promptDialog = (o: Base & { placeholder?: string; value?: string; match?: string }): Promise<string | null> =>
  new Promise(resolve => push({ kind: 'prompt', ...o, resolve }))
export const choiceDialog = <T extends string>(
  o: Omit<Base, 'confirmLabel'> & { choices: DialogChoice<T>[] }
): Promise<T | null> =>
  new Promise(resolve => push({ kind: 'choice', ...o, resolve: resolve as (v: string | null) => void }))

const LEAVE_MS = 240 // motion.css: --motion-base, the length of motion-sink

function Dialog({ req }: { req: Req }) {
  const { t } = useLang()
  const [text, setText] = useState(req.kind === 'prompt' ? req.value || '' : '')
  const [leaving, setLeaving] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const finish = (immediate = false) => {
    // The answer counts at once; with Full motion the dialog then sinks away before it leaves the queue (taps pass
    // through it meanwhile). When dismissed by dragging down, useSheetDrag has already slid it off-screen.
    if (immediate || motionLevel() !== 'full') return pop()
    setLeaving(true)
    window.setTimeout(pop, LEAVE_MS)
  }
  const done = (v: boolean, immediate = false) => {
    if (leaving) return
    haptic()
    if (req.kind === 'confirm') req.resolve(v)
    else if (req.kind === 'prompt') req.resolve(v ? text.trim() : null)
    else req.resolve(null)
    finish(immediate)
  }
  const pick = (v: string) => {
    if (leaving || req.kind !== 'choice') return
    haptic()
    req.resolve(v)
    finish(false)
  }
  const drag = useSheetDrag(() => done(false, true))
  useBackHandler(() => done(false))
  useEffect(() => {
    if (req.kind === 'prompt') setTimeout(() => input.current?.focus(), 250)
  }, [req])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') done(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const ready = req.kind !== 'prompt' || (req.match !== undefined ? text.trim() === req.match : true)
  return (
    <div
      className={`sheet-backdrop dialog-backdrop${req.warn ? ' dialog-warn-backdrop' : ''}${leaving ? ' leaving' : ''}`}
      aria-hidden={leaving || undefined}
      onClick={() => done(false)}
    >
      <div
        className={`sheet dialog${req.warn ? ' dialog-warn' : ''}${leaving ? ' leaving' : ''}`}
        role="alertdialog"
        ref={drag.ref}
        {...drag.bind}
        onClick={e => e.stopPropagation()}
      >
        <div className="sheet-grip" />
        <div className={`dialog-icon${req.warn ? ' warn' : req.danger ? ' danger' : ''}`} aria-hidden="true">
          {iconOf(req.icon ?? (req.warn ? 'warning' : req.danger ? 'trash' : req.kind === 'prompt' ? 'pencil' : 'help'))}
        </div>
        <div className="dialog-title">{req.title}</div>
        {req.message && <div className="dialog-msg">{req.message}</div>}
        {req.list && req.list.length > 0 && (
          <ul className="dialog-list">
            {req.list.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        )}
        {req.kind === 'prompt' && (
          <input
            ref={input}
            className="sheet-input"
            value={text}
            placeholder={req.placeholder}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && ready && done(true)}
          />
        )}
        {req.kind === 'choice' ? (
          <div className="dialog-choices">
            {req.choices.map(c => (
              <button
                key={c.value}
                type="button"
                className={`btn dialog-choice${c.tone === 'danger' ? ' danger-solid' : c.tone === 'primary' ? ' primary' : ''}`}
                onClick={() => pick(c.value)}
              >
                {c.icon && (
                  <span className="dialog-choice-icon" aria-hidden="true">
                    {iconOf(c.icon)}
                  </span>
                )}
                <span className="dialog-choice-body">
                  <span className="dialog-choice-label">{c.label}</span>
                  {c.sub && <span className="dialog-choice-sub">{c.sub}</span>}
                </span>
              </button>
            ))}
            <button type="button" className="btn dialog-choice-cancel" onClick={() => done(false)}>
              {req.cancelLabel || t('common.cancel')}
            </button>
          </div>
        ) : (
          <div className="dialog-actions">
            <button className="btn" onClick={() => done(false)}>
              {req.cancelLabel || t('common.cancel')}
            </button>
            <button className={`btn ${req.danger ? 'danger-solid' : 'primary'}`} disabled={!ready} onClick={() => done(true)}>
              {req.confirmLabel || (req.danger ? t('common.delete') : t('common.ok'))}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

export function DialogHost() {
  const req = useSyncExternalStore(
    cb => (subs.add(cb), () => subs.delete(cb)),
    () => queue[0] ?? null
  )
  useLayoutEffect(() => {
    if (req) {
      document.documentElement.dataset.sheetOpen = '1'
    } else if (!document.querySelector('.sheet-backdrop:not(.leaving), .dialog-backdrop:not(.leaving)')) {
      delete document.documentElement.dataset.sheetOpen
    }
    return () => {
      if (req && !document.querySelector('.sheet-backdrop:not(.leaving), .dialog-backdrop:not(.leaving)')) {
        delete document.documentElement.dataset.sheetOpen
      }
    }
  }, [req])
  return req ? <Dialog key={queue.length + req.title} req={req} /> : null
}

/** True while a confirmation or text-entry dialog is on screen (the after-update What's new sheet waits for it). */
export function useDialogOpen(): boolean {
  return useSyncExternalStore(
    cb => (subs.add(cb), () => subs.delete(cb)),
    () => queue.length > 0
  )
}
