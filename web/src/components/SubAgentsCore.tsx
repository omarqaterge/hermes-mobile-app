// What every start needs of the sub-agent interface: the group's one line, the chevron on a chat's row, and the loader of the
// rest. The rows and the sheet (SubAgents.tsx, subagents.css) are a lazy bundle (`hm-subagents`, vite.config.ts, run through
// lazy.ts), run the first time a group is on screen, or the chat list is showing or about to show a chat's sub-agents. It
// shares this page's React and stores: what it imports is handed to it here (`subAgentHost`), so nothing exists twice.
import { memo, useEffect, useRef, useSyncExternalStore, type ComponentType } from 'react'
import { haptic } from '../bridge'
import { runLazy } from '../lazy'
import { ensureLazyHost } from '../lazy-host'
import { useLockView } from '../needsyou'
import { useSidePanel } from '../sidepanel'
import { setState, useStore } from '../store'
import { groupWords, nestedIsOpen, setNestedOpen, useNested, useNestedChoice, type SubGroup, type SubItem } from '../subagents'
import { Icon } from './icons'
import { Chevron } from './ui'
import { cascade, railCascadeClass } from '../motion'
import type { RailPos } from '../agentmotion'

export interface SubAgentUi {
  SubGroupRows: ComponentType<{ chat: string; keys: string[]; items: SubItem[]; still?: boolean }>
  NestedRows: ComponentType<{ chat: string; snapAt: number; only?: ReadonlySet<string>; turning: boolean }>
  SubAgentSheet: ComponentType
  css: string
}

/** The chat list is on screen: open on a phone, or docked. A closed panel draws no nested rows and reads nothing for them. */
export function useListShown(): boolean {
  const open = useStore(s => s.drawer)
  const [wide, hidden] = useSidePanel()
  return (wide && !hidden) || open
}

/** Shared host registry used by `hm-subagents` and all other `hostedByApp` lazy bundles (src/lazy-host.ts). */
export function subAgentHost(): Record<string, Record<string, unknown>> {
  return ensureLazyHost()
}

let ui: SubAgentUi | null = null
let loading: Promise<void> | null = null
const uiSubs = new Set<() => void>()

export function loadSubAgentUi(): Promise<void> {
  if (!loading) {
    let load: Promise<SubAgentUi>
    if (import.meta.env.DEV || import.meta.env.MODE === 'test') {
      load = import('../subagents-ui-entry').then(m => m.default)
    } else {
      ensureLazyHost()
      load = runLazy<SubAgentUi>('hm-subagents', '__hmSubAgents')
    }
    loading = load.then(a => {
      const style = document.createElement('style') // after the page's own CSS
      style.id = 'hm-subagents-css'
      style.textContent = a.css
      document.head.appendChild(style)
      ui = a
      uiSubs.forEach(f => f())
    })
    loading.catch(() => {
      loading = null // a failed load can be tried again
    })
  }
  return loading
}

function useSubAgentUi(wanted = true): SubAgentUi | null {
  const loaded = useSyncExternalStore(
    f => {
      uiSubs.add(f)
      return () => uiSubs.delete(f)
    },
    () => ui
  )
  useEffect(() => {
    if (wanted && !loaded) void loadSubAgentUi().catch(() => {})
  }, [wanted, loaded])
  return loaded
}

// These stand where the real ones go and draw nothing until the bundle has run. The bundle is asked for before they are needed
// (the group's line, the list showing, rows about to open), and what is on screen by then is final, so nothing moves.
export function SubGroupRows(p: { chat: string; keys: string[]; items: SubItem[]; still?: boolean }) {
  const u = useSubAgentUi()
  return u ? <u.SubGroupRows {...p} /> : null
}
export function NestedRows(p: { chat: string; snapAt: number; only?: ReadonlySet<string>; turning: boolean }) {
  const s = useNested(p.chat)
  useNestedChoice()
  // A chat that merely has stored sub-agents costs nothing while the list is closed.
  const u = useSubAgentUi(useListShown() || nestedIsOpen(p.chat, s))
  return u ? <u.NestedRows {...p} /> : null
}
export function SubAgentSheet() {
  const u = useSubAgentUi()
  useEffect(() => {
    if (!u) loadSubAgentUi().catch(() => setState({ sheet: null })) // nothing would ever show: don't hold the sheet's place
  }, [u])
  return u ? <u.SubAgentSheet /> : null
}

export const SubGroupHead = memo(function SubGroupHead({
  id,
  words,
  failed,
  running,
  shimmer,
  open,
  onToggle,
  rail,
  railActive = false,
  railDown = false,
  railWait = false,
  railCascade
}: {
  id: string
  words: string
  failed: number
  running: boolean
  shimmer: boolean
  open: boolean
  onToggle: (id: string) => void
  rail?: RailPos
  railActive?: boolean
  railDown?: boolean
  railWait?: boolean
  railCascade?: number
}) {
  useEffect(() => void loadSubAgentUi().catch(() => {}), []) // ready before the line can be tapped
  // A sub-agent failing on screen gives the line one short shake (agent-motion.css); a second failure shakes it again.
  const seen = useRef(failed)
  const shake = useRef('')
  if (failed > seen.current) shake.current = ` step-failed-${failed % 2}`
  seen.current = failed
  const rc = rail ? ` rail-row${railActive ? ' rail-active' : ''}${railDown ? ' rail-down' : ''}${railWait ? ' rail-wait' : ''}${railCascadeClass(rail, railCascade)}` : ''
  return (
    <button
      className={`tool-run sub-group${running ? ' sub-group-live' : ''}${shake.current}${rc}`}
      data-rail={rail}
      style={rail && railCascade !== undefined ? cascade(railCascade) : undefined}
      aria-expanded={open}
      onClick={() => { haptic(); onToggle(id) }}
    >
      <Icon n="subagent" className="sub-group-icon" />
      <span className={`tool-run-label sub-group-words${shimmer ? ' sub-shimmer' : ''}`}>{words}</span>
      {failed > 0 && <span className="sub-group-failed">· {failed} failed</span>}
      <span className="chev"><Chevron open={open} /></span>
    </button>
  )
})

export const groupProps = (g: SubGroup) => ({ words: groupWords(g), failed: g.failed, running: g.running > 0 })

/** The chevron on a chat's row, when the chat has sub-agents. */
export function NestedToggle({ chat }: { chat: string }) {
  const s = useNested(chat)
  useNestedChoice()
  const locked = useLockView()
  const listShown = useListShown()
  if (!s.total || locked || !listShown) return null
  const open = nestedIsOpen(chat, s)
  return (
    <button
      className="nested-toggle"
      aria-label={open ? 'Hide sub-agents' : 'Show sub-agents'}
      aria-expanded={open}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => {
        e.stopPropagation()
        haptic()
        setNestedOpen(chat, !open)
      }}
    >
      <Chevron open={open} />
    </button>
  )
}
