import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { SessionListRow } from '@hermes/shared/gateway-contract.generated'
import { errText, loadArchived, loadMoreSessions, moreSessionsMayExist, resumeSession, searchMessages, type MessageHit } from '../gateway'
import {
  addChatToFolder,
  assignChatToProjectOrder,
  collectFolderChatIds,
  createFolder,
  deleteFolder,
  descendantFolderIds,
  folderOfChat,
  moveFolder,
  moveFolderByStep,
  moveFolderToProject,
  nextFolderName,
  removeChatFromFolder,
  removeChatFromProjectOrder,
  renameFolder,
  reorderFolderChats,
  stripChatFromFolders,
  toggleFolderCollapsed,
  useOrder,
  type ChatFolder,
  type Order
} from '../order'
import { getState, setState, subscribe, toast, useStore, type AppState } from '../store'
import { parseSnippet } from '../jump'
import { haptic } from '../bridge'
import { useBackHandler } from '../backstack'
import { choiceDialog, confirmDialog, promptDialog } from '../dialog'
import { Title, plainTitle } from './Title'
import { ago, lastActive } from '../unread'
import { frozenActivity, groupByDate, removeManualId, replaceSectionOrder, restoreAside, type DayGroup } from '../chatorder'
import { holdChatSnapshot, useChatSnapshot } from '../chatsnapshot'
import { aimAtNeed, needParts, useListedNeeds, type Need } from '../needsyou'
import { archiveChat, deleteChat, deleteChatsBulk, pinChat } from '../chatactions'
import { cronJobId, runName, useJobName } from '../panelvalues'
import {
  addProjectSessionLocal,
  assignChatsToProject,
  assignChatToProject,
  deleteProject,
  detachChatFromProject,
  loadProjectSessions,
  removeProjectSessionLocal,
  resolveProjectIcon,
  shortProjectPath,
  startProjectChat,
  useProjects,
  type Project,
  type ProjectSession
} from '../projects'
import { openLibrary } from '../library'
import { MenuGroup, MenuHeader, MenuRow, MenuSheet } from './ui'
import { ChatMenuHeader } from './ChatMenuHeader'
import { LazyProjectSheet as ProjectSheet } from './LazyScreens'
import { Icon, type IconName } from './icons'
import { NestedRows, NestedToggle } from './SubAgentsCore'
import { forgetChat, nestedOf, noteStored, searchNested, useChatsWithAgents, useNested, useRunningChats, type NestedHit } from '../subagents'
import { t, useLang } from '../i18n'
import { motionLevel } from '../motion'
import { createLazyDropFx, getDragTree, loadDragTree, type LazyDropFx } from '../dragtree-lazy'
import type { DropLandingPlan } from '../dragdropfx'
import type {
  ChatDragSnapshot,
  ChatDragSource,
  ChatDropZone,
  ChatMergeRect,
  DisplacementPlan,
  DragTreeSnapshot,
  TreeDragDisplacer
} from '../dragtree'

/** A scheduled job's run (source "cron"): a clock and the job's name. */
function RunSource({ s }: { s: SessionListRow }) {
  const name = runName(s, useJobName(cronJobId(s.id)))
  return (
    <span className="session-run">
      <Icon n="clock" label="Scheduled" />
      {name}
    </span>
  )
}

// ── one swipeable row ────────────────────────────────────────
type RightAction = 'archive' | 'unarchive'
const ARCHIVE_AT = 0.3 // fraction of row width
const DELETE_AT = 0.3

let rowRenderObserver: ((id: string) => void) | null = null
/** For perf tests: observe individual SwipeRow renders. */
export function setRowRenderObserverForTest(fn: ((id: string) => void) | null): void {
  rowRenderObserver = fn
}

function selectActiveLiveMsgs(st: AppState): number {
  const a = st.active
  if (!a || a.historyHasMore) return 0
  let n = 0
  for (const it of a.items) {
    if (it.kind === 'user' || (it.kind === 'assistant' && (!it.error || it.text))) n++
  }
  return n
}

function selectActivityWorkingKey(st: AppState): string {
  if (!st.activity.length) return ''
  let single = ''
  let set: Set<string> | null = null
  for (const a of st.activity) {
    if (a.review || !a.session) continue
    if (!single) {
      single = a.session
    } else if (set) {
      set.add(a.session)
    } else if (a.session !== single) {
      set = new Set([single, a.session])
    }
  }
  if (!single) return ''
  if (!set) return single
  return [...set].sort().join('\0')
}

interface RowProps {
  s: SessionListRow
  list: ListName | null
  active: boolean
  pinned: boolean
  archived?: boolean
  /** The row stands in the Needs you group: what the chat waits for replaces the working and unread states. */
  need?: Need
  working: boolean
  unread: boolean
  liveMsgs: number
  /** It has sub-agents (`useChatsWithAgents`): only such a row does anything about them. */
  hasAgents: boolean
  onOpen: (s: SessionListRow, need?: Need) => void
  onRight: (s: SessionListRow, a: RightAction) => void
  onDelete: (s: SessionListRow) => void
  onLongPress: (s: SessionListRow, list: ListName | null, pointerY: number, pointerId: number, rowTop: number, initialY?: number, pointerType?: string) => boolean
  onMenu: (s: SessionListRow, archived: boolean) => void
}

const SwipeRow = memo(function SwipeRow({ s, list, active, pinned, archived, need, working, unread, liveMsgs, hasAgents, onOpen, onRight, onDelete, onLongPress, onMenu }: RowProps) {
  if (rowRenderObserver) rowRenderObserver(s.id)
  const { t } = useLang()
  const ref = useRef<HTMLDivElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const g = useRef({
    down: false,
    x0: 0,
    swipeX0: 0,
    y0: 0,
    rowTop: 0,
    w: 320,
    dx: 0,
    mode: '' as '' | 'swipe' | 'scroll' | 'drag',
    moved: false,
    y: 0,
    id: 0,
    pointerType: '',
    timer: 0 as unknown as ReturnType<typeof setTimeout>,
    settleTimer: 0 as unknown as ReturnType<typeof setTimeout>,
    actionTimer: 0 as unknown as ReturnType<typeof setTimeout>,
    zone: ''
  })
  const endWin = useRef<(() => void) | null>(null)
  const disarm = () => {
    endWin.current?.()
    endWin.current = null
  }
  const [swipe, setSwipe] = useState<{ dir: '' | 'right' | 'left'; armed: boolean; moving: boolean }>({ dir: '', armed: false, moving: false })

  useEffect(
    () => () => {
      clearTimeout(g.current.timer)
      clearTimeout(g.current.settleTimer)
      clearTimeout(g.current.actionTimer)
      disarm()
    },
    []
  )

  const rightAction = (x: number, w: number): RightAction | null => {
    if (x > w * ARCHIVE_AT) return archived ? 'unarchive' : 'archive'
    return null
  }
  const zoneOf = (x: number, w: number) => (x > 0 ? rightAction(x, w) || '' : x < -w * DELETE_AT ? 'delete' : '')

  const settle = (to: number, after?: () => void) => {
    clearTimeout(g.current.settleTimer)
    clearTimeout(g.current.actionTimer)
    const rowEl = rowRef.current
    const instant = motionLevel() === 'off' || Math.abs(g.current.dx - to) < 1
    g.current.dx = to
    if (rowEl) {
      rowEl.style.transition = instant ? '' : 'transform var(--motion-base) var(--spring-gentle)'
      rowEl.style.transform = to ? `translateX(${to}px)` : ''
    }
    if (instant) {
      if (to === 0) setSwipe({ dir: '', armed: false, moving: false })
      after?.()
      return
    }
    g.current.settleTimer = setTimeout(() => {
      if (rowRef.current) rowRef.current.style.transition = ''
      if (to === 0) setSwipe({ dir: '', armed: false, moving: false })
    }, 220)
    if (after) g.current.actionTimer = setTimeout(after, 180)
  }

  const handleMove = (ev: { pointerId: number; pointerType: string; clientX: number; clientY: number }) => {
    if (!g.current.down || ev.pointerId !== g.current.id) return // a mouse passing over the row is not a swipe; a press on its buttons never reaches onDown
    g.current.y = ev.clientY
    if (g.current.mode === 'drag') return
    const x = ev.clientX - g.current.x0
    const y = ev.clientY - g.current.y0
    if (Math.abs(x) > 6 || Math.abs(y) > 6) {
      g.current.moved = true
      clearTimeout(g.current.timer)
    }
    if (!g.current.mode) {
      if (Math.abs(x) > 10 && Math.abs(x) > Math.abs(y) * 1.3) {
        g.current.mode = 'swipe'
        g.current.swipeX0 = g.current.x0 + Math.sign(x) * 10 - g.current.dx
        if (rowRef.current) rowRef.current.style.transition = 'none'
        try {
          rowRef.current?.setPointerCapture(ev.pointerId)
        } catch {
          /* synthetic pointer */
        }
      } else if (ev.pointerType === 'mouse' && Math.abs(y) > 8) {
        // On desktop mice (wheel/trackpad scrolls), vertical click-and-drag lifts the row immediately.
        if (onLongPress(s, list, g.current.y0, g.current.id, g.current.rowTop, ev.clientY, ev.pointerType)) {
          g.current.mode = 'drag'
          g.current.down = false
          disarm()
          return
        }
        g.current.mode = 'scroll'
      } else if (Math.abs(y) > 10) g.current.mode = 'scroll'
    }
    if (g.current.mode === 'swipe') {
      const w = g.current.w
      const clamped = Math.max(-w * 0.9, Math.min(w * 0.9, ev.clientX - g.current.swipeX0))
      g.current.dx = clamped
      if (rowRef.current) rowRef.current.style.transform = clamped ? `translateX(${clamped}px)` : ''
      const z = zoneOf(clamped, w)
      if (z !== g.current.zone) {
        if (z) haptic() // tick when crossing into an action
        g.current.zone = z
      }
      const dir: '' | 'right' | 'left' = clamped > 0 ? 'right' : clamped < 0 ? 'left' : ''
      const armed = Boolean(z)
      setSwipe(prev => (prev.dir === dir && prev.armed === armed && prev.moving ? prev : { dir, armed, moving: true }))
    }
  }
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || g.current.down) return
    clearTimeout(g.current.timer)
    clearTimeout(g.current.settleTimer)
    clearTimeout(g.current.actionTimer)
    disarm()
    if (rowRef.current) rowRef.current.style.transition = ''
    const w = ref.current?.offsetWidth || 320
    const rowTop = ref.current?.getBoundingClientRect().top ?? e.clientY
    g.current = { ...g.current, down: true, x0: e.clientX, swipeX0: e.clientX, y0: e.clientY, rowTop, w, y: e.clientY, id: e.pointerId, pointerType: e.pointerType, mode: '', moved: false, zone: '' }
    const isMouse = e.pointerType === 'mouse'
    const onWinMove = (ev: PointerEvent) => handleMove(ev)
    const onWinEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== g.current.id) return
      disarm()
      if (!g.current.down) return
      g.current.down = false
      clearTimeout(g.current.timer)
      if (g.current.mode === 'swipe') settle(0)
    }
    if (isMouse) window.addEventListener('pointermove', onWinMove)
    window.addEventListener('pointerup', onWinEnd)
    window.addEventListener('pointercancel', onWinEnd)
    endWin.current = () => {
      if (isMouse) window.removeEventListener('pointermove', onWinMove)
      window.removeEventListener('pointerup', onWinEnd)
      window.removeEventListener('pointercancel', onWinEnd)
    }
    g.current.timer = setTimeout(() => {
      if (!g.current.moved) {
        // Long-press: lift the row and keep dragging with the same finger/pointer.
        g.current.mode = 'drag'
        g.current.moved = true // no tap afterwards
        g.current.down = false
        disarm()
        haptic()
        onLongPress(s, list, g.current.y, g.current.id, ref.current?.getBoundingClientRect().top ?? g.current.y, undefined, g.current.pointerType)
      }
    }, 450)
  }
  const onMove = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') return // handled on window so leaving the row edge still triggers drag
    handleMove(e.nativeEvent)
  }
  const onUp = (e: React.PointerEvent) => {
    if (!g.current.down || e.pointerId !== g.current.id) return
    g.current.down = false
    clearTimeout(g.current.timer)
    disarm()
    if (g.current.mode !== 'swipe') return
    const z = zoneOf(g.current.dx, g.current.w)
    if (z === 'delete') {
      settle(0)
      onDelete(s)
    } else if (z === 'archive' || z === 'unarchive') {
      settle(g.current.w, () => onRight(s, z))
    } else settle(0)
  }

  const bg = swipe.dir === 'right' ? 'blue' : swipe.dir === 'left' ? 'red' : ''
  const label = swipe.dir === 'right' ? (archived ? t('drawer.unarchive') : t('drawer.archive')) : t('common.delete')
  const icon = swipe.dir === 'right' ? 'archive' : 'trash'

  return (
    <div className="swipe-row" ref={ref}>
      {swipe.dir && (
        <div className={`swipe-bg ${bg}${swipe.dir === 'right' ? ' left' : ' right'}${swipe.armed ? ' armed' : ''}`}>
          <span className="swipe-icon"><Icon n={icon} /></span>
          <span>{label}</span>
        </div>
      )}
      <div
        ref={rowRef}
        className={`session-row${active ? ' on' : ''}${swipe.moving ? ' moving' : ''}`}
        onPointerDown={onDown}
        onDragStart={e => e.preventDefault()}
        onContextMenu={e => e.preventDefault()}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={e => {
          if (!g.current.down || e.pointerId !== g.current.id) return
          g.current.down = false
          clearTimeout(g.current.timer)
          disarm()
          if (g.current.mode === 'swipe') settle(0)
        }}
        onClick={() => {
          if (!g.current.moved) onOpen(s, need)
        }}
      >
        <span className="session-main">
          {working && <span className="visually-hidden">{t('drawer.working')}</span>}
          {need && <span className="visually-hidden">{t('drawer.needsYou')}</span>}
          <span className={`session-title${working ? ' working' : ''}`}>
            {need && <span className="needs-dot" />}
            {unread && <span className="unread-dot" role="img" aria-label="Finished, not opened yet" />}
            {pinned && <span className="pin-dot"><Icon n="pin" /> </span>}
            {s.title ? <Title text={s.title} /> : s.preview || t('drawer.untitled')}
          </span>
          {need ? <NeedLine need={need} /> : hasAgents ? <AgentsRowLine s={s} state={working ? 'Working' : unread ? 'Finished' : ''} liveMsgs={liveMsgs} /> : <RowLine s={s} state={working ? 'Working' : unread ? 'Finished' : ''} liveMsgs={liveMsgs} />}
        </span>
        {hasAgents && <NestedToggle chat={s.id} />}
        <button
            className="row-menu-btn"
            aria-label={t('header.chatOptions')}
            onPointerDown={e => e.stopPropagation()}
            onClick={e => {
              e.stopPropagation()
              haptic()
              onMenu(s, Boolean(archived))
            }}
          >
            <Icon n="dots" />
          </button>
      </div>
    </div>
  )
})

/** Effective message count for a chat row: `session.list`'s `message_count`, raised to the open chat's loaded
 *  user+assistant count when the full history is on screen so newly sent or received messages appear immediately. */
export function resolveMessageCount(listed: number | null | undefined, liveActiveCount = 0): number | undefined {
  const base = typeof listed === 'number' && Number.isFinite(listed) && listed >= 0 ? Math.floor(listed) : undefined
  const live = Number.isFinite(liveActiveCount) && liveActiveCount > 0 ? Math.floor(liveActiveCount) : 0
  if (live > 0) return base !== undefined ? Math.max(base, live) : live
  return base
}

/** Compact localised message-count label ("1 msg", "14 msgs", "0 msgs"), or empty when unknown. */
export function formatMessageCount(count: number | null | undefined, translate: typeof t = t): string {
  if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return ''
  const n = Math.floor(count)
  return translate(n === 1 ? 'drawer.msgsCountOne' : 'drawer.msgsCount', { count: n })
}

/** The line under a row's title: the time since its last activity, the message count, the state word ("Working" while
 *  it runs, "Finished" while it is unread), any sub-agent count, then where it came from when not from this app (a
 *  scheduled run: the job's name with a clock). The state word is text, so it does not rest on the dot's colour; screen
 *  readers already hear the state before the title (the dot's label, the hidden "Working"), so the word is hidden from
 *  them and they hear it once. One line: it never wraps, a long source is cut with an ellipsis. */
export function RowLine({
  s,
  state,
  agents = 0,
  liveMsgs = 0
}: {
  s: SessionListRow
  state: '' | 'Working' | 'Finished'
  agents?: number
  liveMsgs?: number
}) {
  const { t: tr } = useLang()
  const parts: React.ReactNode[] = []
  const when = ago(lastActive(s))
  if (when) parts.push(when)
  const msgs = formatMessageCount(resolveMessageCount(s.message_count, liveMsgs), tr)
  if (msgs) parts.push(msgs)
  if (state) parts.push(<span key="state" className="session-state" aria-hidden="true">{state === 'Working' ? tr('drawer.working') : tr('drawer.finished')}</span>)
  if (agents) parts.push(`${agents} sub-agent${agents === 1 ? '' : 's'}`)
  if (s.source === 'cron') parts.push(<RunSource key="run" s={s} />)
  else if (s.source && s.source !== 'mobile') parts.push(s.source)
  return (
    <span className="session-sub dim small">
      {parts.flatMap((p, i) => (i ? [' · ', p] : [p]))}
    </span>
  )
}

/** The same line for a chat with sub-agents: it says how many. */
function AgentsRowLine({ s, state, liveMsgs = 0 }: { s: SessionListRow; state: '' | 'Working' | 'Finished'; liveMsgs?: number }) {
  return <RowLine s={s} state={state} agents={useNested(s.id).total} liveMsgs={liveMsgs} />
}

/** What a chat waits for. A sub-agent's goal stands in its own <bdi>, so its text direction can't reorder the app's words. */
export function NeedWords({ need }: { need: Need }) {
  const { asker, lead, what } = needParts(need)
  return <>{lead}{asker ? <><bdi>{asker}</bdi> </> : null}{what}</>
}

/** The line under the title of a chat that waits: the state word, then what for. Screen readers already heard the word
 *  before the title, as with "Working". */
function NeedLine({ need }: { need: Need }) {
  const { t } = useLang()
  return (
    <span className="session-sub dim small">
      <span className="session-state needs-word" aria-hidden="true">{t('drawer.needsYou')}</span> · <NeedWords need={need} />
    </span>
  )
}

// ── drag-to-reorder ──────────────────────────────────────────
// The dragged row follows the finger (translateY); the others slide aside to show the gap.
// The DOM order never changes during a drag (that would lose the touch); the new order is
// committed on release. Near the top/bottom edge the drawer list auto-scrolls.
type FolderListName = `folder:${string}`
type ProjectListName = `project:${string}`
type ListName = 'pinned' | DayGroup | FolderListName | ProjectListName
const isFolderList = (l: ListName | null): l is FolderListName => Boolean(l && l.startsWith('folder:'))
const folderListId = (l: FolderListName): string => l.slice(7)
const folderListKey = (id: string): FolderListName => `folder:${id}`
const isProjectList = (l: ListName | null): l is ProjectListName => Boolean(l && l.startsWith('project:'))
const projectListId = (l: ProjectListName): string => l.slice(8)
const projectListKey = (id: string): ProjectListName => `project:${id}`

function toProjectSession(s: SessionListRow): ProjectSession {
  const activeMs = lastActive(s)
  return {
    id: s.id,
    title: s.title,
    label: s.title,
    last_active: activeMs ? Math.round(activeMs / 1000) : s.started_at
  }
}

interface FolderNode {
  folder: ChatFolder
  rows: SessionListRow[]
  children: FolderNode[]
  totalRows: number
  depth: number
}

function buildFolderTree(entries: { folder: ChatFolder; rows: SessionListRow[] }[], needle: string): FolderNode[] {
  const byId = new Map(entries.map(e => [e.folder.id, e]))
  const kids = new Map<string | undefined, { folder: ChatFolder; rows: SessionListRow[] }[]>()
  for (const e of entries) {
    const pid = e.folder.parentId && byId.has(e.folder.parentId) ? e.folder.parentId : undefined
    const arr = kids.get(pid) ?? []
    arr.push(e)
    kids.set(pid, arr)
  }
  const build = (parentId: string | undefined, depth: number): FolderNode[] => {
    const list = kids.get(parentId) ?? []
    const out: FolderNode[] = []
    for (const e of list) {
      const children = build(e.folder.id, depth + 1)
      const totalRows = e.rows.length + children.reduce((sum, c) => sum + c.totalRows, 0)
      if (!needle || totalRows > 0 || e.folder.name.toLowerCase().includes(needle) || children.length > 0) {
        out.push({ folder: e.folder, rows: e.rows, children, totalRows, depth })
      }
    }
    return out
  }
  return build(undefined, 0)
}

function folderBreadcrumb(folder: ChatFolder, allFolders: ChatFolder[], projectNames?: Record<string, string>): string | undefined {
  const byId = new Map(allFolders.map(f => [f.id, f]))
  const parts: string[] = []
  let cur = folder.parentId ? byId.get(folder.parentId) : undefined
  const seen = new Set<string>([folder.id])
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    parts.unshift(cur.name)
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  if (folder.projectId && projectNames?.[folder.projectId]) parts.unshift(projectNames[folder.projectId])
  return parts.length > 0 ? parts.join(' / ') : undefined
}

