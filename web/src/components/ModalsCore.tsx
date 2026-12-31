// Main-bundle 1-selector gates and lazy loaders for `dist/lazy/hm-modals.js`:
// BtwSheet, StatsCard, WhatsNewAfterUpdate, StarCard, ReportHost, and all chat Sheets.
// Wave W1 1-selector gate invariants are strictly preserved: 0 hooks / 0 chunk loads while closed.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType } from 'react'
import type { GoalSnapshot } from '@hermes/shared/gateway-contract.generated'
import type { ServerRequest } from '@hermes/shared/json-rpc-channel'
import { useBackHandler } from '../backstack'
import { haptic } from '../bridge'
import { closeBtw, useBtw, type BtwTab } from '../btw'
import { answerRequest, compressChat, errText, rejectRequest } from '../gateway'
import { runLazy } from '../lazy'
import { ensureLazyHost } from '../lazy-host'
import { currentRequest, sheetCanAnswer, sheetShown } from '../needsyou'
import { isPhoneDataText } from '../phone-data-request'
import type { ReleaseNotes } from '../releasenotes'
import { closeReport, useReportOpen } from '../report-open'
import { useStarAsk } from '../starask'
import { statsAvailable, statsUndecided } from '../stats'
import { getState, setState, toast } from '../store'
import { useWhatsNewAfterUpdate } from '../whatsnew'

export { bare, usableInApp } from '../commands'

export type ModalsLoadState = 'idle' | 'loading' | 'ready' | 'error'

export interface ModalsBundle {
  BtwActive: ComponentType<{ session: string; msgs: ReturnType<typeof useBtw>['msgs']; tabs: BtwTab[]; at: number }>
  StatsCardGate: ComponentType
  WhatsNewReady: ComponentType<{ notes: ReleaseNotes[] }>
  StarCardReady: ComponentType
  ReportSheet: ComponentType<{ onClose: () => void }>
  ModelSheet: ComponentType
  CommandsSheet: ComponentType<{ onPick: (cmd: string) => void }>
  GoalSheet: ComponentType<{ goal: GoalSnapshot; onClose: () => void }>
  ContextSheet: ComponentType
  RollbackSheet: ComponentType
  SessionActionsSheet: ComponentType
  StatusSheet: ComponentType
  ChatMenuSheet: ComponentType
  DraftMenuSheet: ComponentType
  RequestSheet: ComponentType<{ req: ServerRequest }>
}

interface ModalsSnap {
  ui: ModalsBundle | null
  state: ModalsLoadState
  attempt: number
}

let mod: ModalsBundle | null = null
let loadState: ModalsLoadState = 'idle'
let loadAttempt = 0
let pending: Promise<void> | null = null
let customLoader: (() => Promise<ModalsBundle>) | null = null
let snap: ModalsSnap = { ui: null, state: 'idle', attempt: 0 }
const subs = new Set<() => void>()
const emit = () => {
  snap = { ui: mod, state: loadState, attempt: loadAttempt }
  subs.forEach(f => f())
}

export function loadModalsUi(): Promise<void> {
  if (mod) {
    if (loadState !== 'ready') {
      loadState = 'ready'
      emit()
    }
    return Promise.resolve()
  }
  if (!pending) {
    loadState = 'loading'
    emit()
    let p: Promise<ModalsBundle>
    if (customLoader) {
      p = customLoader()
    } else if (import.meta.env.DEV || import.meta.env.MODE === 'test') {
      p = import('../modals-entry').then(m => m.default)
    } else {
      ensureLazyHost()
      p = runLazy<ModalsBundle>('hm-modals', '__hmModals')
    }
    pending = p.then(
      b => {
        mod = b
        loadState = 'ready'
        pending = null
        emit()
      },
      err => {
        pending = null
        loadState = 'error'
        loadAttempt++
        emit()
        throw err
      }
    )
  }
  return pending
}

