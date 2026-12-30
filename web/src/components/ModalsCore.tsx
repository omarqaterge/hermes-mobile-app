// Main-bundle 1-selector gates and lazy loaders for `dist/lazy/hm-modals.js`:
// BtwSheet, StatsCard, WhatsNewAfterUpdate, StarCard, ReportHost, and all chat Sheets.
// Wave W1 1-selector gate invariants are strictly preserved: 0 hooks / 0 chunk loads while closed.
import { useEffect, useState, useSyncExternalStore, type ComponentType } from 'react'
import type { GoalSnapshot } from '@hermes/shared/gateway-contract.generated'
import type { ServerRequest } from '@hermes/shared/json-rpc-channel'
import { haptic } from '../bridge'
import { useBtw, type BtwTab } from '../btw'
import { compressChat, errText } from '../gateway'
import { runLazy } from '../lazy'
import { ensureLazyHost } from '../lazy-host'
import type { ReleaseNotes } from '../releasenotes'
import { closeReport, useReportOpen } from '../report-open'
import { useStarAsk } from '../starask'
import { statsAvailable, statsUndecided } from '../stats'
import { toast } from '../store'
import { useWhatsNewAfterUpdate } from '../whatsnew'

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

let mod: ModalsBundle | null = null
let pending: Promise<void> | null = null
const subs = new Set<() => void>()
export function loadModalsUi(): Promise<void> {
  if (mod) return Promise.resolve()
  if (!pending) {
    let p: Promise<ModalsBundle>
    if (import.meta.env.DEV || import.meta.env.MODE === 'test') {
      p = import('../modals-entry').then(m => m.default)
    } else {
      ensureLazyHost()
      p = runLazy<ModalsBundle>('hm-modals', '__hmModals')
    }
    pending = p.then(b => {
      mod = b
      subs.forEach(f => f())
    })
    pending.catch(() => {
      pending = null
    })
  }
  return pending
}

function useModalsUi(wanted = true): ModalsBundle | null {
  const loaded = useSyncExternalStore(
    f => {
      subs.add(f)
      return () => subs.delete(f)
    },
    () => mod
  )
  useEffect(() => {
    if (wanted && !loaded) void loadModalsUi().catch(() => {})
  }, [wanted, loaded])
  return loaded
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
  const ui = useModalsUi()
  return ui ? <ui.BtwActive {...props} /> : null
}

export function StatsCard() {
  if (!statsAvailable() || !statsUndecided()) return null
  return <StatsCardLazy />
}
function StatsCardLazy() {
  const ui = useModalsUi()
  return ui ? <ui.StatsCardGate /> : null
}

export function WhatsNewAfterUpdate() {
  const notes = useWhatsNewAfterUpdate()
  if (!notes.length) return null
  return <WhatsNewLazy notes={notes} />
}
function WhatsNewLazy({ notes }: { notes: ReleaseNotes[] }) {
  const ui = useModalsUi()
  return ui ? <ui.WhatsNewReady notes={notes} /> : null
}

export function StarCard() {
  const due = useStarAsk()
  if (!due) return null
  return <StarCardLazy />
}
function StarCardLazy() {
  const ui = useModalsUi()
  return ui ? <ui.StarCardReady /> : null
}

export function ReportHost() {
  const open = useReportOpen()
  if (!open) return null
  return <ReportLazy />
}
function ReportLazy() {
  const ui = useModalsUi()
  return ui ? <ui.ReportSheet onClose={closeReport} /> : null
}

// ── Conditionally mounted chat sheets ──

export function ModelSheet() {
  const ui = useModalsUi()
  return ui ? <ui.ModelSheet /> : null
}
export function CommandsSheet(p: { onPick: (cmd: string) => void }) {
  const ui = useModalsUi()
  return ui ? <ui.CommandsSheet {...p} /> : null
}
export function GoalSheet(p: { goal: GoalSnapshot; onClose: () => void }) {
  const ui = useModalsUi()
  return ui ? <ui.GoalSheet {...p} /> : null
}
export function ContextSheet() {
  const ui = useModalsUi()
  return ui ? <ui.ContextSheet /> : null
}
export function RollbackSheet() {
  const ui = useModalsUi()
  return ui ? <ui.RollbackSheet /> : null
}
export function SessionActionsSheet() {
  const ui = useModalsUi()
  return ui ? <ui.SessionActionsSheet /> : null
}
export function StatusSheet() {
  const ui = useModalsUi()
  return ui ? <ui.StatusSheet /> : null
}
export function ChatMenuSheet() {
  const ui = useModalsUi()
  return ui ? <ui.ChatMenuSheet /> : null
}
export function DraftMenuSheet() {
  const ui = useModalsUi()
  return ui ? <ui.DraftMenuSheet /> : null
}
export function RequestSheet(p: { req: ServerRequest }) {
  const ui = useModalsUi()
  return ui ? <ui.RequestSheet {...p} /> : null
}