interface MergeTargetInfo {
  targetId: string
  folderId?: string
  projectId?: string
}
interface MergeState extends MergeTargetInfo {
  phase: 'charging' | 'ready'
}
type ChatDragHoverKind = '' | 'pin' | 'unpin' | 'unfolder' | 'unproject'
interface DragOpts {
  immediate?: boolean
  initialY?: number
  pointerType?: string
  sourceProjectId?: string
  onLift?: () => void
  onStill?: () => void
  onCancel?: () => void
  onEnd?: () => void
  onHoverChange?: (hover: ChatDragHoverKind, folderId: string | null, projectId: string | null) => void
  onSpringExpand?: (folderId: string) => void
  onSpringExpandProject?: (projectId: string) => void
  onExpandProjectsSection?: () => void
  onMergeState?: (state: MergeState | null) => void
  onMergeCreate?: (target: MergeTargetInfo) => string | void
  onDrop: (zone: ChatDropZone) => void
}
interface DragView {
  list: ListName
  id: string
  lifted: boolean
  isTouch: boolean
  ghostLeft: number
  ghostWidth: number
  ghostHeight: number
}

const MERGE_CHARGE_MS = 110
const MERGE_READY_MS = 460
const PROJECTS_HEAD_SPRING_EXPAND_MS = 500

function commitSync(fn: () => void): void {
  try {
    flushSync(fn)
  } catch {
    fn()
  }
}

function useDrag(dropFx: LazyDropFx) {
  const [view, setView] = useState<DragView | null>(null)
  const ghostRef = useRef<HTMLDivElement | null>(null)
  const ghostYRef = useRef(0)
  const displacerRef = useRef<TreeDragDisplacer | null>(null)
  const active = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      active.current?.()
      displacerRef.current?.destroy()
      displacerRef.current = null
    },
    []
  )

  // opts.onLift: a long-press only becomes a drag once the finger moves; onStill: released without moving.
  const begin = (
    list: ListName,
    container: HTMLElement,
    id: string,
    pointerY: number,
    pointerId: number,
    rowTop: number,
    opts: DragOpts
  ) => {
    const loaded = getDragTree()
    if (!loaded) {
      void loadDragTree().catch(() => {})
      return
    }
    const dt = loaded
    dropFx.cancelAll()
    active.current?.()
    const scroller = (container.closest('.drawer-list') as HTMLElement | null) || container
    const displacer = (displacerRef.current ??= new dt.TreeDragDisplacer())
    holdChatSnapshot(true) // the list's order is not read again until the row is dropped (chatsnapshot.ts)

    const source: ChatDragSource =
      list === 'pinned'
        ? { chatId: id, kind: 'pinned' }
        : isFolderList(list)
          ? { chatId: id, kind: 'folder', folderId: folderListId(list), projectId: opts.sourceProjectId }
          : isProjectList(list)
            ? { chatId: id, kind: 'project', projectId: projectListId(list) }
            : { chatId: id, kind: 'section', sectionGroup: list }

    const isTouch = opts.pointerType === 'touch'
    let lastY = opts.initialY ?? pointerY
    let ghostLeft = 0
    let ghostWidth = 0
    let ghostHeight = 44
    let grabOffsetY = Math.max(8, pointerY - rowTop)
    let treeSnap: DragTreeSnapshot | null = null
    let chatSnap: ChatDragSnapshot | null = null
    let prevZone: ChatDropZone | null = null
    let activeZone: ChatDropZone | null = null
    let lastHoverKind: ChatDragHoverKind = ''
    let lastHoverFolderId: string | null = null
    let lastHoverProjectId: string | null = null
    let raf = 0
    let done = false
    let lifted = false
    let suppressInitialPin = false
    let pinSuppressAnchorY = 0
    let sawPointerMove = false
    let mergeTarget: ChatMergeRect | null = null
    let mergeKey = ''
    let mergeKeepVacate = false
    let mergePhase: '' | 'charging' | 'ready' = ''
    let mergeAnchorY = 0
    let chargeTimer: ReturnType<typeof setTimeout> | null = null
    let readyTimer: ReturnType<typeof setTimeout> | null = null
    let springTarget: { kind: 'folder' | 'project' | 'projects-section'; id: string } | null = null
    let springAnchorY = 0
    let springTimer: ReturnType<typeof setTimeout> | null = null
    const springExpandedIds = new Set<string>()
    const springExpandedProjectIds = new Set<string>()
    let springExpandedProjectsSection = false
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'grabbing'
    document.body.style.userSelect = 'none'

    const computeGhostY = (clientY: number) => {
      if (isTouch) {
        const h = ghostRef.current?.offsetHeight || ghostHeight
        return Math.max(8, Math.round(clientY - h - FOLDER_TOUCH_GHOST_CLEARANCE_PX))
      }
      return Math.round(clientY - grabOffsetY)
    }

    const moveGhost = () => {
      const y = computeGhostY(lastY)
      ghostYRef.current = y
      const el = ghostRef.current
      if (el) el.style.transform = `translate3d(${ghostLeft}px, ${y}px, 0)`
    }

    const mergeTargetKey = (target: { id: string; folderId?: string; projectId?: string }) =>
      `${target.projectId ?? ''}\0${target.folderId ?? ''}\0${target.id}`

    const makeHoldPlan = (keepVacate = false): DisplacementPlan => {
      const dn = chatSnap?.draggedNode ?? null
      const vacate =
        keepVacate && dn && chatSnap && chatSnap.step > 0
          ? { leafStart: dn.leafStart, leafEnd: dn.leafEnd, delta: chatSnap.step }
          : null
      return {
        draggedLeaves: dn ? { leafStart: dn.leafStart, leafEnd: dn.leafEnd } : null,
        vacate,
        insert: null,
        highlight: null
      }
    }

    const clearMergeTimers = () => {
      if (chargeTimer) {
        clearTimeout(chargeTimer)
        chargeTimer = null
      }
      if (readyTimer) {
        clearTimeout(readyTimer)
        readyTimer = null
      }
    }

    const clearMerge = () => {
      clearMergeTimers()
      if (mergeTarget !== null || mergeKey !== '' || mergePhase !== '') {
        const hadState = mergePhase !== ''
        mergeTarget = null
        mergeKey = ''
        mergeKeepVacate = false
        mergePhase = ''
        if (hadState) opts.onMergeState?.(null)
      }
    }

    const scheduleMergeTimers = (hit: ChatMergeRect, key: string, keepVacate: boolean) => {
      clearMergeTimers()
      chargeTimer = setTimeout(() => {
        chargeTimer = null
        if (done || mergeKey !== key) return
        mergePhase = 'charging'
        if (lastHoverKind !== '' || lastHoverFolderId !== null || lastHoverProjectId !== null) {
          lastHoverKind = ''
          lastHoverFolderId = null
          lastHoverProjectId = null
          opts.onHoverChange?.('', null, null)
        }
        opts.onMergeState?.({
          targetId: hit.id,
          folderId: hit.folderId,
          projectId: hit.projectId,
          phase: 'charging'
        })
        if (treeSnap) displacer.apply(treeSnap, makeHoldPlan(keepVacate))
      }, MERGE_CHARGE_MS)
      readyTimer = setTimeout(() => {
        readyTimer = null
        if (done || mergeKey !== key) return
        mergePhase = 'ready'
        haptic()
        opts.onMergeState?.({
          targetId: hit.id,
          folderId: hit.folderId,
          projectId: hit.projectId,
          phase: 'ready'
        })
        if (treeSnap) displacer.apply(treeSnap, makeHoldPlan(keepVacate))
      }, MERGE_READY_MS)
    }

    const clearSpring = () => {
      if (springTimer) {
        clearTimeout(springTimer)
        springTimer = null
      }
      springTarget = null
    }

    const scheduleSpring = (target: { kind: 'folder' | 'project' | 'projects-section'; id: string }, py: number) => {
      clearSpring()
      springTarget = target
      springAnchorY = py
      springTimer = setTimeout(() => {
        springTimer = null
        if (done || !lifted || !springTarget || springTarget.kind !== target.kind || springTarget.id !== target.id) return
        springTarget = null
        if (target.kind === 'folder') {
          if (springExpandedIds.has(target.id)) return
          springExpandedIds.add(target.id)
          displacer.clearImmediate()
          flushSync(() => {
            opts.onSpringExpand?.(target.id)
          })
        } else if (target.kind === 'project') {
          if (springExpandedProjectIds.has(target.id)) return
          springExpandedProjectIds.add(target.id)
          displacer.clearImmediate()
          flushSync(() => {
            opts.onSpringExpandProject?.(target.id)
          })
        } else {
          if (springExpandedProjectsSection) return
          springExpandedProjectsSection = true
          displacer.clearImmediate()
          flushSync(() => {
            opts.onExpandProjectsSection?.()
          })
        }
        treeSnap = dt.buildDragTreeSnapshot(scroller)
        chatSnap = dt.buildChatDragSnapshot(treeSnap, source)
        prevZone = null
        activeZone = null
        haptic()
        update()
      }, target.kind === 'projects-section' ? PROJECTS_HEAD_SPRING_EXPAND_MS : dt.CHAT_SPRING_EXPAND_MS)
    }

    const doLift = () => {
      lifted = true
      const hadPinList = Boolean(scroller.querySelector('.pin-list'))
      scroller.classList.add('is-dragging')
      const dragEl = container.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)
      const rowEl = dragEl?.querySelector<HTMLElement>('.session-row') ?? dragEl
      const dragRect = dragEl?.getBoundingClientRect()
      const scrollerRect = scroller.getBoundingClientRect()
      ghostLeft = Math.round(dragRect && dragRect.width > 0 ? dragRect.left : scrollerRect.left + 12)
      ghostWidth = Math.max(160, Math.round(dragRect && dragRect.width > 0 ? dragRect.width : scrollerRect.width - 24))
      const measuredH = (rowEl && rowEl.offsetHeight > 0 ? rowEl.offsetHeight : dragRect?.height) || 44
      ghostHeight = Math.max(40, Math.round(measuredH))
      const baseTop = dragRect ? dragRect.top : rowTop
      grabOffsetY = Math.max(8, Math.min(ghostHeight - 8, pointerY - baseTop))
      ghostYRef.current = computeGhostY(lastY)
      flushSync(() => {
        opts.onLift?.()
        setView({ list, id, lifted: true, isTouch, ghostLeft, ghostWidth, ghostHeight })
      })
      treeSnap = dt.buildDragTreeSnapshot(scroller)
      chatSnap = dt.buildChatDragSnapshot(treeSnap, source)
      if (!hadPinList && Boolean(treeSnap.pinList) && source.kind !== 'pinned' && lastY >= pointerY - 4) {
        suppressInitialPin = true
        pinSuppressAnchorY = lastY
      }
    }

    const update = () => {
      if (!lifted) {
        if (Math.abs(lastY - pointerY) < 10) return
        doLift()
        raf = requestAnimationFrame(frame)
      }
      moveGhost()
      if (!treeSnap || !chatSnap) return

      const py = lastY - treeSnap.scrollerTop + scroller.scrollTop
      const rawZone = dt.resolveChatDropZone(py, chatSnap, prevZone)
      let zone = rawZone
      if (suppressInitialPin) {
        if (rawZone.kind !== 'pin' || lastY < pinSuppressAnchorY - 12) {
          suppressInitialPin = false
        } else {
          zone = {
            kind: 'none',
            minY: rawZone.minY,
            maxY: rawZone.maxY,
            isNoOp: true,
            plan: makeHoldPlan()
          }
        }
      }

      // Monotonic spring-expand for collapsed folders, collapsed projects, and collapsed Projects section
      const projectsHead = treeSnap.projectsHead
      const overCollapsedProjectsHead =
        Boolean(opts.onExpandProjectsSection) &&
        !springExpandedProjectsSection &&
        Boolean(projectsHead) &&
        !scroller.querySelector('.projects-list') &&
        py >= projectsHead!.top &&
        py <= projectsHead!.bottom

      if (overCollapsedProjectsHead) {
        if (springTarget?.kind !== 'projects-section') {
          scheduleSpring({ kind: 'projects-section', id: 'projects' }, py)
        } else if (Math.abs(py - springAnchorY) > dt.CHAT_MERGE_ANCHOR_RADIUS_PX) {
          scheduleSpring({ kind: 'projects-section', id: 'projects' }, py)
        }
      } else if (
        zone.kind === 'folder' &&
        zone.isCollapsedTarget &&
        !zone.isNoOp &&
        zone.folderId &&
        !springExpandedIds.has(zone.folderId)
      ) {
        if (springTarget?.kind !== 'folder' || springTarget.id !== zone.folderId) {
          scheduleSpring({ kind: 'folder', id: zone.folderId }, py)
        } else if (Math.abs(py - springAnchorY) > dt.CHAT_MERGE_ANCHOR_RADIUS_PX) {
          scheduleSpring({ kind: 'folder', id: zone.folderId }, py)
        }
      } else if (
        zone.kind === 'project' &&
        zone.isCollapsedTarget &&
        !zone.isNoOp &&
        zone.projectId &&
        !springExpandedProjectIds.has(zone.projectId)
      ) {
        if (springTarget?.kind !== 'project' || springTarget.id !== zone.projectId) {
          scheduleSpring({ kind: 'project', id: zone.projectId }, py)
        } else if (Math.abs(py - springAnchorY) > dt.CHAT_MERGE_ANCHOR_RADIUS_PX) {
          scheduleSpring({ kind: 'project', id: zone.projectId }, py)
        }
      } else {
        clearSpring()
      }

      // Hold-to-create-folder merge for any chat held over another non-pinned chat (date section, folder, or project)
      const canMerge =
        Boolean(opts.onMergeCreate) &&
        !overCollapsedProjectsHead &&
        zone.kind !== 'pin' &&
        !zone.isCollapsedTarget
      if (!canMerge) {
        clearMerge()
      } else {
        const vacateShift =
          zone.kind === 'unfolder' || zone.kind === 'unpin' || zone.kind === 'unproject'
            ? (zone.plan.vacate ?? null)
            : null
        const hit = dt.findChatMergeTarget(py, chatSnap, vacateShift)
        if (!hit) {
          clearMerge()
        } else {
          const hitKey = mergeTargetKey(hit)
          const keepVacate = Boolean(vacateShift && hit.leafIndex >= vacateShift.leafEnd)
          if (hitKey !== mergeKey) {
            clearMerge()
            mergeTarget = hit
            mergeKey = hitKey
            mergeKeepVacate = keepVacate
            mergeAnchorY = py
            scheduleMergeTimers(hit, hitKey, keepVacate)
          } else if (mergePhase === '' && Math.abs(py - mergeAnchorY) > dt.CHAT_MERGE_ANCHOR_RADIUS_PX) {
            mergeAnchorY = py
            mergeKeepVacate = keepVacate
            scheduleMergeTimers(hit, hitKey, keepVacate)
          }
        }
      }

      const mergeActive = mergePhase === 'charging' || mergePhase === 'ready'
      const plan = mergeActive ? makeHoldPlan(mergeKeepVacate) : zone.plan
      displacer.apply(treeSnap, plan)

      const nextHover: ChatDragHoverKind = mergeActive
        ? ''
        : zone.kind === 'pin' && source.kind !== 'pinned'
          ? 'pin'
          : zone.kind === 'unpin'
            ? 'unpin'
            : zone.kind === 'unfolder'
              ? 'unfolder'
              : zone.kind === 'unproject'
                ? 'unproject'
                : ''
      const nextFolderId = mergeActive
        ? null
        : zone.kind === 'folder' && zone.folderId && !(source.kind === 'folder' && source.folderId === zone.folderId)
          ? zone.folderId
          : null
      const nextProjectId = mergeActive
        ? null
        : zone.kind === 'project' && zone.projectId && !(source.kind === 'project' && source.projectId === zone.projectId)
          ? zone.projectId
          : null

      if (prevZone && zone !== prevZone && !mergePhase) {
        if (
          nextFolderId !== lastHoverFolderId ||
          nextProjectId !== lastHoverProjectId ||
          nextHover !== lastHoverKind ||
          (!zone.isNoOp && zone.index !== prevZone.index)
        ) {
          haptic()
        }
      }

      prevZone = suppressInitialPin ? null : zone
      activeZone = zone

      if (nextHover !== lastHoverKind || nextFolderId !== lastHoverFolderId || nextProjectId !== lastHoverProjectId) {
        lastHoverKind = nextHover
        lastHoverFolderId = nextFolderId
        lastHoverProjectId = nextProjectId
        opts.onHoverChange?.(nextHover, nextFolderId, nextProjectId)
      }
    }

    const frame = () => {
      if (done) return
      if (lifted && treeSnap) {
        const prev = scroller.scrollTop
        const sTop = treeSnap.scrollerTop
        const sBottom = sTop + treeSnap.scrollerHeight
        const edge = 72
        if (lastY < sTop + edge) scroller.scrollTop -= Math.ceil((sTop + edge - lastY) / 6)
        else if (lastY > sBottom - edge) scroller.scrollTop += Math.ceil((lastY - (sBottom - edge)) / 6)
        if (scroller.scrollTop !== prev) update()
      }
      raf = requestAnimationFrame(frame)
    }
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return
      sawPointerMove = true
      lastY = e.clientY
      update()
    }
    const onTouch = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault() // keep the browser from scrolling (and cancelling) under the drag
      if (sawPointerMove) return
      const t = e.touches[0]
      if (t) {
        lastY = t.clientY
        update()
      }
    }
    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerId === pointerId) finish(true)
    }
    const onPointerCancel = (e: PointerEvent) => {
      if (e.pointerId === pointerId) finish(false)
    }
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length === 0) finish(true)
    }
    const onCancel = () => finish(false)
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish(false)
    }
    const cleanup = () => {
      if (done) return
      done = true
      cancelAnimationFrame(raf)
      clearSpring()
      clearMerge()
      displacer.clearImmediate()
      scroller.classList.remove('is-dragging')
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('touchmove', onTouch)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onCancel)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onCancel)
      active.current = null
      holdChatSnapshot(false)
    }
    function finish(doCommit: boolean) {
      if (done) return
      const wasLifted = lifted
      const finalMergeTarget = mergeTarget
      const finalMergePhase = mergePhase
      const finalZone = activeZone
      const finalSnap = chatSnap
      const finalTree = treeSnap
      const ghostSnap = wasLifted ? dropFx.armGhost(ghostRef.current) : null
      cleanup()

      let dropZone = finalZone
      if (doCommit && wasLifted && !(finalMergePhase === 'ready' && finalMergeTarget && opts.onMergeCreate)) {
        if (!dropZone && finalTree && finalSnap) {
          const py = lastY - finalTree.scrollerTop + scroller.scrollTop
          dropZone = dt.resolveChatDropZone(py, finalSnap, prevZone)
        }
      }

      let landingPlan: DropLandingPlan | null = null
      const commitAll = () => {
        setView(null)
        opts.onEnd?.()
        if (!doCommit) {
          opts.onCancel?.()
          if (wasLifted) landingPlan = { kind: 'row', chatId: id, projectId: source.projectId, isCancel: true }
          return
        }
        if (!wasLifted) {
          opts.onStill?.()
          return
        }
        if (finalMergePhase === 'ready' && finalMergeTarget && opts.onMergeCreate) {
          const createdId = opts.onMergeCreate({
            targetId: finalMergeTarget.id,
            folderId: finalMergeTarget.folderId,
            projectId: finalMergeTarget.projectId
          })
          landingPlan = createdId
            ? { kind: 'merge-folder', folderId: createdId, chatId: id }
            : { kind: 'row', chatId: id, isCancel: false }
          return
        }
        if (!dropZone || dropZone.isNoOp || dropZone.kind === 'none') {
          opts.onCancel?.()
          landingPlan = { kind: 'row', chatId: id, projectId: source.projectId, isCancel: true }
          return
        }
        opts.onDrop(dropZone)
        if (dropZone.kind === 'project' && dropZone.projectId && dropZone.isCollapsedTarget) {
          landingPlan = { kind: 'collapsed-project', projectId: dropZone.projectId, itemKind: 'chat' }
        } else if (dropZone.kind === 'project' && dropZone.projectId) {
          landingPlan = { kind: 'row', chatId: id, projectId: dropZone.projectId, isCancel: false }
        } else if (dropZone.kind === 'folder' && dropZone.folderId && dropZone.isCollapsedTarget) {
          landingPlan = { kind: 'collapsed-folder', folderId: dropZone.folderId, itemKind: 'chat' }
        } else if (dropZone.kind === 'folder' && dropZone.folderId) {
          landingPlan = { kind: 'row', chatId: id, projectId: dropZone.projectId, isCancel: false }
        } else {
          landingPlan = { kind: 'row', chatId: id, isCancel: false }
        }
      }

      if (ghostSnap) {
        commitSync(commitAll)
        if (landingPlan) {
          void dropFx.play(scroller, ghostSnap, landingPlan)
        } else {
          dropFx.cancelAll()
        }
      } else {
        commitAll()
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('touchmove', onTouch, { passive: false })
    window.addEventListener('touchend', onTouchEnd)
    window.addEventListener('touchcancel', onCancel)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onCancel)
    active.current = cleanup
    if (opts.immediate || !opts.onLift) {
      doLift()
      update()
      raf = requestAnimationFrame(frame)
    } else {
      setView({ list, id, lifted: false, isTouch, ghostLeft: 0, ghostWidth: 0, ghostHeight: 0 }) // held: show it lifted in place right away
    }
  }

  return { view, ghostRef, ghostYRef, begin }
}

// ── static-tree full-scope folder drag ───────────────────────
// Tree DOM stays stationary during folder drag (zero sibling shifting, zero transform transition on
// .folder-block). Full-scope geometry is snapshotted once on drag start (and re-snapshotted once after
// monotonic spring-load expand commits) in scroll-content coordinates into a contiguous, non-overlapping
// slot partition across every visible depth, plus stationary dwell-to-nest targets.
export type FolderDropIntent =
  | { kind: 'insert'; projectId?: string; parentId?: string; index: number; lineY: number; depth: number }
  | { kind: 'nest'; targetFolderId: string; projectId?: string; phase: 'charging' | 'ready'; depth: number }
  | { kind: 'project'; projectId: string; collapsed: boolean }
  | null

export interface FolderInsertSlot {
  projectId?: string
  parentId?: string
  index: number
  lineY: number
  depth: number
  minY: number
  maxY: number
}