/** Test helper: reset cached bundle/state and optionally override the chunk loader. */
export function resetModalsUiForTest(loader: (() => Promise<ModalsBundle>) | null = null): void {
  mod = null
  loadState = 'idle'
  loadAttempt = 0
  pending = null
  customLoader = loader
  openSheetCount = 0
  emit()
}

function useModalsUi(wanted = true, toastOnError = true): { ui: ModalsBundle | null; state: ModalsLoadState; retry: () => void } {
  const cur = useSyncExternalStore(
    f => {
      subs.add(f)
      return () => subs.delete(f)
    },
    () => snap
  )
  const toastedAttempt = useRef(0)
  useEffect(() => {
    if (wanted && !cur.ui && cur.state === 'idle') void loadModalsUi().catch(() => {})
  }, [wanted, cur.ui, cur.state])
  useEffect(() => {
    if (wanted && toastOnError && cur.state === 'error' && cur.attempt > 0 && toastedAttempt.current !== cur.attempt) {
      toastedAttempt.current = cur.attempt
      toast('Couldn’t load this panel', 'error')
    }
  }, [wanted, toastOnError, cur.state, cur.attempt])
  const retry = () => {
    void loadModalsUi().catch(() => {})
  }
  return { ui: cur.ui, state: cur.state, retry }
}

let openSheetCount = 0

/** Sync `html[data-sheet-open='1']` while a sheet or request overlay is active (matches dialog.tsx). */
export function useSheetOpenSync(open: boolean): void {
  useLayoutEffect(() => {
    if (!open || typeof document === 'undefined') return
    openSheetCount++
    document.documentElement.dataset.sheetOpen = '1'
    return () => {
      openSheetCount = Math.max(0, openSheetCount - 1)
      if (openSheetCount === 0 && !document.querySelector('.dialog-backdrop:not(.leaving)')) {
        delete document.documentElement.dataset.sheetOpen
      }
    }
  }, [open])
}

function closeStoreSheet(): void {
  setState({ sheet: null })
}

function SheetFallback({
  title,
  state,
  onRetry,
  onClose
}: {
  title: string
  state: ModalsLoadState
  onRetry: () => void
  onClose: () => void
}) {
  useSheetOpenSync(true)
  useBackHandler(onClose, true)
  const failed = state === 'error'
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet"
        role={failed ? 'dialog' : 'status'}
        aria-busy={failed ? undefined : true}
        onClick={e => e.stopPropagation()}
      >
        <div className="sheet-grip" />
        <div className="sheet-title">{title}</div>
        {failed ? (
          <>
            <div className="sheet-desc">Couldn’t load this panel.</div>
            <div className="sheet-actions">
              <button type="button" className="btn" onClick={onClose}>
                Close
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  haptic()
                  onRetry()
                }}
              >
                Retry
              </button>
            </div>
          </>
        ) : (
          <div className="sheet-desc dim">Loading…</div>
        )}
      </div>
    </div>
  )
}