export interface FolderNestTarget {
  id: string
  projectId?: string
  parentId?: string
  depth: number
  headerTop: number
  headerBottom: number
  dwellMinY: number
  dwellMaxY: number
  collapsed: boolean
  hasChildrenOrChats: boolean
}

export interface MeasuredProjectNode {
  id: string
  collapsed: boolean
  hasFoldersOrChats: boolean
  blockTop: number
  blockBottom: number
  headerTop: number
  headerBottom: number
  bodyTop?: number
  bodyBottom?: number
  folders: MeasuredFolderNode[]
}

export interface FolderProjectZone {
  projectId: string
  collapsed: boolean
  hasFoldersOrChats: boolean
  minY: number
  maxY: number
  headerTop: number
  headerBottom: number
  isNoOp: boolean
}

export interface FolderDragSnapshot {
  draggedId: string
  draggedProjectId?: string
  draggedParentId?: string
  draggedOriginalSiblingIndex: number
  slots: FolderInsertSlot[]
  nestTargets: FolderNestTarget[]
  projectZones: FolderProjectZone[]
}

export interface FolderIntentZone {
  intent: FolderDropIntent
  minY: number
  maxY: number
}

export interface MeasuredFolderNode {
  id: string
  projectId?: string
  parentId?: string
  depth: number
  collapsed: boolean
  hasChildrenOrChats: boolean
  blockTop: number
  blockBottom: number
  headerTop: number
  headerBottom: number
  chatsTop?: number
  chatsBottom?: number
  subfoldersBottom?: number
  children: MeasuredFolderNode[]
}

export interface FolderNestDwellState {
  targetId: string | null
  phase: '' | 'charging' | 'ready'
  anchorX: number
  anchorY: number
  anchorAt: number
  springTriggered: boolean
}

export interface FolderNestDwellResult {
  dwell: FolderNestDwellState
  shouldSpringExpandId: string | null
  anchorChanged: boolean
  becameReady: boolean
}

export const FOLDER_DRAG_HYSTERESIS_PX = 4
export const FOLDER_NEST_ANCHOR_RADIUS_PX = 6
export const FOLDER_NEST_CHARGE_MS = 120
export const FOLDER_NEST_READY_MS = 320
export const FOLDER_NEST_EXIT_HYSTERESIS_PX = 4
export const FOLDER_SPRING_EXPAND_MS = 650

const FOLDER_TOUCH_LONG_PRESS_MS = 320
const FOLDER_TOUCH_CANCEL_PX = 10
const FOLDER_DRAG_THRESHOLD_PX = 8
const FOLDER_TOUCH_GHOST_CLEARANCE_PX = 28
const FOLDER_EDGE_AUTOSCROLL_PX = 72
const FOLDER_EXIT_STRIP_PX = 12
const FOLDER_MIN_EXIT_SLOT_PX = 10

type FolderInsertIntent = Extract<NonNullable<FolderDropIntent>, { kind: 'insert' }>

function sameFolderIntent(a: FolderDropIntent, b: FolderDropIntent): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.kind !== b.kind) return false
  if (a.kind === 'nest' && b.kind === 'nest') {
    return a.targetFolderId === b.targetFolderId && a.phase === b.phase
  }
  if (a.kind === 'project' && b.kind === 'project') {
    return a.projectId === b.projectId && a.collapsed === b.collapsed
  }
  if (a.kind === 'insert' && b.kind === 'insert') {
    return (
      (a.projectId || undefined) === (b.projectId || undefined) &&
      (a.parentId || undefined) === (b.parentId || undefined) &&
      a.index === b.index &&
      a.depth === b.depth &&
      Math.abs(a.lineY - b.lineY) < 0.5
    )
  }
  return false
}

export function isNoOpFolderInsertSlot(
  slot: Pick<FolderInsertSlot, 'projectId' | 'parentId' | 'index'>,
  draggedParentId: string | undefined,
  draggedOriginalSiblingIndex: number,
  draggedProjectId?: string
): boolean {
  return (
    (slot.projectId || undefined) === (draggedProjectId || undefined) &&
    (slot.parentId || undefined) === (draggedParentId || undefined) &&
    slot.index === draggedOriginalSiblingIndex
  )
}

export function hasValidFolderDestination(snapshot: FolderDragSnapshot): boolean {
  if (snapshot.draggedOriginalSiblingIndex < 0) return false
  return (
    snapshot.nestTargets.length > 0 ||
    snapshot.projectZones.some(pz => !pz.isNoOp) ||
    snapshot.slots.some(s =>
      !isNoOpFolderInsertSlot(s, snapshot.draggedParentId, snapshot.draggedOriginalSiblingIndex, snapshot.draggedProjectId)
    )
  )
}

function spreadExitBoundaries(lo: number, hi: number, ideals: number[]): number[] {
  const k = ideals.length
  if (k === 0) return []
  const finiteHi = Number.isFinite(hi)
  const span = finiteHi ? hi - lo : Infinity
  const step = finiteHi ? (span > 0 ? Math.min(FOLDER_MIN_EXIT_SLOT_PX, span / (k + 1)) : 0) : FOLDER_MIN_EXIT_SLOT_PX
  const blocks: { sum: number; count: number }[] = []
  for (let i = 0; i < k; i++) {
    const w = ideals[i] - (i + 1) * step
    blocks.push({ sum: w, count: 1 })
    while (blocks.length >= 2) {
      const b = blocks[blocks.length - 1]
      const a = blocks[blocks.length - 2]
      if (a.sum / a.count > b.sum / b.count) {
        a.sum += b.sum
        a.count += b.count
        blocks.pop()
      } else {
        break
      }
    }
  }
  const hiBound = finiteHi ? hi - (k + 1) * step : Infinity
  const out: number[] = []
  let idx = 0
  for (const blk of blocks) {
    const avg = blk.sum / blk.count
    const clamped = Math.max(lo, Math.min(hiBound, avg))
    for (let j = 0; j < blk.count; j++) {
      out.push(clamped + (idx + 1) * step)
      idx++
    }
  }
  return out
}

export function buildFolderDragSnapshot(
  tree: readonly MeasuredFolderNode[],
  draggedId: string,
  draggedProjectId?: string,
  extraExcludedIds?: ReadonlySet<string>,
  fallbackOrigin?: { parentId?: string; siblingIndex: number },
  projects?: readonly MeasuredProjectNode[],
  rootDropArea?: { minY: number; lineY: number }
): FolderDragSnapshot {
  const normProject = draggedProjectId || undefined
  const hasProjectsArg = Array.isArray(projects) && projects.length > 0
  let draggedParentId: string | undefined
  let draggedOriginalSiblingIndex = -1
  const excludedIds = new Set<string>([draggedId])
  if (extraExcludedIds) {
    for (const id of extraExcludedIds) excludedIds.add(id)
  }

  const markSubtreeExcluded = (nodes: readonly MeasuredFolderNode[]) => {
    for (const n of nodes) {
      excludedIds.add(n.id)
      markSubtreeExcluded(n.children)
    }
  }

  const findDragged = (
    nodes: readonly MeasuredFolderNode[],
    parentId: string | undefined,
    scopeProject: string | undefined
  ): boolean => {
    const scoped = nodes.filter(n => (n.projectId || undefined) === scopeProject)
    const idx = scoped.findIndex(n => n.id === draggedId)
    if (idx >= 0) {
      draggedParentId = parentId
      draggedOriginalSiblingIndex = idx
      markSubtreeExcluded(scoped[idx].children)
      return true
    }
    for (const n of scoped) {
      if (findDragged(n.children, n.id, scopeProject)) return true
    }
    return false
  }

  let foundDragged = false
  if (hasProjectsArg && normProject) {
    const p = projects.find(x => x.id === normProject)
    if (p) foundDragged = findDragged(p.folders, undefined, normProject)
  }
  if (!foundDragged) {
    foundDragged = findDragged(tree, undefined, hasProjectsArg ? undefined : normProject)
  }
  if (!foundDragged && fallbackOrigin) {
    draggedParentId = fallbackOrigin.parentId || undefined
    draggedOriginalSiblingIndex = fallbackOrigin.siblingIndex
  }

  interface RawSlotEntry {
    projectId?: string
    parentId?: string
    index: number
    lineY: number
    depth: number
    boundaryFromPrev?: { y: number; isAnchor: boolean }
  }

  const nestTargets: FolderNestTarget[] = []
  const projectZones: FolderProjectZone[] = []
  const slots: FolderInsertSlot[] = []

  const walkScope = (
    nodes: readonly MeasuredFolderNode[],
    scopeProject: string | undefined
  ): RawSlotEntry[] => {
    const rawSlots: RawSlotEntry[] = []

    const walkSiblings = (
      list: readonly MeasuredFolderNode[],
      parentNode: MeasuredFolderNode | undefined,
      depth: number,
      pendingBoundary: { y: number; isAnchor: boolean } | undefined
    ): { y: number; isAnchor: boolean } | undefined => {
      const siblings = list.filter(n => (n.projectId || undefined) === scopeProject && !excludedIds.has(n.id))
      if (siblings.length === 0) {
        if (parentNode) {
          rawSlots.push({
            projectId: scopeProject,
            parentId: parentNode.id,
            index: 0,
            lineY: parentNode.chatsTop ?? parentNode.headerBottom,
            depth,
            boundaryFromPrev: pendingBoundary
          })
          return { y: parentNode.blockBottom - FOLDER_EXIT_STRIP_PX, isAnchor: false }
        }
        return undefined
      }

      let curBoundary = pendingBoundary
      for (let i = 0; i < siblings.length; i++) {
        const node = siblings[i]
        if (node.id !== draggedParentId) {
          const headerH = Math.max(0, node.headerBottom - node.headerTop)
          const pad = Math.min(8, headerH * 0.22)
          nestTargets.push({
            id: node.id,
            projectId: scopeProject,
            parentId: parentNode?.id,
            depth,
            headerTop: node.headerTop,
            headerBottom: node.headerBottom,
            dwellMinY: node.headerTop + pad,
            dwellMaxY: node.headerBottom - pad,
            collapsed: node.collapsed,
            hasChildrenOrChats: node.hasChildrenOrChats
          })
        }
        const lineY = i === 0 ? node.blockTop : (siblings[i - 1].blockBottom + node.blockTop) / 2
        rawSlots.push({
          projectId: scopeProject,
          parentId: parentNode?.id,
          index: i,
          lineY,
          depth,
          boundaryFromPrev: curBoundary
        })
        const headerMid = (node.headerTop + node.headerBottom) / 2
        if (node.collapsed) {
          curBoundary = { y: headerMid, isAnchor: true }
        } else {
          curBoundary = walkSiblings(node.children, node, depth + 1, { y: headerMid, isAnchor: true })
        }
      }

      const lastSibling = siblings[siblings.length - 1]
      const trailingLineY = parentNode
        ? (parentNode.subfoldersBottom ?? lastSibling.blockBottom)
        : lastSibling.blockBottom
      rawSlots.push({
        projectId: scopeProject,
        parentId: parentNode?.id,
        index: siblings.length,
        lineY: trailingLineY,
        depth,
        boundaryFromPrev: curBoundary
      })

      if (parentNode) {
        const hasBodyBelowSubfolders = parentNode.blockBottom - lastSibling.blockBottom > 18
        const exitY = hasBodyBelowSubfolders ? parentNode.blockBottom - FOLDER_EXIT_STRIP_PX : parentNode.blockBottom
        return { y: exitY, isAnchor: false }
      }
      return undefined
    }

    walkSiblings(nodes, undefined, 0, undefined)
    return rawSlots
  }

  const resolveRawSlots = (rawSlots: RawSlotEntry[], minBound: number, maxBound: number): FolderInsertSlot[] => {
    if (rawSlots.length === 0) return []
    const rawBounds = rawSlots.slice(1).map(r => r.boundaryFromPrev ?? { y: r.lineY, isAnchor: false })
    const resolved = new Array<number>(rawBounds.length)
    for (let i = 0; i < rawBounds.length; i++) {
      if (rawBounds[i].isAnchor) {
        resolved[i] = rawBounds[i].y
        continue
      }
      let j = i
      while (j + 1 < rawBounds.length && !rawBounds[j + 1].isAnchor) j++
      const lo = i > 0 ? resolved[i - 1] : minBound
      const hi = j + 1 < rawBounds.length ? rawBounds[j + 1].y : maxBound
      const spread = spreadExitBoundaries(
        lo,
        hi,
        rawBounds.slice(i, j + 1).map(b => b.y)
      )
      for (let k = 0; k < spread.length; k++) {
        resolved[i + k] = spread[k]
      }
      i = j
    }
    return rawSlots.map((r, idx) => ({
      projectId: r.projectId,
      parentId: r.parentId,
      index: r.index,
      lineY: r.lineY,
      depth: r.depth,
      minY: idx === 0 ? minBound : resolved[idx - 1],
      maxY: idx === rawSlots.length - 1 ? maxBound : resolved[idx]
    }))
  }

  if (hasProjectsArg) {
    for (let pi = 0; pi < projects.length; pi++) {
      const p = projects[pi]
      const prevBound = pi === 0 ? p.blockTop : (projects[pi - 1].blockBottom + p.blockTop) / 2
      const nextBound = pi === projects.length - 1 ? p.blockBottom : (p.blockBottom + projects[pi + 1].blockTop) / 2
      if (p.collapsed) {
        projectZones.push({
          projectId: p.id,
          collapsed: true,
          hasFoldersOrChats: p.hasFoldersOrChats,
          minY: prevBound,
          maxY: nextBound,
          headerTop: p.headerTop,
          headerBottom: p.headerBottom,
          isNoOp: false
        })
      } else {
        const projRawSlots = walkScope(p.folders, p.id)
        if (projRawSlots.length === 0) {
          projectZones.push({
            projectId: p.id,
            collapsed: false,
            hasFoldersOrChats: p.hasFoldersOrChats,
            minY: prevBound,
            maxY: nextBound,
            headerTop: p.headerTop,
            headerBottom: p.headerBottom,
            isNoOp: normProject === p.id && !draggedParentId
          })
        } else {
          projectZones.push({
            projectId: p.id,
            collapsed: false,
            hasFoldersOrChats: p.hasFoldersOrChats,
            minY: prevBound,
            maxY: p.headerBottom,
            headerTop: p.headerTop,
            headerBottom: p.headerBottom,
            isNoOp: normProject === p.id && !draggedParentId && draggedOriginalSiblingIndex === 0
          })
          slots.push(...resolveRawSlots(projRawSlots, p.headerBottom, nextBound))
        }
      }
    }

    const lastProjectBottom = projects[projects.length - 1].blockBottom
    const rootRawSlots = walkScope(tree, undefined)
    if (rootRawSlots.length > 0) {
      slots.push(...resolveRawSlots(rootRawSlots, lastProjectBottom, Infinity))
    } else if (rootDropArea) {
      slots.push({
        projectId: undefined,
        parentId: undefined,
        index: 0,
        lineY: rootDropArea.lineY,
        depth: 0,
        minY: Math.max(lastProjectBottom, rootDropArea.minY),
        maxY: Infinity
      })
    }
  } else {
    const rawSlots = walkScope(tree, normProject)
    slots.push(...resolveRawSlots(rawSlots, -Infinity, Infinity))
  }

  return {
    draggedId,
    draggedProjectId: normProject,
    draggedParentId,
    draggedOriginalSiblingIndex,
    slots,
    nestTargets,
    projectZones
  }
}

export function createFolderNestDwellState(): FolderNestDwellState {
  return { targetId: null, phase: '', anchorX: 0, anchorY: 0, anchorAt: 0, springTriggered: false }
}

export function evaluateFolderNestDwell(
  prev: FolderNestDwellState,
  px: number,
  py: number,
  now: number,
  snapshot: FolderDragSnapshot,
  springExpandedIds: ReadonlySet<string>
): FolderNestDwellResult {
  if (prev.phase === 'ready' && prev.targetId) {
    const locked = snapshot.nestTargets.find(t => t.id === prev.targetId)
    if (
      locked &&
      py >= locked.headerTop - FOLDER_NEST_EXIT_HYSTERESIS_PX &&
      py <= locked.headerBottom + FOLDER_NEST_EXIT_HYSTERESIS_PX
    ) {
      const dist = Math.hypot(px - prev.anchorX, py - prev.anchorY)
      if (dist > FOLDER_NEST_ANCHOR_RADIUS_PX) {
        return {
          dwell: { ...prev, anchorX: px, anchorY: py, anchorAt: now },
          shouldSpringExpandId: null,
          anchorChanged: true,
          becameReady: false
        }
      }
      const canSpring =
        !prev.springTriggered &&
        locked.collapsed &&
        locked.hasChildrenOrChats &&
        !springExpandedIds.has(locked.id)
      if (canSpring && now - prev.anchorAt >= FOLDER_SPRING_EXPAND_MS) {
        return {
          dwell: { ...prev, springTriggered: true },
          shouldSpringExpandId: locked.id,
          anchorChanged: false,
          becameReady: false
        }
      }
      return { dwell: prev, shouldSpringExpandId: null, anchorChanged: false, becameReady: false }
    }
  }

  let hit: FolderNestTarget | null = null
  let bestDist = Infinity
  for (const t of snapshot.nestTargets) {
    if (py >= t.dwellMinY && py <= t.dwellMaxY) {
      const center = (t.headerTop + t.headerBottom) / 2
      const d = Math.abs(py - center)
      if (d < bestDist) {
        bestDist = d
        hit = t
      }
    }
  }

  if (!hit) {
    const cleared = prev.targetId !== null || prev.phase !== ''
    return {
      dwell: cleared ? { targetId: null, phase: '', anchorX: px, anchorY: py, anchorAt: now, springTriggered: false } : prev,
      shouldSpringExpandId: null,
      anchorChanged: cleared,
      becameReady: false
    }
  }

  if (prev.targetId === hit.id && prev.phase !== 'ready') {
    const dist = Math.hypot(px - prev.anchorX, py - prev.anchorY)
    if (dist > FOLDER_NEST_ANCHOR_RADIUS_PX) {
      return {
        dwell: { targetId: hit.id, phase: '', anchorX: px, anchorY: py, anchorAt: now, springTriggered: false },
        shouldSpringExpandId: null,
        anchorChanged: true,
        becameReady: false
      }
    }
    const elapsed = now - prev.anchorAt
    if (elapsed >= FOLDER_NEST_READY_MS) {
      const canSpring =
        !prev.springTriggered &&
        hit.collapsed &&
        hit.hasChildrenOrChats &&
        !springExpandedIds.has(hit.id)
      const springNow = canSpring && elapsed >= FOLDER_SPRING_EXPAND_MS
      return {
        dwell: { ...prev, phase: 'ready', springTriggered: prev.springTriggered || springNow },
        shouldSpringExpandId: springNow ? hit.id : null,
        anchorChanged: false,
        becameReady: true
      }
    }
    if (elapsed >= FOLDER_NEST_CHARGE_MS) {
      if (prev.phase === 'charging') {
        return { dwell: prev, shouldSpringExpandId: null, anchorChanged: false, becameReady: false }
      }
      return {
        dwell: { ...prev, phase: 'charging' },
        shouldSpringExpandId: null,
        anchorChanged: false,
        becameReady: false
      }
    }
    return { dwell: prev, shouldSpringExpandId: null, anchorChanged: false, becameReady: false }
  }

  return {
    dwell: { targetId: hit.id, phase: '', anchorX: px, anchorY: py, anchorAt: now, springTriggered: false },
    shouldSpringExpandId: null,
    anchorChanged: true,
    becameReady: false
  }
}

export function resolveFolderDropIntent(
  py: number,
  snapshot: FolderDragSnapshot,
  prevZone: FolderIntentZone | null,
  activeNest?: { targetFolderId: string; phase: 'charging' | 'ready' } | null
): FolderIntentZone {
  if (activeNest) {
    const target = snapshot.nestTargets.find(t => t.id === activeNest.targetFolderId)
    if (target) {
      if (activeNest.phase === 'ready') {
        const minY = target.headerTop - FOLDER_NEST_EXIT_HYSTERESIS_PX
        const maxY = target.headerBottom + FOLDER_NEST_EXIT_HYSTERESIS_PX
        if (py >= minY && py <= maxY) {
          return {
            intent: { kind: 'nest', targetFolderId: target.id, projectId: target.projectId, phase: 'ready', depth: target.depth },
            minY,
            maxY
          }
        }
      } else if (py >= target.dwellMinY && py <= target.dwellMaxY) {
        return {
          intent: { kind: 'nest', targetFolderId: target.id, projectId: target.projectId, phase: 'charging', depth: target.depth },
          minY: target.dwellMinY,
          maxY: target.dwellMaxY
        }
      }
    }
  }

  const applyHysteresis = (rawZone: FolderIntentZone): FolderIntentZone => {
    if (!prevZone || prevZone.intent?.kind === 'nest') return rawZone
    if (sameFolderIntent(rawZone.intent, prevZone.intent)) {
      return { intent: prevZone.intent, minY: rawZone.minY, maxY: rawZone.maxY }
    }
    if (py >= prevZone.minY - FOLDER_DRAG_HYSTERESIS_PX && py <= prevZone.maxY + FOLDER_DRAG_HYSTERESIS_PX) {
      return prevZone
    }
    return rawZone
  }

  if (snapshot.projectZones.length > 0) {
    for (const pz of snapshot.projectZones) {
      if (py >= pz.minY && py < pz.maxY) {
        return applyHysteresis({
          intent: pz.isNoOp ? null : { kind: 'project', projectId: pz.projectId, collapsed: pz.collapsed },
          minY: pz.minY,
          maxY: pz.maxY
        })
      }
    }
  }

  if (snapshot.slots.length === 0) {
    return applyHysteresis({ intent: null, minY: -Infinity, maxY: Infinity })
  }

  let slot: FolderInsertSlot | null = null
  if (snapshot.projectZones.length === 0) {
    slot = snapshot.slots[snapshot.slots.length - 1]
    for (const s of snapshot.slots) {
      if (py < s.maxY) {
        slot = s
        break
      }
    }
  } else {
    for (const s of snapshot.slots) {
      if (py >= s.minY && py < s.maxY) {
        slot = s
        break
      }
    }
  }

  if (!slot) {
    const firstMinY = Math.min(
      ...snapshot.projectZones.map(z => z.minY),
      ...snapshot.slots.map(s => s.minY)
    )
    return applyHysteresis({ intent: null, minY: -Infinity, maxY: firstMinY })
  }

  const isNoOp = isNoOpFolderInsertSlot(
    slot,
    snapshot.draggedParentId,
    snapshot.draggedOriginalSiblingIndex,
    snapshot.draggedProjectId
  )
  const rawZone: FolderIntentZone = {
    intent: isNoOp
      ? null
      : {
          kind: 'insert',
          projectId: slot.projectId,
          parentId: slot.parentId,
          index: slot.index,
          lineY: slot.lineY,
          depth: slot.depth
        },
    minY: slot.minY,
    maxY: slot.maxY
  }

  return applyHysteresis(rawZone)
}

interface FolderTreeDragState {
  folderId: string
  draggedProjectId?: string
  name: string
  count: number
  open: boolean
  isTouch: boolean
  scroller: HTMLElement
  ghostLeft: number
  ghostWidth: number
  lineBaseInset: number
  maxLineInset: number
  intent: FolderDropIntent
  fallbackInsert: FolderInsertIntent | null
  visualLineY: number | null
  springExpandedIds: ReadonlySet<string>
  springExpandedProjectIds: ReadonlySet<string>
}

interface ProjectFolderTreeEntry {
  project: Project
  open: boolean
  folderTree: FolderNode[]
  hasChats: boolean
}

function useFolderTreeDrag(dropFx: LazyDropFx) {
  const [state, setState] = useState<FolderTreeDragState | null>(null)
  const ghostRef = useRef<HTMLDivElement | null>(null)
  const ghostYRef = useRef(0)
  const displacerRef = useRef<TreeDragDisplacer | null>(null)
  const active = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      active.current?.()
      displacerRef.current?.destroy()
      displacerRef.current = null
    },
    []
  )

  const begin = (params: {
    folder: ChatFolder
    allFolders: ChatFolder[]
    totalRows: number
    open: boolean
    getTrees: () => { rootTree: FolderNode[]; projects: ProjectFolderTreeEntry[] }
    blockRefs: Record<string, HTMLDivElement | null>
    projectBlockRefs: Record<string, HTMLDivElement | null>
    canExpandProjects?: boolean
    onExpandProjectsSection?: () => void
    onSpringExpandProject?: (projectId: string) => void
    onEnd?: () => void
    pointerX: number
    pointerY: number
    pointerId: number
    pointerType: string
    onCommit: (intent: NonNullable<FolderDropIntent>, opts?: { keepCollapsed?: boolean }) => boolean | void
  }): boolean => {
    const loaded = getDragTree()
    if (!loaded) {
      void loadDragTree().catch(() => {})
      return false
    }
    const dt = loaded
    dropFx.cancelAll()
    active.current?.()
    const {
      folder,
      allFolders,
      totalRows,
      open,
      getTrees,
      blockRefs,
      projectBlockRefs,
      canExpandProjects,
      onExpandProjectsSection,
      onSpringExpandProject,
      onEnd,
      pointerX,
      pointerY,
      pointerId,
      pointerType,
      onCommit
    } = params
    const draggedBlock = blockRefs[folder.id]
    const scrollerEl = (draggedBlock?.closest('.drawer-list') as HTMLElement | null) ?? null
    if (!draggedBlock || !scrollerEl) return false
    const scroller: HTMLElement = scrollerEl
    const displacer = (displacerRef.current ??= new dt.TreeDragDisplacer())

    const scrollerRect = scroller.getBoundingClientRect()
    const draggedHeader = draggedBlock.querySelector<HTMLElement>(':scope > .folder-row') ?? draggedBlock
    const draggedHeaderRect = draggedHeader.getBoundingClientRect()
    const ghostLeft = Math.round(scrollerRect.left + 12)
    const ghostWidth = Math.max(160, Math.round(scrollerRect.width - 24))
    const lineBaseInset = folder.projectId ? 34 : 12
    const maxLineInset = Math.max(lineBaseInset, Math.round(scrollerRect.width - 48))
    const grabOffsetY = Math.max(12, Math.min(36, draggedHeaderRect.height / 2))
    const isTouch = pointerType === 'touch'
    const initialGhostHeight = Math.max(40, Math.round(draggedHeaderRect.height))
    const draggedProjectId = folder.projectId || undefined
    const excludedDescendants = descendantFolderIds(allFolders, folder.id)
    const springExpandedIds = new Set<string>()
    const springExpandedProjectIds = new Set<string>()
    let springExpandedProjectsSection = false

    const computeGhostY = (clientY: number) => {
      if (isTouch) {
        const h = ghostRef.current?.offsetHeight || initialGhostHeight
        return Math.max(8, Math.round(clientY - h - FOLDER_TOUCH_GHOST_CLEARANCE_PX))
      }
      return Math.round(clientY - grabOffsetY)
    }

    const measureSnapshot = (): FolderDragSnapshot => {
      const sRect = scroller.getBoundingClientRect()
      const sTop = sRect.top + scroller.clientTop
      const sScrollTop = scroller.scrollTop
      const toY = (viewportY: number) => viewportY - sTop + sScrollTop

      const measureNodes = (list: FolderNode[]): MeasuredFolderNode[] => {
        const out: MeasuredFolderNode[] = []
        for (const node of list) {
          const block = blockRefs[node.folder.id]
          if (!block) continue
          const bRect = block.getBoundingClientRect()
          if (bRect.height <= 0) continue
          const header = block.querySelector<HTMLElement>(':scope > .folder-row') ?? block
          const hRect = header.getBoundingClientRect()
          const chatsEl = block.querySelector<HTMLElement>(':scope > .folder-chats')
          const chatsRect = chatsEl ? chatsEl.getBoundingClientRect() : null
          const subfoldersEl = chatsEl?.querySelector<HTMLElement>(':scope > .folder-subfolders') ?? null
          const subRect = subfoldersEl ? subfoldersEl.getBoundingClientRect() : null
          const isOpen = node.folder.id !== folder.id && (springExpandedIds.has(node.folder.id) || !node.folder.collapsed)
          const measuredChildren = isOpen && chatsEl ? measureNodes(node.children) : []
          out.push({
            id: node.folder.id,
            projectId: node.folder.projectId || undefined,
            parentId: node.folder.parentId || undefined,
            depth: node.depth,
            collapsed: !isOpen || !chatsEl,
            hasChildrenOrChats: node.children.length > 0 || node.rows.length > 0,
            blockTop: toY(bRect.top),
            blockBottom: toY(bRect.bottom),
            headerTop: toY(hRect.top),
            headerBottom: toY(hRect.bottom),
            chatsTop: chatsRect && chatsRect.height > 0 ? toY(chatsRect.top) : undefined,
            chatsBottom: chatsRect && chatsRect.height > 0 ? toY(chatsRect.bottom) : undefined,
            subfoldersBottom: subRect && subRect.height > 0 ? toY(subRect.bottom) : undefined,
            children: measuredChildren
          })
        }
        return out
      }

      const { rootTree, projects } = getTrees()
      const measuredProjects: MeasuredProjectNode[] = []
      for (const entry of projects) {
        const pBlock = projectBlockRefs[entry.project.id]
        if (!pBlock) continue
        const bRect = pBlock.getBoundingClientRect()
        if (bRect.height <= 0) continue
        const header = pBlock.querySelector<HTMLElement>(':scope > .project-row') ?? pBlock
        const hRect = header.getBoundingClientRect()
        const bodyEl = pBlock.querySelector<HTMLElement>(':scope > .project-body')
        const bodyRect = bodyEl ? bodyEl.getBoundingClientRect() : null
        const isProjectOpen = Boolean(bodyEl && bodyRect && bodyRect.height > 0)
        measuredProjects.push({
          id: entry.project.id,
          collapsed: !isProjectOpen,
          hasFoldersOrChats: entry.folderTree.length > 0 || entry.hasChats,
          blockTop: toY(bRect.top),
          blockBottom: toY(bRect.bottom),
          headerTop: toY(hRect.top),
          headerBottom: toY(hRect.bottom),
          bodyTop: bodyRect && bodyRect.height > 0 ? toY(bodyRect.top) : undefined,
          bodyBottom: bodyRect && bodyRect.height > 0 ? toY(bodyRect.bottom) : undefined,
          folders: isProjectOpen ? measureNodes(entry.folderTree) : []
        })
      }

      let rootDropArea: { minY: number; lineY: number } | undefined
      if (measuredProjects.length > 0) {
        const lastProjBottom = measuredProjects[measuredProjects.length - 1].blockBottom
        const pinEl = scroller.querySelector<HTMLElement>('.pin-list')
        const viewBarEl = scroller.querySelector<HTMLElement>('.drawer-view-bar')
        const projSecEl = scroller.querySelector<HTMLElement>('.projects-section')
        const anchorEl = pinEl ?? viewBarEl ?? projSecEl
        const anchorRect = anchorEl ? anchorEl.getBoundingClientRect() : null
        const lineY = anchorRect && anchorRect.height > 0 ? toY(anchorRect.bottom) + 4 : lastProjBottom + 8
        rootDropArea = { minY: lastProjBottom, lineY }
      }

      return buildFolderDragSnapshot(
        measureNodes(rootTree),
        folder.id,
        draggedProjectId,
        excludedDescendants,
        undefined,
        measuredProjects.length > 0 ? measuredProjects : undefined,
        rootDropArea
      )
    }

    ghostYRef.current = computeGhostY(pointerY)
    scroller.classList.add('is-dragging')
    const baseState: FolderTreeDragState = {
      folderId: folder.id,
      draggedProjectId,
      name: folder.name,
      count: totalRows,
      open,
      isTouch,
      scroller,
      ghostLeft,
      ghostWidth,
      lineBaseInset,
      maxLineInset,
      intent: null,
      fallbackInsert: null,
      visualLineY: null,
      springExpandedIds: new Set(),
      springExpandedProjectIds: new Set()
    }
    if (open) {
      flushSync(() => {
        setState(baseState)
      })
    }
    let snapshot = measureSnapshot()
    if (!hasValidFolderDestination(snapshot) && !canExpandProjects) {
      scroller.classList.remove('is-dragging')
      if (open) flushSync(() => setState(null))
      return false
    }
    let treeSnap = dt.buildDragTreeSnapshot(scroller)
    const scrollerTop = treeSnap.scrollerTop
    const scrollerLeft = treeSnap.scrollerLeft
    const initialDraggedNode = treeSnap.foldersById.get(folder.id) ?? null
    const draggedStep = initialDraggedNode
      ? dt.computeIntraListStep(initialDraggedNode, initialDraggedNode.parent)
      : initialGhostHeight

    holdChatSnapshot(true)
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'grabbing'
    document.body.style.userSelect = 'none'
    haptic()

    let lastX = pointerX
    let lastY = pointerY
    let done = false
    let raf = 0
    let sawPointerMove = false
    let chargeTimer: ReturnType<typeof setTimeout> | null = null
    let readyTimer: ReturnType<typeof setTimeout> | null = null
    let springTimer: ReturnType<typeof setTimeout> | null = null
    let projectSpringId: string | null = null
    let projectSpringAnchorX = 0
    let projectSpringAnchorY = 0
    let projectSpringTimer: ReturnType<typeof setTimeout> | null = null
    let projectsHeadAnchorY = 0
    let projectsHeadTimer: ReturnType<typeof setTimeout> | null = null
    let dwell = createFolderNestDwellState()
    let prevInsertZone: FolderIntentZone | null = null
    let currentIntent: FolderDropIntent = null
    let currentFallbackInsert: FolderInsertIntent | null = null
    let currentVisualLineY: number | null = null

    const clearProjectSpring = () => {
      if (projectSpringTimer) {
        clearTimeout(projectSpringTimer)
        projectSpringTimer = null
      }
      projectSpringId = null
    }

    const clearProjectsHeadTimer = () => {
      if (projectsHeadTimer) {
        clearTimeout(projectsHeadTimer)
        projectsHeadTimer = null
      }
    }

    const clearDwellTimers = () => {
      if (chargeTimer) {
        clearTimeout(chargeTimer)
        chargeTimer = null
      }
      if (readyTimer) {
        clearTimeout(readyTimer)
        readyTimer = null
      }
      if (springTimer) {
        clearTimeout(springTimer)
        springTimer = null
      }
    }

    const moveGhost = () => {
      const y = computeGhostY(lastY)
      ghostYRef.current = y
      const el = ghostRef.current
      if (el) el.style.transform = `translate3d(${ghostLeft}px, ${y}px, 0)`
    }

    const scheduleDwellTimers = () => {
      clearDwellTimers()
      if (done || !dwell.targetId) return
      const targetId = dwell.targetId
      const anchorAt = dwell.anchorAt
      const target = snapshot.nestTargets.find(t => t.id === targetId)
      if (!target) return
      if (dwell.phase === '') {
        chargeTimer = setTimeout(() => {
          chargeTimer = null
          if (done || dwell.targetId !== targetId || dwell.anchorAt !== anchorAt) return
          updateIntent(Math.max(performance.now(), anchorAt + FOLDER_NEST_CHARGE_MS))
        }, FOLDER_NEST_CHARGE_MS)
        readyTimer = setTimeout(() => {
          readyTimer = null
          if (done || dwell.targetId !== targetId || dwell.anchorAt !== anchorAt) return
          updateIntent(Math.max(performance.now(), anchorAt + FOLDER_NEST_READY_MS))
        }, FOLDER_NEST_READY_MS)
      }
      if (target.collapsed && target.hasChildrenOrChats && !springExpandedIds.has(targetId) && !dwell.springTriggered) {
        springTimer = setTimeout(() => {
          springTimer = null
          if (done || dwell.targetId !== targetId || dwell.anchorAt !== anchorAt) return
          updateIntent(Math.max(performance.now(), anchorAt + FOLDER_SPRING_EXPAND_MS))
        }, FOLDER_SPRING_EXPAND_MS)
      }
    }

    const scheduleProjectSpring = (projectId: string, px: number, py: number) => {
      clearProjectSpring()
      projectSpringId = projectId
      projectSpringAnchorX = px
      projectSpringAnchorY = py
      projectSpringTimer = setTimeout(() => {
        projectSpringTimer = null
        if (done || projectSpringId !== projectId) return
        if (springExpandedProjectIds.has(projectId)) return
        springExpandedProjectIds.add(projectId)
        projectSpringId = null
        const expandedCopy = new Set(springExpandedProjectIds)
        displacer.clearImmediate()
        flushSync(() => {
          onSpringExpandProject?.(projectId)
          setState(cur => (cur ? { ...cur, springExpandedProjectIds: expandedCopy } : cur))
        })
        snapshot = measureSnapshot()
        treeSnap = dt.buildDragTreeSnapshot(scroller)
        prevInsertZone = null
        haptic()
        updateIntent()
      }, FOLDER_SPRING_EXPAND_MS)
    }

    const scheduleProjectsHeadExpand = (py: number) => {
      clearProjectsHeadTimer()
      projectsHeadAnchorY = py
      projectsHeadTimer = setTimeout(() => {
        projectsHeadTimer = null
        if (done || springExpandedProjectsSection) return
        springExpandedProjectsSection = true
        displacer.clearImmediate()
        flushSync(() => {
          onExpandProjectsSection?.()
        })
        snapshot = measureSnapshot()
        treeSnap = dt.buildDragTreeSnapshot(scroller)
        prevInsertZone = null
        haptic()
        updateIntent()
      }, PROJECTS_HEAD_SPRING_EXPAND_MS)
    }

    const updateIntent = (now = performance.now(), emitState = true) => {
      const px = lastX - scrollerLeft + scroller.scrollLeft
      const py = lastY - scrollerTop + scroller.scrollTop

      // Hover over collapsed Projects section header to spring-open Projects
      const projectsHead = treeSnap.projectsHead
      const overCollapsedProjectsHead =
        Boolean(onExpandProjectsSection) &&
        !springExpandedProjectsSection &&
        Boolean(projectsHead) &&
        !scroller.querySelector('.projects-list') &&
        py >= projectsHead!.top &&
        py <= projectsHead!.bottom
      if (overCollapsedProjectsHead) {
        if (!projectsHeadTimer || Math.abs(py - projectsHeadAnchorY) > FOLDER_NEST_ANCHOR_RADIUS_PX) {
          scheduleProjectsHeadExpand(py)
        }
      } else {
        clearProjectsHeadTimer()
      }

      const res = evaluateFolderNestDwell(dwell, px, py, now, snapshot, springExpandedIds)
      dwell = res.dwell
      if (res.becameReady) haptic()
      if (res.shouldSpringExpandId && !springExpandedIds.has(res.shouldSpringExpandId)) {
        springExpandedIds.add(res.shouldSpringExpandId)
        const expandedCopy = new Set(springExpandedIds)
        displacer.clearImmediate()
        flushSync(() => {
          setState(cur => (cur ? { ...cur, springExpandedIds: expandedCopy } : cur))
        })
        snapshot = measureSnapshot()
        treeSnap = dt.buildDragTreeSnapshot(scroller)
        prevInsertZone = null
      }
      if (res.anchorChanged) scheduleDwellTimers()

      const insertZone = resolveFolderDropIntent(py, snapshot, prevInsertZone)
      prevInsertZone = insertZone
      const nextFallbackInsert: FolderInsertIntent | null =
        insertZone.intent?.kind === 'insert' ? insertZone.intent : null
      const activeNest =
        dwell.targetId && (dwell.phase === 'charging' || dwell.phase === 'ready')
          ? { targetFolderId: dwell.targetId, phase: dwell.phase }
          : null
      const resolvedZone = activeNest
        ? resolveFolderDropIntent(py, snapshot, prevInsertZone, activeNest)
        : insertZone
      const nextIntent = resolvedZone.intent

      // Dwell-to-spring-expand on a collapsed project block
      if (
        nextIntent?.kind === 'project' &&
        nextIntent.collapsed &&
        !springExpandedProjectIds.has(nextIntent.projectId)
      ) {
        if (
          projectSpringId !== nextIntent.projectId ||
          Math.hypot(px - projectSpringAnchorX, py - projectSpringAnchorY) > FOLDER_NEST_ANCHOR_RADIUS_PX
        ) {
          scheduleProjectSpring(nextIntent.projectId, px, py)
        }
      } else {
        clearProjectSpring()
      }

      const draggedNode = treeSnap.foldersById.get(folder.id) ?? null
      const draggedLeaves = draggedNode
        ? { leafStart: draggedNode.leafStart, leafEnd: draggedNode.leafEnd }
        : null
      let plan: DisplacementPlan = { draggedLeaves, vacate: null, insert: null, highlight: null }
      let nextVisualLineY: number | null = null

      if (nextIntent?.kind === 'nest') {
        const targetNode = treeSnap.foldersById.get(nextIntent.targetFolderId) ?? null
        plan = {
          draggedLeaves,
          vacate: null,
          insert: null,
          highlight: targetNode
            ? {
                key: `folder:${nextIntent.targetFolderId}`,
                kind: 'folder',
                tone: nextIntent.phase,
                node: targetNode
              }
            : null
        }
        if (nextIntent.phase === 'charging' && nextFallbackInsert) {
          nextVisualLineY = nextFallbackInsert.lineY
        }
      } else if (nextIntent?.kind === 'project') {
        plan = dt.resolveFolderInsertDisplacement(
          treeSnap,
          folder.id,
          draggedStep,
          nextIntent,
          nextIntent.projectId
        )
        nextVisualLineY = null
      } else if (nextIntent?.kind === 'insert') {
        const candidatePlan = dt.resolveFolderInsertDisplacement(
          treeSnap,
          folder.id,
          draggedStep,
          nextIntent,
          nextIntent.projectId
        )
        let holdForDwell = false
        if (dwell.targetId && dwell.phase === '') {
          const dwellNode = treeSnap.foldersById.get(dwell.targetId) ?? null
          if (dwellNode) {
            let topShift = 0
            if (
              candidatePlan.vacate &&
              candidatePlan.vacate.delta !== 0 &&
              candidatePlan.vacate.leafEnd <= dwellNode.leafStart
            ) {
              topShift -= candidatePlan.vacate.delta
            }
            const ins = candidatePlan.insert
            const insDelta = ins ? Math.max(0, ins.delta - (ins.emptyReplaceH ?? 0)) : 0
            if (ins && insDelta > 0 && ins.cutLeafIdx <= dwellNode.leafStart) {
              topShift += insDelta
            }
            if (Math.abs(topShift) > 0.001) {
              holdForDwell = true
            }
          }
        }
        if (holdForDwell) {
          plan = { draggedLeaves, vacate: null, insert: null, highlight: null }
          nextVisualLineY = nextIntent.lineY
        } else {
          plan = candidatePlan
          const ins = candidatePlan.insert
          const insertDelta = ins ? Math.max(0, ins.delta - (ins.emptyReplaceH ?? 0)) : 0
          if (ins && insertDelta > 0) {
            const vac = candidatePlan.vacate && candidatePlan.vacate.delta !== 0 ? candidatePlan.vacate : null
            const sAbove = vac && vac.leafEnd <= ins.cutLeafIdx ? -vac.delta : 0
            nextVisualLineY = nextIntent.lineY + sAbove + insertDelta / 2
          } else {
            nextVisualLineY = nextIntent.lineY
          }
        }
      } else {
        plan = { draggedLeaves, vacate: null, insert: null, highlight: null }
        nextVisualLineY = null
      }

      displacer.apply(treeSnap, plan)

      const intentChanged = !sameFolderIntent(nextIntent, currentIntent)
      const fallbackChanged = !sameFolderIntent(nextFallbackInsert, currentFallbackInsert)
      const lineYChanged =
        (nextVisualLineY === null) !== (currentVisualLineY === null) ||
        (nextVisualLineY !== null && currentVisualLineY !== null && Math.abs(nextVisualLineY - currentVisualLineY) > 0.01)
      currentIntent = nextIntent
      currentFallbackInsert = nextFallbackInsert
      currentVisualLineY = nextVisualLineY
      if (emitState && (intentChanged || fallbackChanged || lineYChanged)) {
        setState(cur =>
          cur ? { ...cur, intent: nextIntent, fallbackInsert: nextFallbackInsert, visualLineY: nextVisualLineY } : cur
        )
      }
    }

    updateIntent(performance.now(), false)

    const frame = () => {
      if (done) return
      const prev = scroller.scrollTop
      if (lastY < scrollerRect.top + FOLDER_EDGE_AUTOSCROLL_PX) {
        scroller.scrollTop -= Math.ceil((scrollerRect.top + FOLDER_EDGE_AUTOSCROLL_PX - lastY) / 6)
      } else if (lastY > scrollerRect.bottom - FOLDER_EDGE_AUTOSCROLL_PX) {
        scroller.scrollTop += Math.ceil((lastY - (scrollerRect.bottom - FOLDER_EDGE_AUTOSCROLL_PX)) / 6)
      }
      if (scroller.scrollTop !== prev) updateIntent()
      raf = requestAnimationFrame(frame)
    }

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return
      sawPointerMove = true
      lastX = e.clientX
      lastY = e.clientY
      moveGhost()
      updateIntent()
    }
    const onTouchMove = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault()
      if (sawPointerMove) return
      const touch = e.touches[0]
      if (touch) {
        lastX = touch.clientX
        lastY = touch.clientY
        moveGhost()
        updateIntent()
      }
    }
    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerId === pointerId) finish(true)
    }
    const onPointerCancel = (e: PointerEvent) => {
      if (e.pointerId === pointerId) finish(false)
    }
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length === 0) finish(true)
    }
    const onCancel = () => finish(false)
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish(false)
    }

    const cleanup = () => {
      if (done) return
      done = true
      cancelAnimationFrame(raf)
      clearDwellTimers()
      clearProjectSpring()
      clearProjectsHeadTimer()
      springExpandedIds.clear()
      springExpandedProjectIds.clear()
      displacer.clearImmediate()
      scroller.classList.remove('is-dragging')
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onCancel)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onCancel)
      active.current = null
      holdChatSnapshot(false)
    }

    function finish(commit: boolean) {
      if (done) return
      let finalIntent: FolderDropIntent = currentIntent
      if (finalIntent?.kind === 'nest' && finalIntent.phase === 'charging') {
        const py = lastY - scrollerTop + scroller.scrollTop
        const fallbackZone = resolveFolderDropIntent(py, snapshot, prevInsertZone)
        finalIntent = fallbackZone.intent
      }
      let nestTargetCollapsed = false
      if (commit && finalIntent?.kind === 'nest' && finalIntent.phase === 'ready') {
        const targetFolder = allFolders.find(f => f.id === finalIntent.targetFolderId)
        nestTargetCollapsed = Boolean(targetFolder?.collapsed && !springExpandedIds.has(finalIntent.targetFolderId))
      }
      const projectTargetCollapsed = Boolean(
        commit &&
          finalIntent?.kind === 'project' &&
          finalIntent.collapsed &&
          !springExpandedProjectIds.has(finalIntent.projectId)
      )
      const ghostSnap = dropFx.armGhost(ghostRef.current)
      cleanup()

      let landingPlan: DropLandingPlan | null = null
      const commitAll = () => {
        setState(null)
        onEnd?.()
        if (commit && finalIntent) {
          haptic()
          if (finalIntent.kind === 'project') {
            const changed = onCommit(finalIntent, { keepCollapsed: projectTargetCollapsed })
            landingPlan =
              changed === false
                ? { kind: 'folder', folderId: folder.id, isCancel: true }
                : projectTargetCollapsed
                  ? { kind: 'collapsed-project', projectId: finalIntent.projectId, itemKind: 'folder' }
                  : { kind: 'folder', folderId: folder.id, isCancel: false }
          } else if (finalIntent.kind === 'nest' && finalIntent.phase === 'ready') {
            const changed = onCommit(finalIntent, { keepCollapsed: nestTargetCollapsed })
            landingPlan =
              changed === false
                ? { kind: 'folder', folderId: folder.id, isCancel: true }
                : nestTargetCollapsed
                  ? { kind: 'collapsed-folder', folderId: finalIntent.targetFolderId, itemKind: 'folder' }
                  : { kind: 'folder', folderId: folder.id, isCancel: false }
          } else {
            const changed = onCommit(finalIntent)
            landingPlan = { kind: 'folder', folderId: folder.id, isCancel: changed === false }
          }
        } else {
          landingPlan = { kind: 'folder', folderId: folder.id, isCancel: true }
        }
      }

      if (ghostSnap) {
        commitSync(commitAll)
        if (landingPlan) {
          void dropFx.play(scroller, ghostSnap, landingPlan)
        } else {
          dropFx.cancelAll()
        }
      } else {
        commitAll()
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('touchend', onTouchEnd)
    window.addEventListener('touchcancel', onCancel)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onCancel)
    active.current = cleanup

    setState({
      ...baseState,
      intent: currentIntent,
      fallbackInsert: currentFallbackInsert,
      visualLineY: currentVisualLineY,
      springExpandedIds: new Set(springExpandedIds)
    })
    raf = requestAnimationFrame(frame)
    return true
  }

  return { state, ghostRef, ghostYRef, begin }
}