function RequestFallback({ req, state, onRetry }: { req: ServerRequest; state: ModalsLoadState; onRetry: () => void }) {
  useSheetOpenSync(true)
  useLayoutEffect(() => sheetShown(req.id), [req.id])
  const p = (req.params ?? {}) as Record<string, unknown>
  const isApproval = req.method === 'approval'
  const isPhoneData =
    isApproval && (p.tool_name === 'phone_data' || isPhoneDataText(p.description) || isPhoneDataText(p.command))
  const failed = state === 'error'
  if (isApproval) {
    const title = isPhoneData ? 'Let Hermux read your phone?' : `Approve ${String(p.tool_name || 'command')}?`
    const desc = !isPhoneData && typeof p.description === 'string' ? p.description : ''
    const cmd = !isPhoneData && typeof p.command === 'string' ? p.command : ''
    return (
      <div className="sheet-backdrop">
        <div className="sheet request-sheet" role="dialog">
          <div className="sheet-grip" />
          <div className="request-sheet-body">
            <div className="sheet-title">{title}</div>
            <div className="sheet-scroll">
              {isPhoneData ? (
                <div className="sheet-desc">
                  {failed ? 'Details couldn’t load. Retry to inspect the request or deny it.' : 'Loading request details…'}
                </div>
              ) : (
                <>
                  {desc ? <div className="sheet-desc">{desc}</div> : null}
                  {cmd ? <pre className="sheet-code">{cmd}</pre> : null}
                  {!desc && !cmd ? <div className="sheet-desc dim">{failed ? 'Full panel couldn’t load.' : 'Loading…'}</div> : null}
                </>
              )}
            </div>
            <div className="sheet-actions approval-actions">
              <div className="approval-row1">
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => {
                    haptic()
                    answerRequest(req, { choice: 'deny' })
                  }}
                >
                  Deny
                </button>
                {!isPhoneData ? (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={e => {
                      if (!sheetCanAnswer(req.id, e.timeStamp)) return
                      haptic()
                      answerRequest(req, { choice: 'once' })
                    }}
                  >
                    Allow once
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => {
                      haptic()
                      onRetry()
                    }}
                  >
                    Retry
                  </button>
                )}
              </div>
              {failed && !isPhoneData ? (
                <div className="approval-row2">
                  <button
                    type="button"
                    className="approval-minor"
                    onClick={() => {
                      haptic()
                      onRetry()
                    }}
                  >
                    Retry full view
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    )
  }
  const title = req.method === 'clarify' ? 'Question from Hermux' : 'Input needed'
  const prompt = String(p.question || p.prompt || p.message || '')
  return (
    <div className="sheet-backdrop">
      <div className="sheet request-sheet" role="dialog">
        <div className="sheet-grip" />
        <div className="request-sheet-body">
          <div className="sheet-title">{title}</div>
          <div className="sheet-scroll">
            {prompt ? <div className="sheet-desc">{prompt}</div> : null}
            <div className="sheet-desc dim">{failed ? 'Couldn’t load the full panel.' : 'Loading…'}</div>
          </div>
          <div className="sheet-actions">
            <button
              type="button"
              className="btn"
              onClick={() => {
                haptic()
                if (req.method === 'clarify') answerRequest(req, { answer: '' })
                else rejectRequest(req)
              }}
            >
              {req.method === 'clarify' ? 'Skip' : 'Cancel'}
            </button>
            {failed ? (
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  haptic()
                  onRetry()
                }}
              >
                Retry
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}

/** Compress older turns (session.compress), shared by App.tsx's CompressHint and ContextSheet. */
export function useCompress(onDone?: () => void): { busy: boolean; run: () => void } {
  const [busy, setBusy] = useState(false)
  const run = () => {
    if (busy) return
    setBusy(true)
    haptic()
    compressChat()
      .then(t => toast(t))
      .catch(e => toast(errText(e), 'error'))
      .finally(() => {
        onDone?.()
        setBusy(false)
      })
  }
  return { busy, run }
}

// ── 1-selector gated root overlays (Wave W1 invariants preserved) ──

export function BtwSheet() {
  const { open, session, msgs, tabs, at } = useBtw()
  if (!open || !session) return null
  return <BtwLazy session={session} msgs={msgs} tabs={tabs} at={at} />
}
function BtwLazy(props: { session: string; msgs: ReturnType<typeof useBtw>['msgs']; tabs: BtwTab[]; at: number }) {
  useSheetOpenSync(true)
  const { ui, state, retry } = useModalsUi()
  return ui ? <ui.BtwActive {...props} /> : <SheetFallback title="Side question" state={state} onRetry={retry} onClose={closeBtw} />
}

export function StatsCard() {
  if (!statsAvailable() || !statsUndecided()) return null
  return <StatsCardLazy />
}
function StatsCardLazy() {
  const { ui } = useModalsUi(true, false)
  return ui ? <ui.StatsCardGate /> : null
}

export function WhatsNewAfterUpdate() {
  const notes = useWhatsNewAfterUpdate()
  if (!notes.length) return null
  return <WhatsNewLazy notes={notes} />
}
function WhatsNewLazy({ notes }: { notes: ReleaseNotes[] }) {
  const { ui } = useModalsUi(true, false)
  return ui ? <ui.WhatsNewReady notes={notes} /> : null
}

export function StarCard() {
  const due = useStarAsk()
  if (!due) return null
  return <StarCardLazy />
}
function StarCardLazy() {
  const { ui } = useModalsUi(true, false)
  return ui ? <ui.StarCardReady /> : null
}

export function ReportHost() {
  const open = useReportOpen()
  if (!open) return null
  return <ReportLazy />
}
function ReportLazy() {
  useSheetOpenSync(true)
  const { ui, state, retry } = useModalsUi()
  return ui ? <ui.ReportSheet onClose={closeReport} /> : <SheetFallback title="Report a problem" state={state} onRetry={retry} onClose={closeReport} />
}

// ── Conditionally mounted chat sheets ──

export function ModelSheet() {
  useSheetOpenSync(true)
  const { ui, state, retry } = useModalsUi()
  return ui ? <ui.ModelSheet /> : <SheetFallback title="Model" state={state} onRetry={retry} onClose={closeStoreSheet} />
}
export function CommandsSheet(p: { onPick: (cmd: string) => void }) {
  useSheetOpenSync(true)
  const { ui, state, retry } = useModalsUi()
  return ui ? <ui.CommandsSheet {...p} /> : <SheetFallback title="Commands" state={state} onRetry={retry} onClose={closeStoreSheet} />
}
export function GoalSheet(p: { goal: GoalSnapshot; onClose: () => void }) {
  useSheetOpenSync(true)
  const { ui, state, retry } = useModalsUi()
  return ui ? <ui.GoalSheet {...p} /> : <SheetFallback title="Goal" state={state} onRetry={retry} onClose={p.onClose} />
}
export function ContextSheet() {
  useSheetOpenSync(true)
  const { ui, state, retry } = useModalsUi()
  return ui ? <ui.ContextSheet /> : <SheetFallback title="Context" state={state} onRetry={retry} onClose={closeStoreSheet} />
}
export function RollbackSheet() {
  useSheetOpenSync(true)
  const { ui, state, retry } = useModalsUi()
  return ui ? <ui.RollbackSheet /> : <SheetFallback title="Rollback" state={state} onRetry={retry} onClose={closeStoreSheet} />
}
export function SessionActionsSheet() {
  useSheetOpenSync(true)
  const { ui, state, retry } = useModalsUi()
  return ui ? <ui.SessionActionsSheet /> : <SheetFallback title="Chat actions" state={state} onRetry={retry} onClose={closeStoreSheet} />
}
export function StatusSheet() {
  useSheetOpenSync(true)
  const { ui, state, retry } = useModalsUi()
  return ui ? <ui.StatusSheet /> : <SheetFallback title="Status" state={state} onRetry={retry} onClose={closeStoreSheet} />
}
export function ChatMenuSheet() {
  useSheetOpenSync(true)
  const { ui, state, retry } = useModalsUi()
  return ui ? <ui.ChatMenuSheet /> : <SheetFallback title="Chat options" state={state} onRetry={retry} onClose={closeStoreSheet} />
}
export function DraftMenuSheet() {
  useSheetOpenSync(true)
  const { ui, state, retry } = useModalsUi()
  return ui ? <ui.DraftMenuSheet /> : <SheetFallback title="Chat options" state={state} onRetry={retry} onClose={closeStoreSheet} />
}
export function RequestSheet(p: { req: ServerRequest }) {
  useSheetOpenSync(true)
  const { ui, state, retry } = useModalsUi()
  return ui ? <ui.RequestSheet {...p} /> : <RequestFallback req={p.req} state={state} onRetry={retry} />
}