// ── ⋮ menu ──────────────────────────────────────────
/** A row's menu: the chat's title with Rename, then Pin / Unpin (not for archived chats), Archive / Unarchive and
 *  Delete. Nothing that needs the chat to be open (the owner's decision, session-list-gestures.md). Opens as a frosted
 *  glass sheet over the open side panel so the list stays where it was. */
function SessionMenu({
  s,
  archived,
  pinned,
  folders,
  projectNames,
  currentFolder,
  close,
  onPin,
  onArchive,
  onDelete,
  onMoveToFolder,
  onRemoveFromFolder
}: {
  s: SessionListRow
  archived: boolean
  pinned: boolean
  folders: ChatFolder[]
  projectNames: Record<string, string>
  currentFolder?: ChatFolder
  close: () => void
  onPin: (on: boolean) => void
  onArchive: (on: boolean) => void
  onDelete: () => void
  onMoveToFolder: (folderId: string) => void
  onRemoveFromFolder: () => void
}) {
  const { t } = useLang()
  const [pickingFolder, setPickingFolder] = useState(false)
  const act = (fn: () => void) => () => {
    close()
    fn()
  }
  const otherFolders = folders.filter(f => f.id !== currentFolder?.id)
  const showFolderActions = !archived && (Boolean(currentFolder) || otherFolders.length > 0)
  return (
    <MenuSheet label={t('header.chatOptions')} onClose={close}>
      {pickingFolder ? (
        <>
          <MenuHeader
            title={t('drawer.moveToFolder')}
            action={
              <button className="icon-btn menu-head-btn" aria-label={t('common.back')} onClick={() => setPickingFolder(false)}>
                <Icon n="left" />
              </button>
            }
          />
          <MenuGroup>
            {otherFolders.map(f => (
              <MenuRow
                key={f.id}
                icon="folder"
                title={f.name}
                sub={folderBreadcrumb(f, folders, projectNames)}
                onClick={act(() => onMoveToFolder(f.id))}
              />
            ))}
          </MenuGroup>
        </>
      ) : (
        <>
          <ChatMenuHeader id={s.id} title={s.title} fallback={s.preview || t('drawer.untitled')} onDone={close} />
          <MenuGroup>
            {!archived && <MenuRow icon="pin" title={pinned ? t('drawer.unpin') : t('drawer.pinToTop')} onClick={act(() => onPin(!pinned))} />}
            <MenuRow icon="archive" title={archived ? t('drawer.unarchive') : t('drawer.archive')} onClick={act(() => onArchive(!archived))} />
            <MenuRow icon="trash" title={t('common.delete')} danger onClick={act(onDelete)} />
          </MenuGroup>
          {showFolderActions && (
            <MenuGroup>
              {otherFolders.length > 0 && (
                <MenuRow icon="folder" title={t('drawer.moveToFolder')} chevron onClick={() => setPickingFolder(true)} />
              )}
              {currentFolder && (
                <MenuRow icon="folderMinus" title={t('drawer.removeFromFolder')} onClick={act(onRemoveFromFolder)} />
              )}
            </MenuGroup>
          )}
        </>
      )}
    </MenuSheet>
  )
}

function FolderMenu({
  folder,
  allFolders,
  canMoveUp,
  canMoveDown,
  close,
  onRename,
  onCreateSubfolder,
  onMoveUp,
  onMoveDown,
  onMoveInto,
  onMoveToRoot,
  onMoveOut,
  onDelete
}: {
  folder: ChatFolder
  allFolders: ChatFolder[]
  canMoveUp: boolean
  canMoveDown: boolean
  close: () => void
  onRename: (name: string) => void
  onCreateSubfolder: () => void
  onMoveUp: () => void
  onMoveDown: () => void
  onMoveInto: (parentId: string) => void
  onMoveToRoot: () => void
  onMoveOut: () => void
  onDelete: () => void
}) {
  const { t } = useLang()
  const [editing, setEditing] = useState(false)
  const [pickingParent, setPickingParent] = useState(false)
  const [draft, setDraft] = useState(folder.name)
  const act = (fn: () => void) => () => {
    close()
    fn()
  }
  const descendants = useMemo(() => descendantFolderIds(allFolders, folder.id), [allFolders, folder.id])
  const targetParents = useMemo(() => {
    const scopeProject = folder.projectId || undefined
    const scoped = allFolders.filter(f => (f.projectId || undefined) === scopeProject)
    const byId = new Set(scoped.map(f => f.id))
    const byParent = new Map<string | undefined, ChatFolder[]>()
    for (const f of scoped) {
      const pid = f.parentId && byId.has(f.parentId) ? f.parentId : undefined
      const list = byParent.get(pid) ?? []
      list.push(f)
      byParent.set(pid, list)
    }
    const out: { folder: ChatFolder; depth: number }[] = []
    const walk = (parentId: string | undefined, depth: number) => {
      const list = byParent.get(parentId) ?? []
      for (const f of list) {
        if (f.id === folder.id || descendants.has(f.id)) continue
        if (f.id !== folder.parentId) {
          out.push({ folder: f, depth })
        }
        walk(f.id, depth + 1)
      }
    }
    walk(undefined, 0)
    return out
  }, [allFolders, folder.id, folder.parentId, folder.projectId, descendants])
  return (
    <MenuSheet label={t('drawer.folderOptions')} onClose={close}>
      {pickingParent ? (
        <>
          <MenuHeader
            title={t('drawer.moveFolderInto')}
            action={
              <button className="icon-btn menu-head-btn" aria-label={t('common.back')} onClick={() => setPickingParent(false)}>
                <Icon n="left" />
              </button>
            }
          />
          <MenuGroup>
            {folder.parentId && (
              <MenuRow
                icon="folderMinus"
                title={t('drawer.moveFolderTopLevel')}
                className="folder-move-item folder-move-root"
                onClick={act(onMoveToRoot)}
              />
            )}
            {targetParents.map(({ folder: f, depth }) => (
              <MenuRow
                key={f.id}
                icon="folder"
                title={f.name}
                sub={folderBreadcrumb(f, allFolders)}
                className="folder-move-item"
                style={{ '--move-depth': depth } as CSSProperties}
                onClick={act(() => onMoveInto(f.id))}
              />
            ))}
          </MenuGroup>
        </>
      ) : (
        <>
          {editing ? (
            <form
              className="menu-rename"
              onSubmit={e => {
                e.preventDefault()
                const clean = draft.trim()
                if (clean) onRename(clean)
                close()
              }}
            >
              <input
                className="sheet-input"
                autoFocus
                aria-label={t('drawer.folderName')}
                value={draft}
                onChange={e => setDraft(e.target.value)}
                placeholder={t('drawer.folderName')}
              />
              <button className="btn" type="submit">
                {t('common.save')}
              </button>
            </form>
          ) : (
            <MenuHeader
              title={folder.name}
              sub={folderBreadcrumb(folder, allFolders)}
              action={
                <button
                  className="icon-btn menu-head-btn"
                  aria-label={t('drawer.renameFolder')}
                  onClick={() => {
                    haptic()
                    setEditing(true)
                  }}
                >
                  <Icon n="pencil" />
                </button>
              }
            />
          )}
          <MenuGroup>
            <MenuRow icon="folderPlus" title={t('drawer.newSubfolder')} onClick={act(onCreateSubfolder)} />
            {canMoveUp && <MenuRow icon="arrowUp" title={t('drawer.moveFolderUp')} onClick={act(onMoveUp)} />}
            {canMoveDown && <MenuRow icon="arrowDown" title={t('drawer.moveFolderDown')} onClick={act(onMoveDown)} />}
            {targetParents.length > 0 && (
              <MenuRow icon="folder" title={t('drawer.moveFolderInto')} chevron onClick={() => setPickingParent(true)} />
            )}
            {folder.parentId && (
              <MenuRow icon="folderMinus" title={t('drawer.moveFolderOut')} onClick={act(onMoveOut)} />
            )}
          </MenuGroup>
          <MenuGroup>
            <MenuRow icon="trash" title={t('drawer.deleteFolder')} danger onClick={act(onDelete)} />
          </MenuGroup>
        </>
      )}
    </MenuSheet>
  )
}

function ProjectMenu({
  project,
  close,
  onNewChat,
  onCreateFolder,
  onEdit,
  onManage,
  onDelete
}: {
  project: Project
  close: () => void
  onNewChat: () => void
  onCreateFolder: () => void
  onEdit: () => void
  onManage: () => void
  onDelete: () => void
}) {
  const { t } = useLang()
  const act = (fn: () => void) => () => {
    close()
    fn()
  }
  return (
    <MenuSheet label={t('drawer.projectOptions')} onClose={close}>
      <MenuHeader title={project.name} sub={shortProjectPath(project) || undefined} />
      <MenuGroup>
        <MenuRow icon="compose" title={t('drawer.newProjectChat')} onClick={act(onNewChat)} />
        <MenuRow icon="folderPlus" title={t('drawer.newProjectFolder')} onClick={act(onCreateFolder)} />
        <MenuRow icon="pencil" title={t('drawer.editProject')} onClick={act(onEdit)} />
        <MenuRow icon="briefcase" title={t('drawer.manageProjects')} onClick={act(onManage)} />
      </MenuGroup>
      <MenuGroup>
        <MenuRow icon="trash" title={t('drawer.deleteProject')} danger onClick={act(onDelete)} />
      </MenuGroup>
    </MenuSheet>
  )
}

const FolderToggleButton = memo(function FolderToggleButton({
  folder,
  open,
  totalRows,
  scopeTree,
  dropHot,
  draggingFromHere,
  hover,
  nestPhase,
  canReorder,
  onToggle,
  onStartDrag
}: {
  folder: ChatFolder
  open: boolean
  totalRows: number
  scopeTree: FolderNode[]
  dropHot: boolean
  draggingFromHere: boolean
  hover: ChatDragHoverKind
  nestPhase: '' | 'charging' | 'ready'
  canReorder: boolean
  onToggle: (folderId: string) => void
  onStartDrag: (
    folder: ChatFolder,
    totalRows: number,
    open: boolean,
    scopeTree: FolderNode[],
    pointerX: number,
    pointerY: number,
    pointerId: number,
    pointerType: string
  ) => boolean
}) {
  const { t } = useLang()
  const g = useRef({
    down: false,
    x0: 0,
    y0: 0,
    x: 0,
    y: 0,
    id: 0,
    moved: false,
    dragStarted: false,
    mode: '' as '' | 'drag' | 'scroll',
    timer: 0 as unknown as ReturnType<typeof setTimeout>
  })
  const endWin = useRef<(() => void) | null>(null)
  const disarm = () => {
    endWin.current?.()
    endWin.current = null
  }
  useEffect(
    () => () => {
      clearTimeout(g.current.timer)
      disarm()
    },
    []
  )
  const handleMove = (ev: { pointerId: number; pointerType: string; clientX: number; clientY: number }) => {
    if (!g.current.down || ev.pointerId !== g.current.id) return
    g.current.x = ev.clientX
    g.current.y = ev.clientY
    if (g.current.mode === 'drag') return
    const dx = ev.clientX - g.current.x0
    const dy = ev.clientY - g.current.y0
    const threshold = ev.pointerType === 'mouse' ? FOLDER_DRAG_THRESHOLD_PX : FOLDER_TOUCH_CANCEL_PX
    if (Math.abs(dx) > threshold || Math.abs(dy) > threshold) {
      g.current.moved = true
      clearTimeout(g.current.timer)
    }
    if (!g.current.mode) {
      if (ev.pointerType === 'mouse' && Math.abs(dy) > FOLDER_DRAG_THRESHOLD_PX) {
        if (onStartDrag(folder, totalRows, open, scopeTree, ev.clientX, ev.clientY, g.current.id, ev.pointerType)) {
          g.current.mode = 'drag'
          g.current.moved = true
          g.current.dragStarted = true
          g.current.down = false
          disarm()
          return
        }
        g.current.mode = 'scroll'
      } else if (Math.abs(dy) > threshold || Math.abs(dx) > threshold) {
        g.current.mode = 'scroll'
      }
    }
  }
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !canReorder || g.current.down) return
    clearTimeout(g.current.timer)
    disarm()
    const pType = e.pointerType
    g.current = {
      ...g.current,
      down: true,
      x0: e.clientX,
      y0: e.clientY,
      x: e.clientX,
      y: e.clientY,
      id: e.pointerId,
      moved: false,
      dragStarted: false,
      mode: ''
    }
    const onWinMove = (ev: PointerEvent) => handleMove(ev)
    const onWinEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== g.current.id) return
      disarm()
      if (!g.current.down) return
      g.current.down = false
      clearTimeout(g.current.timer)
    }
    window.addEventListener('pointermove', onWinMove)
    window.addEventListener('pointerup', onWinEnd)
    window.addEventListener('pointercancel', onWinEnd)
    endWin.current = () => {
      window.removeEventListener('pointermove', onWinMove)
      window.removeEventListener('pointerup', onWinEnd)
      window.removeEventListener('pointercancel', onWinEnd)
    }
    if (pType !== 'mouse') {
      g.current.timer = setTimeout(() => {
        if (!g.current.down || g.current.moved) return
        if (onStartDrag(folder, totalRows, open, scopeTree, g.current.x, g.current.y, g.current.id, pType)) {
          g.current.mode = 'drag'
          g.current.moved = true
          g.current.dragStarted = true
          g.current.down = false
          disarm()
        }
      }, FOLDER_TOUCH_LONG_PRESS_MS)
    }
  }
  return (
    <button
      type="button"
      className="folder-toggle"
      aria-expanded={open}
      onPointerDown={onDown}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          g.current.moved = false
          g.current.dragStarted = false
        }
      }}
      onDragStart={e => e.preventDefault()}
      onContextMenu={e => e.preventDefault()}
      onClick={() => {
        if (g.current.moved || g.current.dragStarted) {
          g.current.moved = false
          g.current.dragStarted = false
          return
        }
        onToggle(folder.id)
      }}
    >
      <span className="folder-icon" aria-hidden="true">
        <Icon n={open ? 'folderOpen' : 'folder'} size={16} />
      </span>
      <span className="folder-name" dir="auto">{folder.name}</span>
      {nestPhase === 'charging' ? (
        <span className="folder-drop-pill folder-nest-pill charging">{t('drawer.holdToNestFolder')}</span>
      ) : nestPhase === 'ready' ? (
        <span className="folder-drop-pill folder-nest-pill ready">{t('drawer.dropToNestFolder')}</span>
      ) : dropHot ? (
        <span className="folder-drop-pill">{t('drawer.dropToAddFolder')}</span>
      ) : draggingFromHere && hover === 'unfolder' ? (
        <span className="pin-hint">{t('drawer.releaseToRemoveFolder')}</span>
      ) : (
        <span className="folder-count">{totalRows}</span>
      )}
    </button>
  )
})

// ── the list ─────────────────────────────────────────────────
/** The Needs you group. While the open chat works (its text box's light moves) the first row's ring stands still
 *  (`needs-still`): two repeating animations at most. Only this wrapper follows that state, so a reply starting or
 *  ending redraws no row of the list (the rows are the same elements). */
function NeedsGroup({ children }: { children: ReactNode }) {
  const { t } = useLang()
  const activeId = useStore(s => s.active?.storedId)
  const runs = useStore(s => Boolean(s.active?.running))
  const agents = useNested(activeId ?? '').live
  return (
    <div role="group" aria-labelledby="needs-you-title" className={runs || agents > 0 ? 'needs-still' : undefined}>
      <div id="needs-you-title" className="group-title needs-title" role="heading" aria-level={2}>
        {t('drawer.needsYou')}
      </div>
      {children}
    </div>
  )
}

const EMPTY_ROWS: SessionListRow[] = []
const EMPTY_SECTIONS: ReturnType<typeof groupByDate<SessionListRow>> = []
const EMPTY_PROJECT_FOLDER_LIST: { folder: ChatFolder; rows: SessionListRow[] }[] = []
const EMPTY_PROJECT_FOLDERS = new Map<string, { folder: ChatFolder; rows: SessionListRow[] }[]>()

function MoreChatsButton() {
  const { t } = useLang()
  const loading = useStore(s => s.sessionsLoading)
  return (
    <button
      className="archived-toggle more-chats"
      disabled={loading}
      onClick={() => {
        haptic()
        loadMoreSessions().catch(e => toast(errText(e), 'error'))
      }}
    >
      {loading ? t('common.loading') : t('drawer.showOlderChats')}
    </button>
  )
}

function ProjectBody({
  project,
  pFolders,
  projectChatIds,
  rawSessions,
  pLoading,
  byId,
  needle,
  bodyRef,
  renderFolderBlock,
  renderRow
}: {
  project: Project
  pFolders: { folder: ChatFolder; rows: SessionListRow[] }[]
  projectChatIds: string[] | undefined
  rawSessions: ProjectSession[] | undefined
  pLoading: boolean
  byId: Map<string, SessionListRow>
  needle: string
  bodyRef?: (el: HTMLDivElement | null) => void
  renderFolderBlock: (node: FolderNode, scopeTree: FolderNode[]) => ReactNode
  renderRow: (s: SessionListRow, list: ListName | null, idx: number) => ReactNode
}) {
  const { t } = useLang()
  const pFolderTree = useMemo(() => buildFolderTree(pFolders, needle), [pFolders, needle])
  const pRows = useMemo<SessionListRow[]>(() => {
    if (!projectChatIds?.length && !rawSessions?.length) return EMPTY_ROWS
    const pFolderChatIds = new Set<string>()
    for (const e of pFolders) for (const id of e.folder.chatIds) pFolderChatIds.add(id)
    const rawById = new Map((rawSessions ?? []).map(ps => [ps.id, ps]))
    const seen = new Set<string>()
    const out: SessionListRow[] = []
    const pushId = (id: string) => {
      if (!id || seen.has(id) || pFolderChatIds.has(id)) return
      seen.add(id)
      const found = byId.get(id)
      if (found) {
        out.push(found)
        return
      }
      const ps = rawById.get(id)
      if (ps) {
        out.push({ id: ps.id, title: ps.title || ps.label || '', last_active: ps.last_active } as SessionListRow)
      }
    }
    if (projectChatIds?.length) {
      for (const id of projectChatIds) pushId(id)
    }
    if (rawSessions?.length) {
      for (const ps of rawSessions) pushId(ps.id)
    }
    return out.length > 0 ? out : EMPTY_ROWS
  }, [projectChatIds, rawSessions, pFolders, byId])
  const listKey = projectListKey(project.id)
  return (
    <div ref={bodyRef} className="project-body">
      {pFolderTree.length > 0 && (
        <div className="folders-group" role="group" aria-label={t('drawer.folders')}>
          {pFolderTree.map(node => renderFolderBlock(node, pFolderTree))}
        </div>
      )}
      {pLoading && !rawSessions && pRows.length === 0 && <div className="project-empty">{t('common.loading')}</div>}
      {pRows.map((s, i) => renderRow(s, listKey, i))}
      {!pLoading && pFolders.length === 0 && pRows.length === 0 && (
        <>
          <div className="project-empty">{t('drawer.noProjectChats')}</div>
          <button
            type="button"
            className="project-new-chat"
            onClick={() => {
              haptic()
              void startProjectChat(project)
            }}
          >
            <Icon n="compose" size={13} />
            <span>{t('drawer.newProjectChat')}</span>
          </button>
        </>
      )}
    </div>
  )
}

type ChatFilter = 'all' | 'active' | 'scheduled' | 'archived'

export function SessionList({ query = '' }: { query?: string }) {
  const sessions = useStore(s => s.sessions)
  const initialLoading = useStore(s => s.sessions.length === 0 && s.sessionsLoading)
  const profile = useStore(s => s.profile)
  const { t } = useLang()
  const activeId = useStore(s => s.active?.storedId)
  const activeRunningId = useStore(s => (s.active?.running ? s.active.storedId : null))
  const activeLiveMsgs = useStore(selectActiveLiveMsgs)
  const activityWorkingKey = useStore(selectActivityWorkingKey)
  const unreadIds = useStore(s => s.unread)
  const needs = useListedNeeds()
  const runningChats = useRunningChats()
  const withAgents = useChatsWithAgents()
  const [order, setOrder] = useOrder(profile)
  // Last activity as of the latest snapshot (chatsnapshot.ts): a reply that lands does not move a row; a chat listed
  // after the snapshot uses its time now. The date headings are worked out as of the snapshot too.
  const snap = useChatSnapshot()
  const activity = useMemo(() => frozenActivity<SessionListRow>(snap.profile === profile ? snap.times : new Map(), lastActive), [snap, profile])
  const [filter, setFilter] = useState<ChatFilter>('all')
  const [filterOpen, setFilterOpen] = useState(false)
  const filterWrapRef = useRef<HTMLDivElement>(null)
  const [archived, setArchivedRows] = useState<SessionListRow[] | null>(null)
  const [menu, setMenu] = useState<{ s: SessionListRow; archived: boolean } | null>(null)
  const [folderMenu, setFolderMenu] = useState<ChatFolder | null>(null)
  const [projectMenu, setProjectMenu] = useState<Project | null>(null)
  const [newProjectOpen, setNewProjectOpen] = useState(false)
  const [editingProject, setEditingProject] = useState<Project | null>(null)
  const projectsSnap = useProjects(profile)
  const [projectsCollapsed, setProjectsCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('hm.projects.collapsed') === '1'
    } catch {
      return false
    }
  })
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({})
  const [pinZone, setPinZone] = useState(false) // a chat is being dragged: show the Pinned target even if empty
  const [hover, setHover] = useState<ChatDragHoverKind>('')
  const [hoverFolderId, setHoverFolderId] = useState<string | null>(null)
  const [hoverProjectId, setHoverProjectId] = useState<string | null>(null)
  const [chatSpringExpandedIds, setChatSpringExpandedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [chatSpringExpandedProjectIds, setChatSpringExpandedProjectIds] = useState<ReadonlySet<string>>(() => new Set())
  const [folderSpringExpandedProjectIds, setFolderSpringExpandedProjectIds] = useState<ReadonlySet<string>>(() => new Set())
  const [mergeHover, setMergeHover] = useState<MergeState | null>(null)
  const [justCreatedFolderId, setJustCreatedFolderId] = useState<string | null>(null)
  const pinnedRef = useRef<HTMLDivElement>(null)
  const sectionRefs = useRef<Partial<Record<DayGroup, HTMLDivElement | null>>>({})
  const folderRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const folderBlockRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const projectBodyRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const projectBlockRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const [dropFx] = useState(createLazyDropFx)
  useEffect(() => {
    void loadDragTree().catch(() => {})
  }, [])

  useEffect(() => {
    dropFx.cancelAll()
    setFilter('all')
    setFilterOpen(false)
    setArchivedRows(null)
    setExpandedProjects({})
    setProjectMenu(null)
  }, [profile, dropFx])

  useEffect(() => {
    let wasOpen = getState().drawer
    const unsub = subscribe(() => {
      const isOpen = getState().drawer
      if (wasOpen && !isOpen) dropFx.cancelAll()
      wasOpen = isOpen
    })
    return () => {
      unsub()
      dropFx.cancelAll()
    }
  }, [dropFx])

  useBackHandler(() => setFilterOpen(false), filterOpen)

  useEffect(() => {
    if (!filterOpen) return
    document.documentElement.setAttribute('data-drawer-popover', '')
    const onPointerDown = (e: PointerEvent) => {
      if (filterWrapRef.current && !filterWrapRef.current.contains(e.target as Node)) setFilterOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilterOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.documentElement.removeAttribute('data-drawer-popover')
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [filterOpen])

  useEffect(() => {
    if (!justCreatedFolderId) return
    const timer = setTimeout(() => setJustCreatedFolderId(null), 650)
    return () => clearTimeout(timer)
  }, [justCreatedFolderId])

  const [hits, setHits] = useState<MessageHit[] | null>(null)
  const [agentHits, setAgentHits] = useState<NestedHit[]>([])
  const q2 = query.trim()
  useEffect(() => {
    setAgentHits([])
    if (q2.length < 2) {
      setHits(null)
      return
    }
    let dead = false
    const t = setTimeout(() => {
      searchMessages(q2)
        .then(h => !dead && setHits(h))
        .catch(() => !dead && setHits([]))
      searchNested(q2, profile)
        .then(found => {
          if (dead) return
          for (const h of found) noteStored(h.chat, [{ id: h.child, parent: '', goal: h.goal, model: '', started: 0, ended: 1, reason: '', steps: 0 }])
          setAgentHits(found)
        })
        .catch(() => {}) // a plugin older than the app
    }, 350)
    return () => {
      dead = true
      clearTimeout(t)
    }
  }, [q2, profile])

  const needle = query.trim().toLowerCase()
  // A sub-agent found by its goal shows under its chat, and brings the chat into the results.
  const agentsFound = useMemo(() => {
    const m = new Map<string, Set<string>>()
    for (const h of agentHits) m.set(h.chat, (m.get(h.chat) ?? new Set()).add(h.child))
    return m
  }, [agentHits])
  const effectiveFilter: ChatFilter = needle ? 'all' : filter
  const match = (s: SessionListRow) => !needle || agentsFound.has(s.id) || `${s.title || ''} ${s.preview || ''}`.toLowerCase().includes(needle)
  const canReorder = !needle && effectiveFilter === 'all'

  const byId = useMemo(() => new Map(sessions.map(s => [s.id, s])), [sessions])

  // The Needs you group, on top: a chat in it is not repeated under Pinned, folders or its date.
  const needRows = useMemo(() => {
    return needs.flatMap(need => {
      const s = byId.get(need.session)
      return s && match(s) ? [{ s, need }] : []
    })
  }, [byId, needs, needle, agentsFound]) // eslint-disable-line react-hooks/exhaustive-deps
  const needIds = useMemo(() => new Set(needs.map(n => n.session)), [needs])

  const pinnedRows = useMemo(() => {
    return order.pinned.filter(id => !needIds.has(id)).map(id => byId.get(id)).filter((s): s is SessionListRow => Boolean(s) && match(s!))
  }, [byId, order.pinned, needle, needIds, agentsFound]) // eslint-disable-line react-hooks/exhaustive-deps

  const projectNames = useMemo(() => {
    const map: Record<string, string> = {}
    for (const p of projectsSnap.projects) map[p.id] = p.name
    return map
  }, [projectsSnap.projects])

  const pinnedSet = useMemo(() => new Set(order.pinned), [order.pinned])
  const runningSet = useMemo(() => new Set(runningChats), [runningChats])

  // Persistent per-profile top-level folders (and their nested subfolders), placed directly after Pinned.
  const folderEntries = useMemo(() => {
    return order.folders
      .filter(folder => !folder.projectId)
      .map(folder => {
        const rows = folder.chatIds
          .filter(id => !needIds.has(id) && !pinnedSet.has(id))
          .map(id => byId.get(id))
          .filter((s): s is SessionListRow => Boolean(s) && match(s!))
        return { folder, rows }
      })
  }, [order.folders, pinnedSet, byId, needIds, needle, agentsFound]) // eslint-disable-line react-hooks/exhaustive-deps
  const rootFolderTree = useMemo(() => buildFolderTree(folderEntries, needle), [folderEntries, needle])
  const projectFoldersByProject = useMemo(() => {
    if (projectsCollapsed || Boolean(query)) return EMPTY_PROJECT_FOLDERS
    const map = new Map<string, { folder: ChatFolder; rows: SessionListRow[] }[]>()
    for (const folder of order.folders) {
      if (!folder.projectId) continue
      const pSessions = projectsSnap.sessions[folder.projectId] || []
      const pById = new Map(pSessions.map(ps => [ps.id, ps]))
      const rows = folder.chatIds
        .map(id => {
          const found = byId.get(id)
          if (found) return found
          const ps = pById.get(id)
          return ps ? ({ id: ps.id, title: ps.title || ps.label || '', last_active: ps.last_active } as SessionListRow) : undefined
        })
        .filter((s): s is SessionListRow => Boolean(s) && match(s!))
      const list = map.get(folder.projectId) ?? []
      list.push({ folder, rows })
      map.set(folder.projectId, list)
    }
    return map
  }, [projectsCollapsed, query, order.folders, byId, projectsSnap.sessions, needle, agentsFound]) // eslint-disable-line react-hooks/exhaustive-deps
  const folderChatIds = useMemo(
    () => new Set(order.folders.filter(f => !f.projectId).flatMap(f => f.chatIds)),
    [order.folders]
  )
  const folderProjectById = useMemo(() => {
    const map = new Map<string, string>()
    for (const f of order.folders) if (f.projectId) map.set(f.id, f.projectId)
    return map
  }, [order.folders])

  const fallbackAsOf = useRef(Date.now())
  const asOf = snap.at || fallbackAsOf.current
  const sections = useMemo(() => {
    const others = sessions.filter(s => !pinnedSet.has(s.id) && !folderChatIds.has(s.id) && match(s))
    // Always grouped by date (Today → Older) by last activity from the snapshot; custom drags stay inside each section.
    return groupByDate(others, order.manual, activity, asOf)
  }, [sessions, pinnedSet, folderChatIds, order.manual, needle, activity, asOf, agentsFound]) // eslint-disable-line react-hooks/exhaustive-deps
  const visibleSections = useMemo(
    () => sections.map(sec => ({ ...sec, rows: sec.rows.filter(s => !needIds.has(s.id)) })).filter(sec => sec.rows.length > 0),
    [sections, needIds]
  )

  const drag = useDrag(dropFx)
  const folderDrag = useFolderTreeDrag(dropFx)

  useEffect(() => {
    if (!drag.view) {
      setPinZone(false)
      setHover('')
      setHoverFolderId(null)
      setHoverProjectId(null)
      setChatSpringExpandedIds(prev => (prev.size === 0 ? prev : new Set()))
      setChatSpringExpandedProjectIds(prev => (prev.size === 0 ? prev : new Set()))
      setMergeHover(null)
    }
  }, [drag.view])

  const refreshArchived = useCallback(() => {
    loadArchived()
      .then(setArchivedRows)
      .catch(e => toast(errText(e), 'error'))
  }, [])
  useEffect(() => {
    if (filter === 'archived') refreshArchived()
  }, [filter, profile, refreshArchived])

  const workingIds = useMemo(() => {
    const ids = new Set<string>(runningChats)
    if (activeRunningId) ids.add(activeRunningId)
    if (activityWorkingKey) {
      for (const id of activityWorkingKey.split('\0')) if (id) ids.add(id)
    }
    return ids
  }, [runningChats, activeRunningId, activityWorkingKey])
  const unreadSet = useMemo(() => new Set(unreadIds), [unreadIds])
  const needActiveRows = effectiveFilter === 'active' || filterOpen
  const activeUnneededRows = useMemo(() => {
    if (!needActiveRows) return EMPTY_ROWS
    return sessions
      .filter(s => !needIds.has(s.id) && (workingIds.has(s.id) || (s.id !== activeId && unreadSet.has(s.id))) && match(s))
      .sort((a, b) => activity(b) - activity(a))
  }, [needActiveRows, sessions, needIds, workingIds, activeId, unreadSet, needle, agentsFound, activity]) // eslint-disable-line react-hooks/exhaustive-deps
  const activeCount = needActiveRows ? needRows.length + activeUnneededRows.length : 0
  const scheduledSections = useMemo(() => {
    if (effectiveFilter !== 'scheduled') return EMPTY_SECTIONS
    const rows = sessions.filter(s => s.source === 'cron' && match(s))
    return groupByDate(rows, [], activity, asOf)
  }, [effectiveFilter, sessions, needle, agentsFound, activity, asOf]) // eslint-disable-line react-hooks/exhaustive-deps
  const scheduledCount = useMemo(() => {
    if (!filterOpen) return 0
    let n = 0
    for (const s of sessions) if (s.source === 'cron') n++
    return n
  }, [filterOpen, sessions])

  const pin = (id: string, on: boolean) => pinChat(profile, id, on)
  const archive = (id: string, on: boolean) => {
    void archiveChat(profile, id, on).then(ok => {
      if (ok && (filter === 'archived' || !on)) refreshArchived()
    })
  }
  const remove = async (s: SessionListRow) => {
    if (await deleteChat(profile, s.id, plainTitle(s.title) || s.preview || '')) {
      forgetChat(s.id) // its nested rows go with it
      setArchivedRows(a => a && a.filter(x => x.id !== s.id))
      setHits(h => h && h.filter(x => x.id !== s.id))
      setAgentHits(a => a.filter(x => x.chat !== s.id))
    }
  }

  const createNewFolder = async (projectId?: string, parentId?: string) => {
    haptic()
    const scopeFolders = order.folders.filter(f => (f.projectId || undefined) === (projectId || undefined))
    const name = await promptDialog({
      title: parentId ? t('drawer.newSubfolder') : projectId ? t('drawer.newProjectFolder') : t('drawer.newFolder'),
      placeholder: t('drawer.folderName'),
      value: nextFolderName(scopeFolders),
      icon: 'folderPlus',
      confirmLabel: t('common.save')
    })
    if (!name) return
    let createdId = ''
    setOrder(o => {
      const res = createFolder(o, name, [], projectId, parentId)
      createdId = res.id
      return res.order
    })
    if (createdId) setJustCreatedFolderId(createdId)
    if (projectId) {
      setProjectsCollapsed(false)
      setExpandedProjects(prev => ({ ...prev, [projectId]: true }))
      loadProjectSessions(projectId)
    } else if (filter !== 'all') {
      setFilter('all')
    }
    toast(t('drawer.folderCreated'))
  }

  const toggleProjectsCollapsed = () => {
    haptic()
    setProjectsCollapsed(v => {
      const next = !v
      try {
        localStorage.setItem('hm.projects.collapsed', next ? '1' : '0')
      } catch {
        /* private mode */
      }
      return next
    })
  }

  const toggleProject = (id: string) => {
    haptic()
    setExpandedProjects(prev => {
      const next = !prev[id]
      if (next) loadProjectSessions(id)
      return { ...prev, [id]: next }
    })
  }

  const createNewProject = () => {
    haptic()
    setNewProjectOpen(true)
  }

  const removeProject = async (p: Project) => {
    const ok = await confirmDialog({
      title: `Remove project “${p.name}”?`,
      message: 'Its folder and chats are kept.',
      confirmLabel: 'Remove',
      danger: true
    })
    if (!ok) return
    const removed = await deleteProject(p.id)
    if (removed) {
      setOrder(o => ({
        ...o,
        folders: o.folders
          .filter(f => f.projectId !== p.id || f.chatIds.length > 0)
          .map(f => (f.projectId === p.id ? { ...f, projectId: undefined } : f))
      }))
    }
  }

  const removeFolder = async (folder: ChatFolder) => {
    const chatIds = folder.chatIds.filter(id => !pinnedSet.has(id) && (byId.has(id) || moreSessionsMayExist()))
    const count = chatIds.length
    const title = t('drawer.deleteFolderTitle', { name: folder.name })
    if (count === 0) {
      const ok = await confirmDialog({
        title,
        message: t('drawer.deleteFolderEmptyWarn'),
        icon: 'warning',
        warn: true,
        danger: true,
        confirmLabel: t('drawer.deleteFolder')
      })
      if (!ok) return
      setOrder(o => deleteFolder(o, folder.id))
      toast(t('drawer.folderDeleted'))
      return
    }
    const single = count === 1
    const choice = await choiceDialog<'keep' | 'deleteAll'>({
      title,
      message: single ? t('drawer.deleteFolderWarnOne') : t('drawer.deleteFolderWarnMany', { count }),
      icon: 'warning',
      warn: true,
      choices: [
        {
          value: 'keep',
          icon: 'folderMinus',
          label: t('drawer.deleteFolderKeepChats'),
          sub: single ? t('drawer.deleteFolderKeepChatsSubOne') : t('drawer.deleteFolderKeepChatsSubMany', { count })
        },
        {
          value: 'deleteAll',
          icon: 'trash',
          tone: 'danger',
          label: single ? t('drawer.deleteFolderDeleteChatsOne') : t('drawer.deleteFolderDeleteChats'),
          sub: single ? t('drawer.deleteFolderDeleteChatsSubOne') : t('drawer.deleteFolderDeleteChatsSubMany', { count })
        }
      ]
    })
    if (!choice) return
    if (choice === 'keep') {
      setOrder(o => deleteFolder(o, folder.id))
      toast(t('drawer.folderDeletedChatsKept'))
      return
    }
    const res = await deleteChatsBulk(profile, chatIds)
    if (res.deleted.length > 0) {
      const delSet = new Set(res.deleted)
      for (const id of res.deleted) forgetChat(id)
      setArchivedRows(a => a && a.filter(x => !delSet.has(x.id)))
      setHits(h => h && h.filter(x => !delSet.has(x.id)))
      setAgentHits(a => a.filter(x => !delSet.has(x.chat)))
    }
    if (res.failed.length === 0) {
      setOrder(o => deleteFolder(o, folder.id))
      toast(t('drawer.folderAndChatsDeleted'))
    } else if (res.error) {
      toast(res.error, 'error')
    }
  }

  const moveChatToFolder = (chatId: string, folderId: string, atIndex?: number, keepCollapsed = false) => {
    const target = order.folders.find(f => f.id === folderId)
    setOrder(o => addChatToFolder(o, folderId, chatId, atIndex, keepCollapsed ? { keepCollapsed: true } : undefined))
    if (target) toast(t('drawer.addedToFolder', { name: target.name }))
  }

  const takeChatOutOfFolder = (chatId: string) => {
    let folderRemoved = false
    setOrder(o => {
      const prev = folderOfChat(o.folders, chatId)
      const next = removeChatFromFolder(o, chatId)
      folderRemoved = Boolean(prev && !next.folders.some(f => f.id === prev.id))
      return next
    })
    toast(folderRemoved ? t('drawer.folderDeleted') : t('drawer.removedFromFolder'))
  }

  const expandProjectsSection = () => {
    setProjectsCollapsed(false)
    try {
      localStorage.setItem('hm.projects.collapsed', '0')
    } catch {
      /* private mode */
    }
  }

  const resolveProjectSessionForChat = (chatId: string, fallbackProjectId?: string): ProjectSession => {
    const found = byId.get(chatId)
    if (found) return toProjectSession(found)
    if (fallbackProjectId) {
      const ps = projectsSnap.sessions[fallbackProjectId]?.find(x => x.id === chatId)
      if (ps) return ps
    }
    for (const list of Object.values(projectsSnap.sessions)) {
      const ps = list?.find(x => x.id === chatId)
      if (ps) return ps
    }
    return { id: chatId }
  }

  const getProjectDirectChatIds = (projectId: string, o: Order): string[] => {
    const pFolderChatIds = new Set<string>()
    for (const f of o.folders) {
      if (f.projectId === projectId) {
        for (const id of f.chatIds) pFolderChatIds.add(id)
      }
    }
    const out: string[] = []
    const seen = new Set<string>()
    const push = (id: string) => {
      if (!id || seen.has(id) || pFolderChatIds.has(id)) return
      seen.add(id)
      out.push(id)
    }
    for (const id of o.projectChats?.[projectId] ?? []) push(id)
    for (const ps of projectsSnap.sessions[projectId] ?? []) push(ps.id)
    return out
  }

  const projectTreesList: ProjectFolderTreeEntry[] = projectsCollapsed || Boolean(query)
    ? []
    : projectsSnap.projects.map(project => {
        const pFolders = projectFoldersByProject.get(project.id) ?? EMPTY_PROJECT_FOLDER_LIST
        const open =
          Boolean(expandedProjects[project.id]) ||
          chatSpringExpandedProjectIds.has(project.id) ||
          folderSpringExpandedProjectIds.has(project.id)
        const hasChats =
          (order.projectChats?.[project.id]?.length ?? 0) > 0 ||
          (projectsSnap.sessions[project.id]?.length ?? 0) > 0
        return {
          project,
          open,
          folderTree: buildFolderTree(pFolders, needle),
          hasChats
        }
      })
  const folderTreesRef = useRef<{ rootTree: FolderNode[]; projects: ProjectFolderTreeEntry[] }>({
    rootTree: rootFolderTree,
    projects: projectTreesList
  })
  folderTreesRef.current = { rootTree: rootFolderTree, projects: projectTreesList }

  const startDrag = (list: ListName, id: string, y: number, pointerId: number, rowTop: number, opts: DragOpts) => {
    const container =
      list === 'pinned'
        ? pinnedRef.current
        : isFolderList(list)
          ? folderRefs.current[folderListId(list)]
          : isProjectList(list)
            ? projectBodyRefs.current[projectListId(list)]
            : sectionRefs.current[list]
    if (!container) return false
    drag.begin(list, container, id, y, pointerId, rowTop, opts)
    return true
  }

  const syncMovedFolderProjectChats = (
    movedFolder: ChatFolder,
    targetProjectId: string | undefined,
    sourceFoldersSnapshot: ChatFolder[]
  ) => {
    const srcProjectId = movedFolder.projectId || undefined
    if (targetProjectId === srcProjectId) return
    const subtreeChatIds = collectFolderChatIds(sourceFoldersSnapshot, movedFolder.id)
    if (targetProjectId) {
      const targetProject = projectsSnap.projects.find(p => p.id === targetProjectId)
      if (srcProjectId) {
        for (const cid of subtreeChatIds) removeProjectSessionLocal(srcProjectId, cid, profile)
      }
      if (targetProject && subtreeChatIds.length > 0) {
        const subtreeSessions = subtreeChatIds.map(cid => resolveProjectSessionForChat(cid, srcProjectId))
        void assignChatsToProject(targetProject, subtreeSessions)
      }
      if (targetProject) toast(t('drawer.addedToFolder', { name: targetProject.name }))
    } else if (srcProjectId) {
      for (const cid of subtreeChatIds) {
        removeProjectSessionLocal(srcProjectId, cid, profile)
        void detachChatFromProject(srcProjectId, cid)
      }
      toast(t('drawer.folderMoved'))
    }
  }

  const startFolderDrag = (
    folder: ChatFolder,
    totalRows: number,
    open: boolean,
    _tree: FolderNode[],
    pointerX: number,
    pointerY: number,
    pointerId: number,
    pointerType: string
  ) => {
    if (!canReorder) return false
    return folderDrag.begin({
      folder,
      allFolders: order.folders,
      totalRows,
      open,
      getTrees: () => folderTreesRef.current,
      blockRefs: folderBlockRefs.current,
      projectBlockRefs: projectBlockRefs.current,
      canExpandProjects: projectsCollapsed && projectsSnap.projects.length > 0,
      onExpandProjectsSection: expandProjectsSection,
      onSpringExpandProject: projectId => {
        loadProjectSessions(projectId)
        setFolderSpringExpandedProjectIds(prev => {
          if (prev.has(projectId)) return prev
          const next = new Set(prev)
          next.add(projectId)
          return next
        })
      },
      onEnd: () => {
        setFolderSpringExpandedProjectIds(prev => (prev.size === 0 ? prev : new Set()))
      },
      pointerX,
      pointerY,
      pointerId,
      pointerType,
      onCommit: (intent, commitOpts) => {
        const sourceFoldersSnapshot = order.folders
        const srcProjectId = folder.projectId || undefined
        let changed = false
        if (intent.kind === 'project') {
          const targetProjectId = intent.projectId
          if (!commitOpts?.keepCollapsed) {
            setExpandedProjects(prev => (prev[targetProjectId] ? prev : { ...prev, [targetProjectId]: true }))
            loadProjectSessions(targetProjectId)
          }
          setOrder(o => {
            const next = moveFolderToProject(o, folder.id, targetProjectId, undefined, 0, commitOpts)
            changed = next !== o
            return next
          })
          if (changed) {
            if (targetProjectId !== srcProjectId) {
              syncMovedFolderProjectChats(folder, targetProjectId, sourceFoldersSnapshot)
            } else if (folder.parentId) {
              toast(t('drawer.folderMoved'))
            }
          }
        } else if (intent.kind === 'nest') {
          if (intent.phase !== 'ready') return false
          const targetFolder = order.folders.find(f => f.id === intent.targetFolderId)
          const targetProjectId = targetFolder?.projectId || undefined
          if (targetProjectId) {
            setExpandedProjects(prev => (prev[targetProjectId] ? prev : { ...prev, [targetProjectId]: true }))
            loadProjectSessions(targetProjectId)
          }
          setOrder(o => {
            const next = moveFolderToProject(o, folder.id, targetProjectId, intent.targetFolderId, undefined, commitOpts)
            changed = next !== o
            return next
          })
          if (changed) {
            if (targetProjectId !== srcProjectId) {
              syncMovedFolderProjectChats(folder, targetProjectId, sourceFoldersSnapshot)
            } else {
              toast(t('drawer.folderMoved'))
            }
          }
        } else {
          const targetProjectId = intent.projectId || undefined
          const targetParentId = intent.parentId || undefined
          const parentChanged = targetParentId !== (folder.parentId || undefined)
          const projectChanged = targetProjectId !== srcProjectId
          if (targetProjectId) {
            setExpandedProjects(prev => (prev[targetProjectId] ? prev : { ...prev, [targetProjectId]: true }))
            loadProjectSessions(targetProjectId)
          }
          setOrder(o => {
            const next = moveFolderToProject(o, folder.id, targetProjectId, targetParentId, intent.index, commitOpts)
            changed = next !== o
            return next
          })
          if (changed) {
            if (projectChanged) {
              syncMovedFolderProjectChats(folder, targetProjectId, sourceFoldersSnapshot)
            } else if (parentChanged) {
              toast(t('drawer.folderMoved'))
            }
          }
        }
        return changed
      }
    })
  }

  // Only one ring turns in the list, on the first chat that has something running (at most two repeating animations).
  const turningChat = useMemo(() => {
    if (runningSet.size === 0) return undefined
    for (const r of needRows) if (runningSet.has(r.s.id)) return r.s.id
    for (const s of pinnedRows) if (runningSet.has(s.id)) return s.id
    for (const e of folderEntries) {
      for (const s of e.rows) if (runningSet.has(s.id)) return s.id
    }
    for (const sec of visibleSections) {
      for (const s of sec.rows) if (runningSet.has(s.id)) return s.id
    }
    return undefined
  }, [runningSet, needRows, pinnedRows, folderEntries, visibleSections])

  const handleRowLongPress = (
    s: SessionListRow,
    list: ListName | null,
    y: number,
    pid: number,
    top: number,
    initialY?: number,
    pointerType?: string
  ): boolean => {
    // Hold + move (or click-and-drag vertically with a mouse) to rearrange, pin/unpin, drop into a folder/project, or hold over another chat to create a folder.
    if (!list || !canReorder) return false
    const isDateRow = list !== 'pinned' && !isFolderList(list) && !isProjectList(list)
    const ownFolderId = isFolderList(list) ? folderListId(list) : null
    const ownProjectId = isProjectList(list)
      ? projectListId(list)
      : ownFolderId
        ? order.folders.find(f => f.id === ownFolderId)?.projectId || null
        : null
    return startDrag(list, s.id, y, pid, top, {
      immediate: initialY !== undefined,
      initialY,
      pointerType,
      sourceProjectId: ownProjectId ?? undefined,
      onLift: () => {
        if (list !== 'pinned') setPinZone(true)
      },
      onEnd: () => {
        setPinZone(false)
        setHover('')
        setHoverFolderId(null)
        setHoverProjectId(null)
        setChatSpringExpandedIds(prev => (prev.size === 0 ? prev : new Set()))
        setChatSpringExpandedProjectIds(prev => (prev.size === 0 ? prev : new Set()))
        setMergeHover(null)
      },
      onHoverChange: (nextHover, nextFolderId, nextProjectId) => {
        setHover(nextHover)
        setHoverFolderId(nextFolderId)
        setHoverProjectId(nextProjectId)
      },
      onSpringExpand: folderId => {
        setChatSpringExpandedIds(prev => {
          if (prev.has(folderId)) return prev
          const next = new Set(prev)
          next.add(folderId)
          return next
        })
      },
      onSpringExpandProject: projectId => {
        loadProjectSessions(projectId)
        setChatSpringExpandedProjectIds(prev => {
          if (prev.has(projectId)) return prev
          const next = new Set(prev)
          next.add(projectId)
          return next
        })
      },
      onExpandProjectsSection: expandProjectsSection,
      onMergeState: st => setMergeHover(st),
      onMergeCreate: target => {
        const targetParentId = target.folderId || undefined
        const targetParentFolder = targetParentId ? order.folders.find(f => f.id === targetParentId) : undefined
        const targetProjectId = targetParentFolder?.projectId || target.projectId || undefined
        if (targetProjectId) {
          setExpandedProjects(prev => (prev[targetProjectId] ? prev : { ...prev, [targetProjectId]: true }))
          loadProjectSessions(targetProjectId)
        }
        let createdId = ''
        setOrder(o => {
          const liveParent = targetParentId ? o.folders.find(f => f.id === targetParentId) : undefined
          const resolvedProjectId = liveParent ? liveParent.projectId : targetProjectId
          const scopeFolders = o.folders.filter(f => (f.projectId || undefined) === (resolvedProjectId || undefined))
          const res = createFolder(o, nextFolderName(scopeFolders), [target.targetId, s.id], resolvedProjectId, liveParent?.id)
          createdId = res.id
          return res.order
        })
        if (ownProjectId && ownProjectId !== targetProjectId) {
          removeProjectSessionLocal(ownProjectId, s.id, profile)
          if (!targetProjectId) void detachChatFromProject(ownProjectId, s.id)
        }
        if (targetProjectId && targetProjectId !== ownProjectId) {
          const targetProject = projectsSnap.projects.find(p => p.id === targetProjectId)
          if (targetProject) void assignChatToProject(targetProject, toProjectSession(s), { profile })
        }
        if (createdId) setJustCreatedFolderId(createdId)
        toast(t('drawer.folderCreated'))
        return createdId || undefined
      },
      onDrop: zone => {
        if (zone.kind === 'project' && zone.projectId) {
          const targetPid = zone.projectId
          const targetProject = projectsSnap.projects.find(p => p.id === targetPid)
          if (!zone.isCollapsedTarget) {
            setExpandedProjects(prev => (prev[targetPid] ? prev : { ...prev, [targetPid]: true }))
            loadProjectSessions(targetPid)
          }
          const dropAt = zone.isCollapsedTarget ? 0 : zone.index
          setOrder(o => {
            // Seed merged direct ids so reordering / inserting among server-loaded sessions keeps exact visual order.
            const curDirect = getProjectDirectChatIds(targetPid, o).filter(x => x !== s.id)
            const at = dropAt === undefined ? 0 : Math.max(0, Math.min(dropAt, curDirect.length))
            const seededOrder: Order = curDirect.length > 0
              ? { ...o, projectChats: { ...(o.projectChats ?? {}), [targetPid]: curDirect } }
              : o
            return assignChatToProjectOrder(seededOrder, targetPid, s.id, at)
          })
          if (ownProjectId && ownProjectId !== targetPid) {
            removeProjectSessionLocal(ownProjectId, s.id, profile)
          }
          if (targetProject) {
            if (ownProjectId !== targetPid) {
              void assignChatToProject(targetProject, toProjectSession(s), { atIndex: dropAt ?? 0, profile })
              toast(t('drawer.addedToFolder', { name: targetProject.name }))
            } else {
              addProjectSessionLocal(targetProject.id, toProjectSession(s), dropAt ?? 0, profile)
            }
          }
        } else if (zone.kind === 'pin') {
          if (list === 'pinned') {
            const next = pinnedRows.map(r => r.id).filter(x => x !== s.id)
            const at = Math.max(0, Math.min(zone.index ?? next.length, next.length))
            next.splice(at, 0, s.id)
            setOrder(o => ({
              ...o,
              pinned: restoreAside([...next, ...o.pinned.filter(x => !next.includes(x))], o.pinned, needIds)
            }))
          } else {
            const at = zone.index ?? 0
            setOrder(o => {
              const cleaned = ownProjectId ? removeChatFromProjectOrder(o, s.id, ownProjectId) : o
              const rest = cleaned.pinned.filter(x => x !== s.id && !needIds.has(x))
              rest.splice(Math.max(0, Math.min(at, rest.length)), 0, s.id)
              return {
                ...cleaned,
                pinned: restoreAside(rest, cleaned.pinned, needIds),
                folders: stripChatFromFolders(cleaned.folders, s.id),
                manual: removeManualId(cleaned.manual, s.id)
              }
            })
            if (ownProjectId) {
              removeProjectSessionLocal(ownProjectId, s.id, profile)
              void detachChatFromProject(ownProjectId, s.id)
            }
            toast('Pinned')
          }
        } else if (zone.kind === 'folder' && zone.folderId) {
          const targetFolder = order.folders.find(f => f.id === zone.folderId)
          const targetProjectId = targetFolder?.projectId || undefined
          if (targetProjectId) {
            setExpandedProjects(prev => (prev[targetProjectId] ? prev : { ...prev, [targetProjectId]: true }))
            loadProjectSessions(targetProjectId)
          }
          if (ownFolderId && zone.folderId === ownFolderId) {
            const pool = targetProjectId
              ? (projectFoldersByProject.get(targetProjectId) ?? EMPTY_PROJECT_FOLDER_LIST)
              : folderEntries
            const curIds = (pool.find(e => e.folder.id === ownFolderId)?.rows ?? []).map(r => r.id)
            const next = curIds.filter(x => x !== s.id)
            const at = Math.max(0, Math.min(zone.index ?? next.length, next.length))
            next.splice(at, 0, s.id)
            setOrder(o => reorderFolderChats(o, ownFolderId, next))
          } else {
            const target = order.folders.find(f => f.id === zone.folderId)
            setOrder(o => {
              const base = ownProjectId && ownProjectId !== targetProjectId
                ? removeChatFromProjectOrder(o, s.id, ownProjectId)
                : o
              return addChatToFolder(
                base,
                zone.folderId!,
                s.id,
                zone.isCollapsedTarget ? undefined : zone.index,
                zone.isCollapsedTarget ? { keepCollapsed: true } : undefined
              )
            })
            if (ownProjectId && ownProjectId !== targetProjectId) {
              removeProjectSessionLocal(ownProjectId, s.id, profile)
              if (!targetProjectId) void detachChatFromProject(ownProjectId, s.id)
            }
            if (targetProjectId && targetProjectId !== ownProjectId) {
              const targetProject = projectsSnap.projects.find(p => p.id === targetProjectId)
              if (targetProject) void assignChatToProject(targetProject, toProjectSession(s), { profile })
            }
            if (target) toast(t('drawer.addedToFolder', { name: target.name }))
          }
        } else if (zone.kind === 'section' && isDateRow) {
          const curIds = (visibleSections.find(g => g.group === list)?.rows ?? []).map(r => r.id)
          const next = curIds.filter(x => x !== s.id)
          const at = Math.max(0, Math.min(zone.index ?? next.length, next.length))
          next.splice(at, 0, s.id)
          const fullSec = sections.find(g => g.group === list)?.rows.map(r => r.id) ?? []
          setOrder(o => ({ ...o, manual: replaceSectionOrder(o.manual, restoreAside(next, fullSec, needIds)) }))
        } else if (zone.kind === 'unpin') {
          setOrder(o => ({ ...o, pinned: o.pinned.filter(x => x !== s.id) }))
          toast('Unpinned')
        } else if (zone.kind === 'unfolder') {
          takeChatOutOfFolder(s.id)
          if (ownProjectId) {
            setOrder(o => removeChatFromProjectOrder(o, s.id, ownProjectId))
            removeProjectSessionLocal(ownProjectId, s.id, profile)
            void detachChatFromProject(ownProjectId, s.id)
          }
        } else if (zone.kind === 'unproject' && ownProjectId) {
          setOrder(o => removeChatFromProjectOrder(o, s.id, ownProjectId))
          removeProjectSessionLocal(ownProjectId, s.id, profile)
          void detachChatFromProject(ownProjectId, s.id)
          toast(t('drawer.removedFromFolder'))
        }
      }
    })
  }

  const callbacksRef = useRef({
    archive,
    remove,
    handleRowLongPress,
    setOrder,
    startFolderDrag
  })
  callbacksRef.current = {
    archive,
    remove,
    handleRowLongPress,
    setOrder,
    startFolderDrag
  }

  const onRowOpen = useCallback((s: SessionListRow, need?: Need) => {
    haptic()
    const opening = resumeSession(s.id)
    if (need) aimAtNeed(s.id)
    opening.catch(e => toast(errText(e), 'error'))
  }, [])
  const onRowRight = useCallback((s: SessionListRow, a: RightAction) => {
    callbacksRef.current.archive(s.id, a === 'archive')
  }, [])
  const onRowDelete = useCallback((s: SessionListRow) => {
    void callbacksRef.current.remove(s)
  }, [])
  const onRowLongPress = useCallback(
    (s: SessionListRow, list: ListName | null, y: number, pid: number, top: number, initialY?: number, pointerType?: string) =>
      callbacksRef.current.handleRowLongPress(s, list, y, pid, top, initialY, pointerType),
    []
  )
  const onRowMenu = useCallback((s: SessionListRow, archivedRow: boolean) => {
    setMenu({ s, archived: archivedRow })
  }, [])
  const onFolderToggle = useCallback((folderId: string) => {
    haptic()
    callbacksRef.current.setOrder(o => toggleFolderCollapsed(o, folderId))
  }, [])
  const onFolderStartDrag = useCallback(
    (
      folder: ChatFolder,
      totalRows: number,
      open: boolean,
      scopeTree: FolderNode[],
      px: number,
      py: number,
      pid: number,
      pType: string
    ) => callbacksRef.current.startFolderDrag(folder, totalRows, open, scopeTree, px, py, pid, pType),
    []
  )

  const row = (s: SessionListRow, list: ListName | null, _idx: number, need?: Need, archivedRow = false) => {
    const isDateRow = Boolean(list && list !== 'pinned' && !isFolderList(list) && !isProjectList(list))
    const rowFolderId = list && isFolderList(list) ? folderListId(list) : undefined
    const rowProjectId = list && isProjectList(list)
      ? projectListId(list)
      : rowFolderId
        ? folderProjectById.get(rowFolderId)
        : undefined
    const isMergeTarget =
      Boolean(mergeHover) &&
      Boolean(list) &&
      list !== 'pinned' &&
      mergeHover!.targetId === s.id &&
      (mergeHover!.folderId ?? '') === (rowFolderId ?? '') &&
      (mergeHover!.projectId ?? '') === (rowProjectId ?? '')
    const mergePhase = isMergeTarget && mergeHover ? mergeHover.phase : ''
    const isDraggingThis = drag.view?.id === s.id && drag.view?.list === list
    const isGhosted = isDraggingThis && Boolean(drag.view?.lifted)
    const mergeArmedDrag = isDraggingThis && mergeHover?.phase === 'ready'
    const active = s.id === activeId
    const working = !need && workingIds.has(s.id)
    const unread = !active && !working && !need && unreadSet.has(s.id)
    const liveMsgs = active ? activeLiveMsgs : 0
    return (
      <div
        key={s.id}
        data-id={s.id}
        data-chat-id={s.id}
        data-project-id={isProjectList(list) ? projectListId(list) : undefined}
        data-date-row={isDateRow ? '1' : undefined}
        className={`drag-item${isDraggingThis ? ' dragging' : ''}${isGhosted ? ' dragging-ghosted' : ''}${mergeArmedDrag ? ' merge-armed' : ''}${mergePhase === 'charging' ? ' folder-merge-charging' : ''}${mergePhase === 'ready' ? ' folder-merge-ready' : ''}${need ? ' motion-in' : ''}`}
      >
        <SwipeRow
          s={s}
          list={list}
          active={active}
          pinned={pinnedSet.has(s.id)}
          archived={archivedRow}
          need={need}
          working={working}
          unread={unread}
          liveMsgs={liveMsgs}
          hasAgents={withAgents.has(s.id)}
          onOpen={onRowOpen}
          onRight={onRowRight}
          onDelete={onRowDelete}
          onLongPress={onRowLongPress}
          onMenu={onRowMenu}
        />
        {mergePhase && (
          <div className={`folder-merge-pill ${mergePhase}`} aria-live="polite">
            {mergePhase === 'charging' ? (
              <>
                <span className="folder-charge-ring" aria-hidden="true" />
                <span>{t('drawer.holdForFolder')}</span>
              </>
            ) : (
              <>
                <Icon n="folderOpen" size={14} />
                <span>{t('drawer.dropToCreateFolder')}</span>
              </>
            )}
          </div>
        )}
        {withAgents.has(s.id) && <NestedRows chat={s.id} snapAt={snap.at} only={needle ? agentsFound.get(s.id) : undefined} turning={s.id === turningChat} />}
      </div>
    )
  }

  // Unpinned chats outside folders are grouped by date (Today → Older); each section has its own container so rows can be
  // dragged to reorder within their section without ever leaving their section or hiding date headings.
  const translateDay = (lbl: DayGroup) =>
    lbl === 'Today'
      ? t('drawer.today')
      : lbl === 'Yesterday'
        ? t('drawer.yesterday')
        : lbl === 'This week'
          ? t('drawer.thisWeek')
          : lbl === 'This month'
            ? t('drawer.thisMonth')
            : t('drawer.older')

  const filterOptions: { id: ChatFilter; icon: IconName; label: string; count?: number }[] = [
    { id: 'all', icon: 'chat', label: t('drawer.filterAll') },
    { id: 'active', icon: 'active', label: t('drawer.filterActive'), count: activeCount || undefined },
    { id: 'scheduled', icon: 'clock', label: t('drawer.filterScheduled'), count: scheduledCount || undefined },
    { id: 'archived', icon: 'archive', label: t('drawer.archived'), count: archived != null ? archived.length : undefined }
  ]
  const currentFilterOpt = filterOptions.find(o => o.id === filter) ?? filterOptions[0]

  const renderFolderBlock = (node: FolderNode, scopeTree: FolderNode[]) => {
    const { folder, rows, children, totalRows, depth } = node
    const chatDropHot = hoverFolderId === folder.id
    const folderInsertHot =
      folderDrag.state?.intent?.kind === 'insert' && folderDrag.state.intent.parentId === folder.id
    const blockDropHot = chatDropHot || folderInsertHot
    const folderNestPhase: '' | 'charging' | 'ready' =
      folderDrag.state?.intent?.kind === 'nest' && folderDrag.state.intent.targetFolderId === folder.id
        ? folderDrag.state.intent.phase
        : ''
    const springExpanded =
      Boolean(folderDrag.state?.springExpandedIds.has(folder.id)) || chatSpringExpandedIds.has(folder.id)
    const draggingFromHere = drag.view?.list === folderListKey(folder.id)
    const draggingThis = folderDrag.state?.folderId === folder.id
    const open = !draggingThis && (springExpanded || !folder.collapsed || Boolean(needle))
    const chatListKey = folderListKey(folder.id)
    return (
      <div
        key={folder.id}
        ref={el => {
          folderBlockRefs.current[folder.id] = el
        }}
        data-id={folder.id}
        data-folder-id={folder.id}
        className={`folder-block${depth > 0 ? ' nested' : ''}${open ? ' open' : ''}${blockDropHot ? ' folder-drop-hot' : ''}${draggingThis ? ' dragging' : ''}${folderNestPhase === 'charging' ? ' folder-merge-charging' : ''}${folderNestPhase === 'ready' ? ' folder-merge-ready' : ''}${justCreatedFolderId === folder.id ? ' just-created' : ''}`}
      >
        <div className="folder-row">
          <FolderToggleButton
            folder={folder}
            open={open}
            totalRows={totalRows}
            scopeTree={scopeTree}
            dropHot={chatDropHot}
            draggingFromHere={draggingFromHere}
            hover={hover}
            nestPhase={folderNestPhase}
            canReorder={canReorder}
            onToggle={onFolderToggle}
            onStartDrag={onFolderStartDrag}
          />
          <button
            type="button"
            className="row-menu-btn"
            aria-label={t('drawer.folderOptions')}
            onPointerDown={e => e.stopPropagation()}
            onClick={e => {
              e.stopPropagation()
              haptic()
              setFolderMenu(folder)
            }}
          >
            <Icon n="dots" />
          </button>
        </div>
        {open && (
          <div
            ref={el => {
              folderRefs.current[folder.id] = el
            }}
            data-folder-list={folder.id}
            className="folder-chats"
          >
            {children.length > 0 && (
              <div className="folder-subfolders" role="group" aria-label={folder.name}>
                {children.map(child => renderFolderBlock(child, scopeTree))}
              </div>
            )}
            {rows.length > 0 ? (
              rows.map((s, i) => row(s, chatListKey, i))
            ) : children.length === 0 ? (
              <div className="folder-empty dim small">{t('drawer.folderEmpty')}</div>
            ) : null}
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      {!query && (projectsSnap.loaded || projectsSnap.projects.length > 0) && (
        <div className="projects-section" role="region" aria-label={t('drawer.projects')}>
          <div className="projects-head">
            <button
              type="button"
              className="projects-head-toggle"
              aria-expanded={!projectsCollapsed}
              onClick={toggleProjectsCollapsed}
            >
              <span className="projects-head-chev" aria-hidden="true">
                <Icon n="right" size={13} />
              </span>
              <span>{t('drawer.projects')}</span>
              {projectsSnap.projects.length > 0 && (
                <span className="projects-head-count">{projectsSnap.projects.length}</span>
              )}
            </button>
            <button
              type="button"
              className="projects-add-btn"
              aria-label={t('drawer.newProject')}
              title={t('drawer.newProject')}
              onClick={() => void createNewProject()}
            >
              <Icon n="plus" size={15} />
            </button>
          </div>
          {!projectsCollapsed && (
            <div className="projects-list">
              {projectsSnap.projects.length === 0 ? (
                <div className="project-empty">{t('drawer.noProjects')}</div>
              ) : (
                projectsSnap.projects.map(p => {
                  const open =
                    Boolean(expandedProjects[p.id]) ||
                    chatSpringExpandedProjectIds.has(p.id) ||
                    folderSpringExpandedProjectIds.has(p.id)
                  const shortPath = shortProjectPath(p)
                  const isActive = projectsSnap.activeId === p.id
                  const chatProjectHot = hoverProjectId === p.id
                  const folderProjectHot =
                    (folderDrag.state?.intent?.kind === 'project' && folderDrag.state.intent.projectId === p.id) ||
                    (folderDrag.state?.intent?.kind === 'insert' &&
                      folderDrag.state.intent.projectId === p.id &&
                      !folderDrag.state.intent.parentId &&
                      folderDrag.state.draggedProjectId !== p.id)
                  const projectDropHot = chatProjectHot || folderProjectHot
                  return (
                    <div
                      key={p.id}
                      ref={el => {
                        projectBlockRefs.current[p.id] = el
                      }}
                      data-project-id={p.id}
                      className={`project-block${open ? ' open' : ''}${isActive ? ' active' : ''}${projectDropHot ? ' project-drop-hot' : ''}`}
                    >
                      <div className="project-row">
                        <button
                          type="button"
                          className="project-toggle"
                          aria-expanded={open}
                          onClick={() => toggleProject(p.id)}
                        >
                          <span className="project-chev" aria-hidden="true">
                            <Icon n="right" size={13} />
                          </span>
                          <span className="project-icon" aria-hidden="true" style={p.color ? { color: p.color } : undefined}>
                            <Icon n={resolveProjectIcon(p.icon)} size={15} />
                          </span>
                          <span className="project-meta">
                            <span className="project-name" dir="auto">{p.name}</span>
                            {shortPath && <span className="project-path">{shortPath}</span>}
                          </span>
                          {projectDropHot && <span className="project-drop-pill">{t('drawer.dropToAddFolder')}</span>}
                        </button>
                        <button
                          type="button"
                          className="row-menu-btn"
                          aria-label={t('drawer.projectOptions')}
                          onClick={e => {
                            e.stopPropagation()
                            haptic()
                            setProjectMenu(p)
                          }}
                        >
                          <Icon n="dots" />
                        </button>
                      </div>
                      {open && (
                        <ProjectBody
                          project={p}
                          pFolders={projectFoldersByProject.get(p.id) ?? EMPTY_PROJECT_FOLDER_LIST}
                          projectChatIds={order.projectChats?.[p.id]}
                          rawSessions={projectsSnap.sessions[p.id]}
                          pLoading={Boolean(projectsSnap.loadingSessions[p.id])}
                          byId={byId}
                          needle={needle}
                          bodyRef={el => {
                            projectBodyRefs.current[p.id] = el
                          }}
                          renderFolderBlock={renderFolderBlock}
                          renderRow={row}
                        />
                      )}
                    </div>
                  )
                })
              )}
            </div>
          )}
        </div>
      )}
      {!query && (
        <div className="drawer-view-bar">
          <div ref={filterWrapRef} className="drawer-filter-wrap">
            <button
              type="button"
              className={`drawer-filter-btn${filter !== 'all' ? ' filtered' : ''}`}
              aria-haspopup="menu"
              aria-expanded={filterOpen}
              aria-label={`${t('drawer.filterChats')}: ${currentFilterOpt.label}`}
              onClick={() => {
                haptic()
                setFilterOpen(v => !v)
              }}
            >
              <span className="drawer-filter-icon" aria-hidden="true">
                <Icon n={currentFilterOpt.icon} size={14} />
              </span>
              <span className="drawer-filter-label">{currentFilterOpt.label}</span>
              <span className="drawer-filter-chev" aria-hidden="true">
                <Icon n="down" size={13} />
              </span>
            </button>
            {filterOpen && (
              <div className="drawer-filter-menu" role="menu" aria-label={t('drawer.filterChats')}>
                {filterOptions.map(opt => {
                  const on = opt.id === filter
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={on}
                      className={`drawer-filter-opt${on ? ' on' : ''}`}
                      onClick={() => {
                        haptic()
                        setFilter(opt.id)
                        setFilterOpen(false)
                      }}
                    >
                      <span className="drawer-filter-opt-icon" aria-hidden="true">
                        <Icon n={opt.icon} size={14} />
                      </span>
                      <span className="drawer-filter-opt-label">{opt.label}</span>
                      {opt.count !== undefined && <span className="drawer-filter-opt-count">{opt.count}</span>}
                      <span className="drawer-filter-opt-check" aria-hidden="true">
                        {on ? <Icon n="check" size={14} /> : null}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
          <button
            type="button"
            className="drawer-new-folder-btn"
            aria-label={t('drawer.newFolder')}
            title={t('drawer.newFolder')}
            onClick={() => void createNewFolder()}
          >
            <Icon n="folderPlus" size={15} />
          </button>
        </div>
      )}
      {effectiveFilter === 'archived' && (
        <div className="archived-list">
          {archived == null && <div className="dim pad">{t('common.loading')}</div>}
          {archived?.length === 0 && <div className="dim pad">{t('drawer.nothingArchived')}</div>}
          {archived?.filter(match).map((s, i) => row(s, null, i, undefined, true))}
        </div>
      )}
      {effectiveFilter === 'active' && (
        <>
          {initialLoading && <div className="dim pad">{t('drawer.loadingChats')}</div>}
          {!initialLoading && needRows.length === 0 && activeUnneededRows.length === 0 && (
            <div className="dim pad">{t('drawer.noActiveChats')}</div>
          )}
          {needRows.length > 0 && (
            <NeedsGroup>{needRows.map(({ s, need }, i) => row(s, null, i, need))}</NeedsGroup>
          )}
          {activeUnneededRows.map((s, i) => row(s, null, i))}
        </>
      )}
      {effectiveFilter === 'scheduled' && (
        <>
          {initialLoading && <div className="dim pad">{t('drawer.loadingChats')}</div>}
          {!initialLoading && scheduledSections.length === 0 && (
            <div className="dim pad">{t('drawer.noScheduledRuns')}</div>
          )}
          {scheduledSections.map(sec => (
            <div key={`sched:${sec.group}`}>
              <div className="group-title" role="heading" aria-level={2}>
                {translateDay(sec.group)}
              </div>
              <div>{sec.rows.map((s, i) => row(s, null, i))}</div>
            </div>
          ))}
        </>
      )}
      {effectiveFilter === 'all' && (
        <>
          {initialLoading && <div className="dim pad">{t('drawer.loadingChats')}</div>}
          {!initialLoading && sessions.length === 0 && <div className="dim pad">{t('drawer.noChats')}</div>}
          {needRows.length > 0 && (
            <NeedsGroup>{needRows.map(({ s, need }, i) => row(s, null, i, need))}</NeedsGroup>
          )}
          {(pinnedRows.length > 0 || pinZone) && (
            <>
              <div id="pinned-title" className="group-title" role="heading" aria-level={2}>
                <Icon n="pin" /> {t('drawer.pinned')}{hover === 'unpin' && <span className="pin-hint">{t('drawer.releaseToUnpin')}</span>}
              </div>
              <div ref={pinnedRef} role="group" aria-labelledby="pinned-title" className={hover === 'pin' ? 'pin-list drop-hot' : 'pin-list'}>
                {pinnedRows.map((s, i) => row(s, 'pinned', i))}
                {pinnedRows.length === 0 && <div className="pin-empty">{t('drawer.dropToPin')}</div>}
              </div>
            </>
          )}
          {rootFolderTree.length > 0 && (
            <div className="folders-group" role="group" aria-label={t('drawer.folders')}>
              {rootFolderTree.map(node => renderFolderBlock(node, rootFolderTree))}
            </div>
          )}
          {visibleSections.map(sec => (
            <div key={`g:${sec.group}`}>
              <div className="group-title" role="heading" aria-level={2}>
                {translateDay(sec.group)}
              </div>
              <div
                ref={el => {
                  sectionRefs.current[sec.group] = el
                }}
                data-section={sec.group}
              >
                {sec.rows.map((s, i) => row(s, sec.group, i))}
              </div>
            </div>
          ))}
          {hits && hits.length > 0 && (
            <>
              <div className="group-title">{t('drawer.inMessages')}</div>
              {hits.map(h => (
                <button
                  key={h.id}
                  className="hit-row"
                  onClick={() => {
                    haptic()
                    const { terms, plain } = parseSnippet(h.snippet)
                    resumeSession(h.id)
                      .then(() => setState({ jump: { storedId: h.id, terms, snippet: plain } }))
                      .catch(e => toast(errText(e), 'error'))
                  }}
                >
                  <span className="hit-title">{h.title ? <Title text={h.title} /> : t('drawer.untitled')}</span>
                  <span className="hit-snippet">
                    {h.snippet
                      .replace(/\\+[nt]/g, ' ')
                      .replace(/\\+"/g, '"')
                      .replace(/\*\*|`/g, '') // markdown marks read as noise in a one-line preview
                      .split(/(>>>.*?<<<)/g)
                      .map((part, i) =>
                        part.startsWith('>>>') ? <mark key={i}>{part.slice(3, -3)}</mark> : <span key={i}>{part}</span>
                      )}
                  </span>
                </button>
              ))}
            </>
          )}
          {moreSessionsMayExist() && <MoreChatsButton />}
        </>
      )}
      {menu &&
        createPortal(
          <SessionMenu
            s={menu.s}
            archived={menu.archived}
            pinned={pinnedSet.has(menu.s.id)}
            folders={order.folders}
            projectNames={projectNames}
            currentFolder={folderOfChat(order.folders, menu.s.id)}
            close={() => setMenu(null)}
            onPin={on => pin(menu.s.id, on)}
            onArchive={on => archive(menu.s.id, on)}
            onDelete={() => remove(menu.s)}
            onMoveToFolder={fid => moveChatToFolder(menu.s.id, fid)}
            onRemoveFromFolder={() => takeChatOutOfFolder(menu.s.id)}
          />,
          document.body
        )}
      {folderMenu &&
        (() => {
          const siblings = order.folders.filter(
            f =>
              (f.projectId || undefined) === (folderMenu.projectId || undefined) &&
              (f.parentId || undefined) === (folderMenu.parentId || undefined)
          )
          const idx = siblings.findIndex(f => f.id === folderMenu.id)
          return createPortal(
            <FolderMenu
              folder={folderMenu}
              allFolders={order.folders}
              canMoveUp={idx > 0}
              canMoveDown={idx >= 0 && idx < siblings.length - 1}
              close={() => setFolderMenu(null)}
              onRename={name => setOrder(o => renameFolder(o, folderMenu.id, name))}
              onCreateSubfolder={() => void createNewFolder(folderMenu.projectId, folderMenu.id)}
              onMoveUp={() => setOrder(o => moveFolderByStep(o, folderMenu.id, -1))}
              onMoveDown={() => setOrder(o => moveFolderByStep(o, folderMenu.id, 1))}
              onMoveInto={parentId => {
                setOrder(o => moveFolder(o, folderMenu.id, parentId))
                toast(t('drawer.folderMoved'))
              }}
              onMoveToRoot={() => {
                setOrder(o => moveFolder(o, folderMenu.id, undefined))
                toast(t('drawer.folderMoved'))
              }}
              onMoveOut={() => {
                const parent = order.folders.find(f => f.id === folderMenu.parentId)
                setOrder(o => moveFolder(o, folderMenu.id, parent?.parentId))
                toast(t('drawer.folderMoved'))
              }}
              onDelete={() => void removeFolder(folderMenu)}
            />,
            document.body
          )
        })()}
      {projectMenu &&
        createPortal(
          <ProjectMenu
            project={projectMenu}
            close={() => setProjectMenu(null)}
            onNewChat={() => void startProjectChat(projectMenu)}
            onCreateFolder={() => void createNewFolder(projectMenu.id)}
            onEdit={() => setEditingProject(projectMenu)}
            onManage={() => {
              openLibrary('projects')
              setState({ drawer: false })
            }}
            onDelete={() => void removeProject(projectMenu)}
          />,
          document.body
        )}
      {newProjectOpen &&
        createPortal(
          <ProjectSheet
            onClose={() => setNewProjectOpen(false)}
            onSaved={() => {
              setProjectsCollapsed(false)
              try {
                localStorage.setItem('hm.projects.collapsed', '0')
              } catch {
                /* private mode */
              }
            }}
          />,
          document.body
        )}
      {editingProject &&
        createPortal(
          <ProjectSheet
            project={editingProject}
            onClose={() => setEditingProject(null)}
          />,
          document.body
        )}
      {drag.view?.lifted &&
        (() => {
          const ghostChat =
            byId.get(drag.view.id) ??
            (() => {
              for (const pList of Object.values(projectsSnap.sessions)) {
                const ps = pList?.find(x => x.id === drag.view!.id)
                if (ps) return { id: ps.id, title: ps.title || ps.label || '', last_active: ps.last_active } as SessionListRow
              }
              return undefined
            })()
          if (!ghostChat) return null
          const ghostPinned = pinnedSet.has(ghostChat.id)
          const ghostAgentCount = withAgents.has(ghostChat.id) ? nestedOf(ghostChat.id).total : 0
          const ghostMergeArmed = mergeHover?.phase === 'ready'
          const when = ago(lastActive(ghostChat))
          const msgs = formatMessageCount(
            resolveMessageCount(ghostChat.message_count, ghostChat.id === activeId ? activeLiveMsgs : 0),
            t
          )
          const sub = [when, msgs].filter(Boolean).join(' · ')
          return createPortal(
            <div
              ref={drag.ghostRef}
              className={`chat-drag-ghost${drag.view.isTouch ? ' chat-drag-ghost--touch' : ''}${ghostMergeArmed ? ' chat-drag-ghost--merge-armed' : ''}`}
              aria-hidden="true"
              style={{
                width: `${drag.view.ghostWidth}px`,
                transform: `translate3d(${drag.view.ghostLeft}px, ${drag.ghostYRef.current}px, 0)`
              }}
            >
              <span className="chat-drag-ghost-main">
                <span className="chat-drag-ghost-title">
                  {ghostPinned && (
                    <span className="pin-dot">
                      <Icon n="pin" />{' '}
                    </span>
                  )}
                  {ghostChat.title ? <Title text={ghostChat.title} /> : ghostChat.preview || t('drawer.untitled')}
                </span>
                {sub && <span className="chat-drag-ghost-sub">{sub}</span>}
              </span>
              {ghostAgentCount > 0 && (
                <span className="chat-drag-ghost-badge">
                  <Icon n="bot" size={12} /> {ghostAgentCount}
                </span>
              )}
            </div>,
            document.body
          )
        })()}
      {(() => {
        const dragState = folderDrag.state
        if (!dragState || !dragState.scroller.isConnected) return null
        const dropLineIntent =
          dragState.intent?.kind === 'insert'
            ? dragState.intent
            : dragState.intent?.kind === 'nest' && dragState.intent.phase === 'charging'
              ? dragState.fallbackInsert
              : null
        if (!dropLineIntent) return null
        const lineTop = dragState.visualLineY ?? dropLineIntent.lineY
        return createPortal(
          <div
            className="folder-drop-line"
            aria-hidden="true"
            data-drag-overlay="1"
            data-parent-id={dropLineIntent.parentId ?? ''}
            data-index={String(dropLineIntent.index)}
            data-depth={String(dropLineIntent.depth)}
            style={{
              top: `${lineTop}px`,
              insetInlineStart: `${Math.min(dragState.maxLineInset, (dropLineIntent.projectId ? 34 : 12) + dropLineIntent.depth * 20)}px`
            }}
          />,
          dragState.scroller
        )
      })()}
      {folderDrag.state &&
        createPortal(
          <div
            ref={folderDrag.ghostRef}
            className={`folder-drag-ghost${folderDrag.state.isTouch ? ' folder-drag-ghost--touch' : ''}`}
            aria-hidden="true"
            style={{
              width: `${folderDrag.state.ghostWidth}px`,
              transform: `translate3d(${folderDrag.state.ghostLeft}px, ${folderDrag.ghostYRef.current}px, 0)`
            }}
          >
            <span className="folder-drag-ghost-icon" aria-hidden="true">
              <Icon n={folderDrag.state.open ? 'folderOpen' : 'folder'} size={16} />
            </span>
            <span className="folder-drag-ghost-name" dir="auto">
              {folderDrag.state.name}
            </span>
            <span className="folder-drag-ghost-count">{folderDrag.state.count}</span>
          </div>,
          document.body
        )}
    </>
  )
}
