import { HermuxMark } from './components/BrandLogo'
import { EmptyBg } from './components/EmptyBg'
import { openSettingsOn } from './settings-open'
import { useModelReady } from './model-ready'
import { appVersion, haptic, isDevtoolsBuild } from './bridge'
import { remoteDebugStrip, useRemoteDebug } from './remotedebug'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { onStreamTailChange } from './stream-tail'
import { flushDrafts } from './drafts'
import { afterChatOpens, compressChat, connect, errText, flushSessionsCache, loadEarlierMessages, loadEarlierToMark, openSessionFromNotification, reconnectNow, requestChat, switchProfile } from './gateway'
import { MAX_JUMP_PAGES } from './history-paging'
import { closeScreen, getState, setState, toast, useStore, type ChatItem, type Toast, type Todo } from './store'
import { ItemView, ToolRunHead, TurnWorkHead } from './components/ChatItems'
import { NeedWords } from './components/SessionList'
import { SubAgentSheet, SubGroupHead, SubGroupRows, groupProps } from './components/SubAgentsCore'
import { stepMark, stepWord } from './toolsay'
import { foldMap } from './fold'
import { trackThought, turnFoldMap, turnWorks, type TurnChoice, type TurnWork } from './turnfold'
import { findSubAgentByChild, subFoldMap, type SubItem } from './subagents'
import { askUnlock, lockView } from './lockview'
import { turnChanges } from './changes'
import { TurnChangesCard } from './components/Changes'
import { Chevron, Collapse } from './components/ui'
import { Composer } from './components/Composer'
import { TrayHandle } from './components/Tray'
import { QueuedDock } from './components/Queued'
import { Scrubber, paintRail } from './components/Scrubber'
import { SCROLL_FADE_MS, SCRUB_MIN, SCRUB_OVERFLOW_PX, mergeScrubMarks, railPosition, readLine } from './scrub'
import { TtsPlayer } from './components/TtsPlayer'
import { Drawer } from './components/Drawer'

import {
  BtwSheet,
  ChatMenuSheet,
  CommandsSheet,
  ContextSheet,
  DraftMenuSheet,
  GoalSheet,
  ModelSheet,
  ReportHost,
  RequestSheet,
  RollbackSheet,
  SessionActionsSheet,
  StarCard,
  StatsCard,
  StatusSheet,
  useCompress,
  useSheetOpenSync,
  WhatsNewAfterUpdate
} from './components/ModalsCore'
import { bannerItems, startActivityPolling } from './activity'
import { aimAtNeed, currentRequest, needsPhrase, openNeeds, setRequestChat, sheetBackInView, useLockView } from './needsyou'
import { DialogHost } from './dialog'
import { startWhatsNewAfterUpdate } from './whatsnew'
import { startStarAsk } from './starask'
import { CanvasPanel, CanvasPull } from './components/CanvasCore'
import { startCanvasSync, useCanvas } from './canvas'
import { screenChat, shownItems, shownKey, shownTitle, viewKind, viewSettled } from './chatview'
import { backTop } from './backstack'
import { installSwipeToDrawer, openChatCanvas } from './swipe'
import { installPullToBtw } from './pullbtw'
import { installOverscrollBounce } from './components/useOverscrollBounce'
import { btwOpen } from './btw'
import { findHit, findMatches, firstRange, hasExactHit, highlightWords } from './jump'
import { flashClass } from './flash'
import { useBackHandler } from './backstack'
import { recentPrompts } from './recent'
import { BACK_GRACE_MS, firstUnseen, lastBack, lastVisit, latestItemAt, newWhileAway, noteAway, noteBack, onBack } from './visit'
import { refreshPhoneTextScale, savedTextChoice, subscribePhoneTextScale } from './textscale'
import { bare, useCommandCatalog, type CommandEntry } from './commands'
import { Title, plainTitle } from './components/Title'
import { useAutoRead, useDraftAutoRead } from './voice'
import { dotState, startHealthPolling, checkHealth } from './health'
import {
  LazyBotsScreen as BotsScreen,
  LazyCronScreen as CronScreen,
  LazyLibraryScreen as LibraryScreen,
  LazyMemoryScreen as MemoryScreen,
  LazySearchScreen as SearchScreen,
  LazySettingsScreen as SettingsScreen,
  LazySetupFlow as SetupFlow,
  LazySetupScreen as SetupScreen,
  LazySkillsScreen as SkillsScreen,
  LazyUninstallResume as UninstallResume
} from './components/LazyScreens'
import { checkSetupFlow, watchFirstRun } from './setup-boot'
import { refreshPanelValues } from './panelvalues'
import { refreshProjects } from './projects'
import { onAppResume } from './chatsnapshot'
import { sideHidden } from './sidepanel'
import { Spinner } from './components/Spinner'
import { liveStep, turnTick, workRail } from './agentmotion'
import { BgApp } from './components/BgApp'
import { LocalAlertBanner } from './components/LocalAlertBanner'
import { refreshBg } from './bgapp'
import { bootMark } from './boot'
import { toggleSide, useSidePanel } from './sidepanel'
import { Icon, type IconName } from './components/icons'
import { barInsets, onBarInsets, watchBars } from './barinsets'
import { cascade, lessMotion, motionLevel, setAppAway } from './motion'
import { cancelSettingsMirror, syncSettingsOnConnect } from './settings-sync'
import { useLang } from './i18n'

declare global {
  interface Window {
    hermesBack?: () => boolean
    hermesResume?: () => void
    hermesPause?: () => void
    hermesOpenSession?: (id: string, draft?: string) => void
    __hmRepaint?: () => void
  }
}

let repaintRaf = 0
// Forces a zero-layout, zero-flicker 1-frame root paint invalidation so Android WebView commits a fresh
// CompositorFrame after Chromium's 10 s hidden DrawFunctor reclaim or screen-off renderer idle.
function nudgeWebViewPaint(): void {
  const el = document.getElementById('root') || document.body
  if (!el) return
  el.style.outline = '1px solid rgba(128,128,128,0.004)'
  el.style.outlineOffset = '-1px'
  if (repaintRaf) cancelAnimationFrame(repaintRaf)
  repaintRaf = requestAnimationFrame(() => {
    repaintRaf = 0
    el.style.outline = ''
    el.style.outlineOffset = ''
  })
}
window.__hmRepaint = nudgeWebViewPaint

// Android back button: close the top-most overlay first.
window.hermesBack = () => {
  if (backTop()) return true // dialogs, pickers, sheets and settings sub-pages first
  const s = getState()
  if (s.sheet) {
    const visible = Boolean(document.querySelector('.sheet-backdrop:not(.leaving)'))
    setState({ sheet: null })
    return visible
  }
  if (s.drawer) {
    setState({ drawer: false })
    return true
  }
  if (s.screen) {
    closeScreen()
    return true
  }
  return false
}
window.hermesOpenSession = (id: string, draft?: string) => openSessionFromNotification(id, draft)
// Called by the shell when the app returns to the foreground.
window.hermesResume = () => {
  setAppAway(false)
  nudgeWebViewPaint()
  sheetBackInView()
  if (window.matchMedia('(min-width: 840px)').matches && !sideHidden()) {
    refreshPanelValues() // the docked list's rows (at most once a minute)
    refreshProjects()
  }
  onAppResume() // the docked list's order (chatsnapshot.ts)
  noteBack()
  if (getState().conn !== 'open') reconnectNow()
  refreshBg()
}
// Called by the shell when the app leaves the foreground (Home, another app, screen off): the open chat was seen until
// now (visit.ts). The page's own visibilitychange may come later or not at all in a WebView.
window.hermesPause = () => {
  flushDrafts()
  flushSessionsCache()
  setAppAway(true) // repeating animations stand still while the app is away (motion.ts)
  const a = getState().active
  noteAway(a?.storedId, a ? latestItemAt(a.items) : 0)
}
document.addEventListener('visibilitychange', () => {
  setAppAway(document.visibilityState === 'hidden')
  if (document.visibilityState === 'visible') {
    nudgeWebViewPaint()
    sheetBackInView()
  }
})

setRequestChat(requestChat) // needsyou.ts stays free of gateway.ts

const Header = memo(function Header() {
  const { t } = useLang()
  const rawTitle = useStore(shownTitle)
  const settled = useStore(viewSettled) // false while another chat opens: `active` is not the chat on screen
  const subMeta = findSubAgentByChild(useStore(screenChat))
  const title = rawTitle || (subMeta ? subMeta.goal || 'Sub-agent' : '')
  const isSubAgent = Boolean(subMeta)
  const profile = useStore(s => s.profile)
  const hasActive = useStore(s => Boolean(s.active))
  const dot = useStore(s => dotState(s.conn, s.health))
  const chatReading = useAutoRead(useStore(s => s.active?.storedId))
  const draftReading = useDraftAutoRead()
  const reading = hasActive ? chatReading : draftReading
  const canvasDocs = useCanvas(c => c.docs.length)
  const canvasWriting = useCanvas(c => Boolean(c.writing))
  const unread = useStore(s => s.unread.length > 0)
  const needs = useStore(s => openNeeds(s).length)
  const [wide, sideHidden] = useSidePanel()
  // Wide screens: ☰ hides or shows the docked chat list (sidepanel.ts); phones: it opens the drawer. A chat that needs
  // the person comes before unread ones, in the name and in the dot.
  const needing = needs > 0 ? needsPhrase(needs) : ''
  const menuLabel = wide
    ? `${sideHidden ? t('header.showChatList') : t('header.hideChatList')}${needing ? ` (${needing})` : ''}`
    : needing
      ? `${t('drawer.chats')} (${needing})`
      : unread
        ? t('header.sessionsUnread')
        : t('header.sessions')
  return (
    <header className="topbar">
      <button className="icon-btn menu-btn" aria-label={menuLabel} onClick={() => (wide ? toggleSide() : setState({ drawer: true }))}>
        <Icon n="panelLeft" size={22} />
        {needing ? <span className="needs-dot on-menu" /> : unread && <span className="unread-dot on-menu" />}
      </button>
      <button className="title-btn" onClick={() => setState({ sheet: 'status' })}>
        {/* Keyed by the title: a renamed or newly opened chat's title arrives softly (agent-motion.css). */}
        <span className="title" key={title || ''}>
          {isSubAgent && <Icon n="bot" size={15} className="title-bot" />}
          <Title text={title} fallback={hasActive ? t('drawer.newChat') : 'Hermux'} />
        </span>
        <span className="subtitle">
          <span className={`conn-dot ${dot}`} aria-label={t('header.backendStatus')} />
          {reading ? <span className="reading-badge" title="Reading replies aloud"><Icon n="speaker" label="Reading aloud" /></span> : null}
          {profile !== 'default' ? profile : t('header.hermuxAgent')}
        </span>
      </button>
      {(
        <button
          className={`icon-btn canvas-btn${canvasWriting ? ' writing' : ''}`}
          aria-label={canvasWriting ? t('header.canvasWriting') : t('header.canvas')}
          onClick={openChatCanvas}
        >
          <Icon n="canvas" size={22} />
          {canvasDocs > 0 && <span className="canvas-dot" />}
        </button>
      )}
      <button
        className="icon-btn"
        aria-label={t('header.chatOptions')}
        disabled={!settled}
        onClick={() => setState({ sheet: hasActive ? 'chat-menu' : 'draft-menu' })}
      >
        <Icon n="dots" size={22} />
      </button>
    </header>
  )
})

function ConnBanner() {
  const { t } = useLang()
  const conn = useStore(s => s.conn)
  const detail = useStore(s => s.connDetail)
  const [secs, setSecs] = useState(0)
  useEffect(() => {
    if (conn === 'open') {
      setSecs(0)
      return
    }
    const t0 = Date.now()
    let id: ReturnType<typeof setInterval> | undefined
    const stop = () => {
      if (id !== undefined) clearInterval(id)
      id = undefined
    }
    const go = () => {
      stop()
      if (document.visibilityState === 'visible') {
        setSecs(Math.floor((Date.now() - t0) / 1000))
        id = setInterval(() => setSecs(Math.floor((Date.now() - t0) / 1000)), 1000)
      }
    }
    go()
    document.addEventListener('visibilitychange', go)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', go)
    }
  }, [conn])
  if (conn === 'open') return null
  const label = detail || (conn === 'connecting' ? t('header.connecting') : t('header.offline'))
  return (
    <div className="conn-banner">
      <Spinner small />
      <span className="conn-label">
        {label}
        {secs >= 3 ? ` · ${secs}s` : ''}
        {secs >= 20 ? ' · taking long' : ''}
      </span>
      {secs >= 10 && (
        <button className="mini" onClick={() => setState({ screen: 'setup' })}>
          {t('header.checkSetup')}
        </button>
      )}
      <button className="mini" onClick={() => reconnectNow()}>
        {secs >= 20 ? t('header.restartHermux') : t('common.retry')}
      </button>
    </div>
  )
}

const EMPTY_TODOS: Todo[] = []

/** What Hermes is doing that the chat stream doesn't show: background review, other chats, other bots. */
function ActivityBanner() {
  const locked = useLockView()
  const items = useStore(s => s.activity)
  const activeId = useStore(s => s.active?.storedId)
  const running = useStore(s => s.active?.running ?? false)
  const sessions = useStore(s => s.sessions)
  const waiting = useStore(openNeeds)
  // Over the lock screen show nothing here (no other chats' titles, waits or live tool text).
  if (locked) return null
  const needs = waiting
  // The open chat's own live turn already has the status line.
  const all = bannerItems(items, activeId, running)
  // The banner shows when it always did: a wait can last an hour, and that height belongs to the chat (the header button
  // and the list say it meanwhile). While it shows, chats that need the person come first, named as waiting, not working.
  if (all.length === 0) return null
  const shown = all.filter(i => !needs.some(n => n.session === i.session))
  if (needs.length > 0) {
    // With the words of the chat list. A tap opens the chat; its sheet asks.
    const n = needs[0]
    const more = needs.length - 1 + shown.length
    return (
      <button
        className="activity-banner"
        onClick={() => {
          openSessionFromNotification(n.session)
          aimAtNeed(n.session)
        }}
      >
        <span className="needs-dot" />
        <span className="activity-text">
          <b>{plainTitle(sessions.find(x => x.id === n.session)?.title) || 'another chat'}: </b>
          Needs you · <NeedWords need={n} />
          {more > 0 ? <span className="dim"> (+{more} more)</span> : null}
        </span>
      </button>
    )
  }
  const first = shown[0]
  const here = first.session === activeId
  const where = here ? '' : plainTitle(sessions.find(x => x.id === first.session)?.title) || first.profile || 'another chat'
  return (
    <button
      className="activity-banner"
      disabled={here}
      onClick={() => !here && void openSessionFromNotification(first.session)}
    >
      <Spinner small />
      <span className="activity-text">
        {where ? <b>{where}: </b> : null}
        {first.text}
        {shown.length > 1 ? <span className="dim"> (+{shown.length - 1} more)</span> : null}
      </span>
    </button>
  )
}

const COMPRESS_AT = 80
const compressDismissed = new Set<string>()

/** Near a full context: offer to summarise older turns (session.compress) before Hermes starts forgetting. */
function CompressHint() {
  const { t } = useLang()
  const pct = useStore(s => s.active?.ctx?.percent ?? 0)
  const id = useStore(s => s.active?.storedId ?? '')
  const running = useStore(s => s.active?.running ?? false)
  const [, bump] = useState(0)
  const { busy, run } = useCompress(() => compressDismissed.add(id))
  if (!id || pct < COMPRESS_AT || (running && !busy) || compressDismissed.has(id)) return null
  return (
    <div className="compress-hint">
      <span>
        Context {Math.round(pct)}% full. {busy ? 'Compressing…' : 'Compress older turns so Hermux keeps up?'}
      </span>
      <button
        className="btn compress-go"
        disabled={busy}
        onClick={run}
      >
        {busy ? <Spinner small /> : t('header.compress')}
      </button>
      {!busy && (
        <button
          className="icon-btn compress-x"
          aria-label="Not now"
          onClick={() => {
            compressDismissed.add(id)
            bump(n => n + 1)
          }}
        >
          <Icon n="close" />
        </button>
      )}
    </div>
  )
}

const GOAL_HIDDEN = new Set(['cleared', 'done', 'complete', 'completed', 'achieved'])

/** The goal and tasks lines above the composer. The live status line (spinner, status, elapsed time, tokens per second)
 *  is in the composer's tray (Tray.tsx `StatusLine`). */
function StatusBar() {
  const todos = useStore(s => s.active?.todos ?? EMPTY_TODOS)
  const goal = useStore(s => s.active?.goal ?? null)
  const [openTodos, setOpenTodos] = useState(false)
  const [openGoal, setOpenGoal] = useState(false)
  const done = todos.filter(t => t.status === 'completed' || t.status === 'done').length
  const showGoal = goal != null && !GOAL_HIDDEN.has(goal.status)
  if (todos.length === 0 && !showGoal) return null
  return (
    <div className="statusbar">
      {showGoal && goal && (
        <button className="goal-line" onClick={() => setOpenGoal(true)}>
          <Icon n="target" /> {goal.title} · turn {goal.turns_used} of {goal.max_turns} · {goal.paused_reason ? `paused: ${goal.paused_reason}` : goal.status}
        </button>
      )}
      {openGoal && showGoal && goal && <GoalSheet goal={goal} onClose={() => setOpenGoal(false)} />}
      {todos.length > 0 && (
        <div className="todos">
          <button className="todos-head" onClick={() => setOpenTodos(v => !v)}>
            <Icon n="checklist" /> Tasks {done}/{todos.length} <span className="chev"><Chevron open={openTodos} /></span>
          </button>
          <Collapse open={openTodos}>
            <ul>
              {todos.map((t, i) => (
                <li key={t.id || i} className={`todo-${t.status}`}>
                  <Icon n={stepMark(t.status || '')} label={stepWord(t.status || '')} /> {t.content}
                </li>
              ))}
            </ul>
          </Collapse>
        </div>
      )}
    </div>
  )
}

const STARTERS = [
  ['empty.suggestion.calendar', 'calendar'],
  ['empty.suggestion.email', 'mail'],
  ['empty.suggestion.quiz', 'brain'],
  ['empty.suggestion.downloads', 'folder']
] as const

type Suggestion = { text: string; label: string; icon: IconName }

/** Up to four: what you asked lately, then a couple of your skills, then the defaults. */
function suggestions(skills: CommandEntry[] | null, defaults: Pick<Suggestion, 'text' | 'icon'>[]): Suggestion[] {
  const out: Suggestion[] = []
  const seen = new Set<string>()
  const add = (icon: IconName, text: string, label = text) => {
    if (out.length < 4 && !seen.has(text.toLowerCase())) {
      seen.add(text.toLowerCase())
      out.push({ text, label, icon })
    }
  }
  for (const p of recentPrompts().slice(0, 3)) add('clock', p, p.length > 70 ? p.slice(0, 68) + '…' : p)
  for (const c of (skills ?? []).filter(c => c.kind === 'skill').slice(0, 2)) add('terminal', `/${bare(c.name)} `, `/${bare(c.name)} · ${c.desc || 'skill'}`.slice(0, 70))
  for (const s of defaults) add(s.icon, s.text)
  return out
}

function Empty({ onPick }: { onPick: (t: string) => void }) {
  const { locale, t } = useLang()
  const profile = useStore(s => s.profile)
  const [wide, hidden] = useSidePanel()
  const docked = wide && !hidden
  const occluded = useStore(s => Boolean(s.screen || s.sheet || (!docked && s.drawer) || currentRequest(s)))
  const canvasOpen = useCanvas(s => s.open)
  const bgPaused = occluded || (!docked && canvasOpen)
  const catalog = useCommandCatalog()
  const picks = useMemo(() => suggestions(catalog, STARTERS.map(([key, icon]) => ({ text: t(key), icon }))), [catalog, profile, locale, t])
  // The bot can't think yet: a notice under the mark (which keeps its place: `.has-notice` adds the notice's height above
  // as well, so the centred column doesn't move), with the way to Add a provider. Asked once per bot (model-ready.ts).
  const noModel = useModelReady() === false
  return (
    <div className="empty-wrap">
      <div className={noModel ? 'empty has-notice' : 'empty'}>
        <div className="empty-mark">
          <EmptyBg paused={bgPaused} />
          <HermuxMark className="logo" label="Hermux" />
        </div>
        <div className="empty-title">Hermux</div>
        <div className="dim">{profile === 'default' ? t('empty.tagline') : t('empty.profile', { profile })}</div>
        {noModel && (
          <div className="empty-notice" role="group" aria-label="No model connected yet">
            <span>No model connected yet</span>
            <button className="btn primary" onClick={() => { haptic(); openSettingsOn('add') }}>
              Connect a model
            </button>
          </div>
        )}
        <div className="suggestions">
          {picks.map(s => (
            <button key={s.text} className="suggestion" dir="auto" onClick={() => onPick(s.text)}>
              <Icon n={s.icon} size={19} strokeWidth={1.8} />
              <span>{s.label}</span>
              <Icon n="arrowDown" size={16} className="suggestion-insert" />
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

const WINDOW = 40

/** The search bar under the header while searching inside the open chat. */
const FindBar = memo(function FindBar() {
  const find = useStore(s => s.find)
  if (!find) return null
  return <FindBarInner find={find} />
})

function FindBarInner({ find }: { find: { q: string; i: number } }) {
  const { t } = useLang()
  const items = useStore(s => s.active?.items)
  const key = useStore(s => s.active?.storedId)
  const [seen] = useState({ key })
  useEffect(() => {
    if (key !== seen.key) setState({ find: null })
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const close = useCallback(() => setState({ find: null }), [])
  useBackHandler(close, true)
  const n = items && find.q.trim() ? findMatches(items, find.q).length : 0
  const i = Math.min(find.i, Math.max(0, n - 1))
  const go = (d: number) => n > 0 && setState({ find: { ...find, i: (i + d + n) % n } })
  return (
    <div className="findbar" role="search">
      <input
        autoFocus
        value={find.q}
        placeholder={t('header.searchInChat')}
        onChange={e => setState({ find: { q: e.target.value, i: 0 } })}
        onKeyDown={e => {
          if (e.key === 'Enter') go(e.shiftKey ? 1 : -1)
        }}
      />
      <span className="find-count dim">{find.q.trim() ? (n ? `${n - i} / ${n}` : 'none') : ''}</span>
      <button className="icon-btn" aria-label={t('header.prevMatch')} disabled={!n} onClick={() => go(1)}>
        <Icon n="arrowUp" />
      </button>
      <button className="icon-btn" aria-label={t('header.nextMatch')} disabled={!n} onClick={() => go(-1)}>
        <Icon n="arrowDown" />
      </button>
      <button className="icon-btn" aria-label={t('header.closeSearch')} onClick={close}>
        <Icon n="close" />
      </button>
    </div>
  )
}

interface JumpCtl {
  get: () => boolean
  set: (next: boolean) => void
  sub: (fn: () => void) => () => void
}

/** Isolated jump-to-bottom button so toggling visibility on scroll never re-renders `Chat`. */
const JumpButton = memo(function JumpButton({
  ctl,
  btnRef,
  scrollVisible,
  scroller,
  onHover,
  onFocus,
  onHide,
  syncJumpBtn
}: {
  ctl: JumpCtl
  btnRef: RefObject<HTMLButtonElement | null>
  scrollVisible: RefObject<boolean>
  scroller: RefObject<HTMLDivElement | null>
  onHover: (hovering: boolean) => void
  onFocus: (focused: boolean) => void
  onHide: () => void
  syncJumpBtn: (visible: boolean) => void
}) {
  const show = useSyncExternalStore(ctl.sub, ctl.get)
  useLayoutEffect(() => {
    if (show) {
      syncJumpBtn(Boolean(scrollVisible.current))
      return
    }
    onHide()
  }, [show, onHide, scrollVisible, syncJumpBtn])
  if (!show) return null
  const vis = Boolean(scrollVisible.current)
  return (
    <button
      ref={btnRef}
      type="button"
      className={`jump${vis ? ' visible' : ''}`}
      aria-label="Scroll to the newest message"
      aria-hidden={vis ? undefined : true}
      tabIndex={vis ? undefined : -1}
      onPointerEnter={e => {
        if (e.pointerType === 'mouse') onHover(true)
      }}
      onPointerLeave={e => {
        if (e.pointerType === 'mouse') onHover(false)
      }}
      onFocus={() => onFocus(true)}
      onBlur={() => onFocus(false)}
      onClick={e => {
        e.currentTarget.blur()
        const el = scroller.current
        if (el) el.scrollTo({ top: el.scrollHeight, behavior: lessMotion() ? 'auto' : 'smooth' })
        onHide()
      }}
    >
      <Icon n="arrowDown" size={18} />
    </button>
  )
})

export const Chat = memo(function Chat({ onPick }: { onPick: (t: string) => void }) {
  const { t } = useLang()
  // While a chat opens, its last-seen items (chatcache.ts) stand in: read-only, no message actions.
  const kind = useStore(viewKind)
  const previewing = kind === 'preview'
  const items = useStore(shownItems)
  const itemsRef = useRef(items)
  itemsRef.current = items
  // Unchanged during pure streaming text/reasoning deltas (`deltaOnly: true`), bumped on every structural change.
  const itemsStructKey = useStore(s => {
    const k = viewKind(s)
    if (k === 'preview') return s.preview?.items ?? null
    if (!s.active) return null
    return `${s.active.storedId}:${s.active.structureRev ?? 0}`
  })
  const running = useStore(s => s.active?.running ?? false)
  const historyHasMore = useStore(s => s.active?.historyHasMore ?? false)
  const loadingEarlier = useStore(s => s.active?.loadingEarlier ?? false)
  const earlierError = useStore(s => s.active?.earlierError ?? null)
  const scrubMarks = useStore(s => s.active?.scrubMarks)
  const sessionKey = useStore(shownKey)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const jumpCtl = useMemo<JumpCtl>(() => {
    let show = false
    const subs = new Set<() => void>()
    return {
      get: () => show,
      set: (next: boolean) => {
        if (next === show) return
        show = next
        subs.forEach(fn => fn())
      },
      sub: (fn: () => void) => {
        subs.add(fn)
        return () => subs.delete(fn)
      }
    }
  }, [])
  // "New Messages" (visit.ts): the last-seen time is read once when the chat opens (before leaving it
  // marks anything) and the first newer message is found once, from the chat itself (not its cached preview).
  const visitRef = useRef<{ key: string | undefined; since: number | null; idx: number | null; applied: boolean }>({ key: undefined, since: null, idx: null, applied: false })
  const awayRef = useRef<{ at: number; back: number } | null>(null)
  const [, bumpBack] = useState(0)
  useEffect(
    () =>
      onBack(() => {
        const b = lastBack()
        if (!b || !b.chat || b.chat !== visitRef.current.key) return
        awayRef.current = { at: b.at, back: b.back }
        bumpBack(n => n + 1)
      }),
    []
  )
  if (visitRef.current.key !== sessionKey) {
    visitRef.current = { key: sessionKey, since: sessionKey ? lastVisit(sessionKey) : null, idx: null, applied: false }
    awayRef.current = null
  }
  if (visitRef.current.idx === null && sessionKey && items && items.length > 0 && !previewing) visitRef.current.idx = firstUnseen(items, visitRef.current.since)
  // Back in the app with this chat still open: messages that arrived while away get the divider (and the scroll),
  // replacing an older one. The backlog can land a moment after the return, so look again as items arrive, briefly.
  const awayAt = awayRef.current
  if (awayAt && items && !previewing) {
    const i = newWhileAway(items, awayAt.at, awayAt.back)
    if (i > 0) {
      visitRef.current = { key: sessionKey, since: awayAt.at, idx: i, applied: false }
      awayRef.current = null
    } else if (Date.now() > awayAt.back + 2 * BACK_GRACE_MS) awayRef.current = null
  }
  if (visitRef.current.idx !== null && visitRef.current.idx >= 0 && items && !previewing) {
    const target = items[visitRef.current.idx]
    if (!target || ((target.kind === 'user' || target.kind === 'assistant') && target.seen)) {
      visitRef.current.idx = -1
    }
  }
  const dividerIdx = visitRef.current.idx ?? -1
  // Long chats: only the last WINDOW items are drawn on open (each one parses markdown); scrolling near the top
  // draws the previous WINDOW, keeping what's on screen in place. The start index stays put while new items
  // arrive at the end, and shifts when older pages are prepended from Hermes.
  const count = items?.length ?? 0
  const [win, setWin] = useState({ key: sessionKey, start: Math.max(0, count - WINDOW) })
  const prevHeadRef = useRef<{ key: string | undefined; firstId: string | undefined; len: number }>({
    key: sessionKey,
    firstId: items?.[0]?.id,
    len: count
  })
  let start = win.start
  if (win.key !== sessionKey || win.start > count) {
    start = Math.max(0, count - WINDOW)
    setWin({ key: sessionKey, start })
  } else if (
    items &&
    prevHeadRef.current.key === sessionKey &&
    prevHeadRef.current.firstId &&
    items.length > prevHeadRef.current.len &&
    items[0]?.id !== prevHeadRef.current.firstId
  ) {
    const delta = items.findIndex(it => it.id === prevHeadRef.current.firstId)
    if (delta > 0) {
      if (visitRef.current.idx !== null && visitRef.current.idx >= 0) visitRef.current.idx += delta
      if (win.start > 0) {
        start = win.start + delta
        setWin({ key: sessionKey, start })
      }
    }
  }
  prevHeadRef.current = { key: sessionKey, firstId: items?.[0]?.id, len: count }
  const hasEarlierRow = start > 0 || (!previewing && historyHasMore)
  const firstOffset = hasEarlierRow ? 1 : 0
  // Runs of tool calls fold into one line; tapping it opens them (keyed by the run's first item id).
  const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(() => new Set())
  const folds = useMemo(() => foldMap(itemsRef.current ?? [], openRuns), [itemsStructKey, openRuns])
  // A finished turn's work folds into one line above its answer (turnfold.ts). The choice made by a tap is kept per
  // turn while this chat stays open. A turn that finishes on screen is first drawn as it was while it ran (`settling`);
  // before the screen is painted it folds only if all of its work is above what the reader sees (nothing visible
  // moves), else it stays as it was until the chat is next opened (`later`).
  const [turnOpen, setTurnOpen] = useState<{ key: string | undefined; open: ReadonlyMap<string, TurnChoice> }>(() => ({ key: sessionKey, open: new Map() }))
  const revealed = useRef(new Set<string>())
  const revealedRuns = useRef(new Set<string>())
  const interactedRuns = useRef(new Set<string>())
  let openTurns = turnOpen.open
  if (turnOpen.key !== sessionKey) {
    openTurns = new Map()
    setTurnOpen({ key: sessionKey, open: openTurns })
    revealed.current.clear()
    revealedRuns.current.clear()
    interactedRuns.current.clear()
  }
  const liveTurn = useRef<string | null>(null)
  useMemo(() => trackThought(itemsRef.current ?? []), [itemsStructKey])
  const works = useMemo(() => turnWorks(itemsRef.current ?? [], running), [itemsStructKey, running])
  const settling = !running && liveTurn.current && !openTurns.has(liveTurn.current) ? liveTurn.current : null
  const turnFolds = useMemo(() => turnFoldMap(works, openTurns, settling), [works, openTurns, settling])
  const setTurn = useCallback((key: string, open: TurnChoice) => {
    setTurnOpen(t => {
      const n = new Map(t.open)
      n.set(key, open)
      return { ...t, open: n }
    })
  }, [])
  /** Opened with a failed step: that step (its run opened too) is brought to the top of the view once drawn. */
  const showFailed = useRef(-1)
  const toggleTurn = useCallback((w: TurnWork, wasOpen: boolean) => {
    if (!wasOpen) {
      revealed.current.add(w.key)
      if (w.firstFailed >= 0) showFailed.current = w.firstFailed
    } else {
      revealed.current.delete(w.key)
      const cur = itemsRef.current
      if (cur) for (const k of w.members) {
        const id = cur[k]?.id ?? ''
        revealedRuns.current.delete(id)
        interactedRuns.current.delete(id)
      }
    }
    setTurn(w.key, !wasOpen)
  }, [setTurn])
  // A chat's sub-agents fold the same way: one line, opened by a tap (keyed by the group's first item id).
  const subFolds = useMemo(() => subFoldMap(itemsRef.current ?? []), [itemsStructKey])
  // A running group's members → its line's index, for the one thing that moves (agentmotion.ts liveStep).
  const runningGroupOf = useMemo(() => {
    const m = new Map<number, number>()
    for (const [i, f] of subFolds) if ('head' in f && f.head.running) for (const k of f.head.members) m.set(k, i)
    return m
  }, [subFolds])
  // While Hermux waits for the person nothing says "working": the step's shimmer, the group line's and the lanes stand
  // still, and only the text box's amber light shows the wait.
  const waiting = useStore(s => s.requests.length > 0)
  // The one thing that moves besides the text box's light (agentmotion.ts liveStep): the newest live item, a streaming
  // reply's orb or caret, a running tool card (or the folded run that holds it), a running group's line or lanes;
  // nothing while Hermux waits. Two repeating animations at most.
  const liveAt = useMemo(() => (waiting ? -1 : liveStep(itemsRef.current ?? [], i => runningGroupOf.get(i) ?? -1)), [itemsStructKey, runningGroupOf, waiting])
  // Vertical process rail linking contiguous thinking & tool steps and stopping cleanly before the reply.
  const railMap = useMemo(
    () => workRail(itemsRef.current ?? [], { turns: turnFolds, folds, subs: subFolds, waiting, breakAt: dividerIdx >= 0 ? dividerIdx : undefined }),
    [itemsStructKey, turnFolds, folds, subFolds, waiting, dividerIdx]
  )
  const [openSubs, setOpenSubs] = useState<ReadonlySet<string>>(() => new Set())
  const toggleSubs = useCallback((id: string) => {
    if (lockView()) return askUnlock('Unlock the phone to see this')
    setOpenSubs(s => {
      const n = new Set(s)
      if (!n.delete(id)) n.add(id)
      return n
    })
  }, [])
  // The chat whose items are drawn: while one chat opens without a preview, that is still the chat being left.
  const subChat = useStore(s => shownKey(s) ?? '')
  const changes = useMemo(() => turnChanges(itemsRef.current ?? [], running), [itemsStructKey, running])
  const actionIndices = useMemo(() => computeActionIndices(itemsRef.current ?? []), [itemsStructKey])
  const toggleRun = useCallback((id: string) => {
    interactedRuns.current.add(id)
    setOpenRuns(o => {
      const n = new Set(o)
      if (n.delete(id)) revealedRuns.current.delete(id)
      else {
        n.add(id)
        revealedRuns.current.add(id)
      }
      return n
    })
  }, [])
  // Sequential Crisp Cascade indices (0, 1, 2, ...) for user-opened Worked #s turns and tool runs, skipping hidden/folded rows.
  const { runCascade, turnCascade, finalReasoningCascade } = useMemo(() => {
    const runMap = new Map<number, number>()
    const turnMap = new Map<number, number>()
    const finalMap = new Map<number, number>()
    const list = itemsRef.current
    if (!list) return { runCascade: runMap, turnCascade: turnMap, finalReasoningCascade: finalMap }
    for (const [startIdx, f] of folds) {
      if (!('head' in f) || !f.open) continue
      const runId = list[startIdx]?.id
      if (!runId || !revealedRuns.current.has(runId)) continue
      let idx = 0
      for (let k = f.head.start; k < f.head.end; k++) {
        if (k < start) continue
        if (f.head.running && k === f.head.end - 1) continue
        if (turnFolds.hidden.has(k)) continue
        runMap.set(k, idx++)
      }
    }
    for (const [, entry] of turnFolds.heads) {
      if (!entry.open || !revealed.current.has(entry.work.key)) continue
      let idx = 0
      for (const k of entry.work.members) {
        if (k < start) continue
        const sub = subFolds.get(k)
        if (sub && !('head' in sub)) continue
        const f = folds.get(k)
        if (f && !('head' in f)) continue
        if (!f && runMap.has(k)) continue
        turnMap.set(k, idx++)
      }
      const fin = entry.work.final
      const finItem = list[fin]
      if (fin >= start && finItem?.kind === 'assistant' && finItem.reasoning.trim()) {
        finalMap.set(fin, idx++)
      }
    }
    return { runCascade: runMap, turnCascade: turnMap, finalReasoningCascade: finalMap }
  }, [itemsStructKey, start, turnFolds, folds, subFolds])
  /** A search hit inside a folded run: open the run first (its first item id), true if that was needed. */
  const unfold = (idx: number): boolean => {
    // A finished turn's fold first (the whole turn opens), then a run inside it.
    const w = turnFolds.hidden.has(idx) ? turnFolds.byIndex.get(idx) : undefined
    if (w) {
      setTurn(w.key, true)
      return true
    }
    const f = folds.get(idx)
    if (!f || !f.hidden || !items) return false
    for (let k = idx; k >= 0; k--) {
      const h = folds.get(k)
      if (h && 'head' in h) {
        toggleRun(items[k].id)
        return true
      }
    }
    return false
  }
  // Message search: scroll to the hit (fetching earlier pages up to MAX_JUMP_PAGES and drawing earlier turns if above the window) and flash it.
  const jump = useStore(s => s.jump)
  const topSentinel = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ node: Element; top: number; firstId: string | undefined; start: number } | null>(null)
  const fetchingEarlier = useRef(false)
  const fetchEarlierSeq = useRef(0)
  const itemsFirstId = items?.[0]?.id
  const anchorNode = useCallback((el: HTMLElement | null): Element | null => {
    if (!el) return null
    const viewTop = el.scrollTop + barInsets().top
    let fallback: Element | null = null
    for (let i = firstOffset; i < el.children.length; i++) {
      const child = el.children[i] as HTMLElement
      if (child.classList.contains('folded') || child.classList.contains('chat-earlier') || child.classList.contains('pull-hint')) continue
      if (!fallback) fallback = child
      const h = child.offsetHeight
      if (h > 0 && child.offsetTop + h > viewTop) return child
    }
    return fallback ?? el.children[firstOffset] ?? null
  }, [firstOffset])
  const loadEarlier = useCallback(async () => {
    if (fetchingEarlier.current) return
    const el = scroller.current
    const first = anchorNode(el)
    const seq = ++fetchEarlierSeq.current
    fetchingEarlier.current = true
    if (first && !anchor.current) {
      stick.current = false
      anchor.current = { node: first, top: first.getBoundingClientRect().top, firstId: itemsFirstId, start }
    }
    try {
      const loaded = await loadEarlierMessages()
      if (!loaded || getState().active?.items[0]?.id === itemsFirstId) anchor.current = null
    } finally {
      if (fetchEarlierSeq.current === seq) fetchingEarlier.current = false
    }
  }, [anchorNode, itemsFirstId, start])
  const scrubPendingRef = useRef(false)
  const triggerEarlier = useCallback(() => {
    const el = scroller.current
    const s = topSentinel.current
    if (!el || !s || anchor.current || fetchingEarlier.current || scrubPendingRef.current) return
    if (start > 0) {
      const first = anchorNode(el) ?? s.nextElementSibling
      if (!first) return
      anchor.current = { node: first, top: first.getBoundingClientRect().top, firstId: itemsFirstId, start }
      setWin(w => ({ ...w, start: Math.max(0, w.start - WINDOW) }))
      return
    }
    if (previewing || !historyHasMore || loadingEarlier || earlierError || jump) return
    void loadEarlier()
  }, [anchorNode, start, itemsFirstId, previewing, historyHasMore, loadingEarlier, earlierError, jump, loadEarlier])
  useEffect(() => {
    const el = scroller.current
    const s = topSentinel.current
    if (!el || !s || !hasEarlierRow || scrubPendingRef.current) return
    if (start === 0 && (previewing || !historyHasMore || loadingEarlier || earlierError || jump)) return
    const io = new IntersectionObserver(
      es => {
        if (!es.some(e => e.isIntersecting)) return
        // Don't expand or fetch older pages on initial open while sitting at the bottom of a scrollable chat.
        if (stick.current && el.scrollHeight > el.clientHeight + 80) return
        triggerEarlier()
      },
      { root: el, rootMargin: '800px 0px 0px 0px' }
    )
    io.observe(s)
    return () => io.disconnect()
  }, [hasEarlierRow, start, sessionKey, itemsFirstId, previewing, historyHasMore, loadingEarlier, earlierError, jump, triggerEarlier])
  const jumpPages = useRef<{ jump: typeof jump; count: number }>({ jump: null, count: 0 })
  useEffect(() => {
    const el = scroller.current
    if (!jump || !items || !el || previewing || jump.storedId !== sessionKey) return
    if (jumpPages.current.jump !== jump) jumpPages.current = { jump, count: 0 }
    if (!hasExactHit(items, jump.terms, jump.snippet) && historyHasMore && jumpPages.current.count < MAX_JUMP_PAGES) {
      if (!loadingEarlier) {
        jumpPages.current.count++
        void loadEarlierMessages().then(loaded => {
          if (!loaded && getState().jump === jump) {
            jumpPages.current.count = MAX_JUMP_PAGES
            setState({ jump: { ...jump } })
          }
        })
      }
      return
    }
    const idx = findHit(items, jump.terms, jump.snippet)
    if (idx < 0) {
      setState({ jump: null })
      toast('Opened the chat; the exact message wasn’t found', 'info')
      return
    }
    if (idx < start) {
      setWin({ key: sessionKey, start: Math.max(0, idx - 3) })
      return // runs again once it is drawn
    }
    if (unfold(idx)) return // runs again once it is drawn
    setState({ jump: null })
    const node = el.children[firstOffset + idx - start]
    if (!node) return
    stick.current = false
    node.scrollIntoView({ block: 'center' })
    flashClass(node as HTMLElement, 'hit-flash', 2500)
    const unmark = highlightWords(node, jump.terms)
    setTimeout(unmark, 6000)
  }, [jump, items, sessionKey, start, folds, turnFolds, previewing, historyHasMore, loadingEarlier, firstOffset]) // eslint-disable-line react-hooks/exhaustive-deps

  // In-chat search: mark every hit in the drawn messages, centre the current message (drawing earlier turns first if
  // it is above the window) and bring its first hit into view. Scrolls only when the query or the chosen match changes.
  const find = useStore(s => s.find)
  const lastNav = useRef('')
  useEffect(() => {
    const el = scroller.current
    if (!find || !items || !el || !find.q.trim()) {
      lastNav.current = ''
      return
    }
    const hits = findMatches(items, find.q)
    const idx = hits[Math.min(find.i, hits.length - 1)]
    if (idx === undefined) return
    if (idx < start) {
      setWin({ key: sessionKey, start: Math.max(0, idx - 3) })
      return // runs again once it is drawn
    }
    if (unfold(idx)) return // runs again once it is drawn
    const node = el.children[firstOffset + idx - start]
    if (!node) return
    const term = find.q.trim().toLowerCase()
    const unmarkAll = highlightWords(el, [term], 'hm-find')
    const unmarkCur = highlightWords(node, [term], 'hm-hit')
    const key = `${sessionKey}|${term}|${find.i}`
    if (lastNav.current !== key) {
      lastNav.current = key
      stick.current = false
      const r = firstRange(node, term)
      const box = (r ? r.getBoundingClientRect() : node.getBoundingClientRect())
      const view = el.getBoundingClientRect()
      const bars = barInsets() // the list reaches under the glass bars: centre in the part between them
      el.scrollTop += box.top - (view.top + bars.top) - (view.height - bars.top - bars.bottom) / 2 + box.height / 2
    }
    return () => {
      unmarkAll()
      unmarkCur()
    }
  }, [find, items, sessionKey, start, folds, turnFolds, firstOffset]) // eslint-disable-line react-hooks/exhaustive-deps

  const rail = useRef<HTMLDivElement>(null)
  const jumpBtn = useRef<HTMLButtonElement>(null)
  const scrollFadeTimer = useRef(0)
  const scrollVisible = useRef(false)
  const hoveringRail = useRef(false)
  const hoveringEdge = useRef(false)
  const hoveringJump = useRef(false)
  const focusedJump = useRef(false)
  const silentScrollTop = useRef<number | null>(null)
  const syncJumpBtn = useCallback((visible: boolean) => {
    const btn = jumpBtn.current
    if (!btn) return
    btn.classList.toggle('visible', visible)
    if (visible) {
      btn.removeAttribute('aria-hidden')
      btn.removeAttribute('tabindex')
    } else {
      btn.setAttribute('aria-hidden', 'true')
      btn.setAttribute('tabindex', '-1')
    }
  }, [])
  const setScrollSilent = (el: HTMLElement, next: number) => {
    const before = el.scrollTop
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    const target = Math.max(0, Math.min(next, maxScroll))
    if (Math.abs(target - before) <= 0.5) return
    silentScrollTop.current = target
    el.scrollTop = target
  }
  const hideScroll = useCallback(() => {
    scrollFadeTimer.current = 0
    if ((hoveringRail.current || hoveringEdge.current || hoveringJump.current || focusedJump.current) && (scrollVisible.current || rail.current?.classList.contains('visible'))) return
    if (rail.current?.classList.contains('active')) return
    scrollVisible.current = false
    scroller.current?.classList.remove('scrolling')
    rail.current?.classList.remove('visible')
    syncJumpBtn(false)
  }, [])
  const scheduleHideScroll = useCallback(() => {
    if ((scrollVisible.current || rail.current?.classList.contains('visible')) && !scrollFadeTimer.current && !hoveringRail.current && !hoveringEdge.current && !hoveringJump.current && !focusedJump.current) {
      scrollFadeTimer.current = window.setTimeout(hideScroll, SCROLL_FADE_MS)
    }
  }, [hideScroll])
  const wakeScroll = useCallback(() => {
    if (!scrollVisible.current) {
      scrollVisible.current = true
      scroller.current?.classList.add('scrolling')
      rail.current?.classList.add('visible')
      syncJumpBtn(true)
    }
    clearTimeout(scrollFadeTimer.current)
    scrollFadeTimer.current = window.setTimeout(hideScroll, SCROLL_FADE_MS)
  }, [hideScroll])
  const clearScrollVisible = useCallback(() => {
    clearTimeout(scrollFadeTimer.current)
    scrollFadeTimer.current = 0
    scrollVisible.current = false
    hoveringRail.current = false
    hoveringEdge.current = false
    hoveringJump.current = false
    focusedJump.current = false
    silentScrollTop.current = null
    scroller.current?.classList.remove('scrolling')
    rail.current?.classList.remove('visible')
    syncJumpBtn(false)
  }, [])
  const onRailHover = useCallback((hovering: boolean) => {
    hoveringRail.current = hovering
    if (hovering) {
      clearTimeout(scrollFadeTimer.current)
      scrollFadeTimer.current = 0
      rail.current?.classList.add('visible')
    } else {
      scheduleHideScroll()
    }
  }, [scheduleHideScroll])
  const onEdgeHover = (hovering: boolean) => {
    hoveringEdge.current = hovering
    if (hovering) {
      clearTimeout(scrollFadeTimer.current)
      scrollFadeTimer.current = 0
      rail.current?.classList.add('visible')
    } else {
      scheduleHideScroll()
    }
  }
  const onJumpHover = useCallback((hovering: boolean) => {
    hoveringJump.current = hovering
    if (!hovering) scheduleHideScroll()
  }, [scheduleHideScroll])
  const onJumpFocus = useCallback((focused: boolean) => {
    focusedJump.current = focused
    if (!focused) scheduleHideScroll()
  }, [scheduleHideScroll])
  const onJumpHide = useCallback(() => {
    hoveringJump.current = false
    focusedJump.current = false
    scheduleHideScroll()
  }, [scheduleHideScroll])
  useEffect(() => () => clearTimeout(scrollFadeTimer.current), [])

  useLayoutEffect(() => {
    const el = scroller.current
    const a = anchor.current
    if (!a) return
    if (start === a.start && itemsFirstId === a.firstId) return
    anchor.current = null
    // Keep the message that was first where it was (the browser's own scroll anchoring may already have).
    if (el && a.node.isConnected) {
      stick.current = false
      setScrollSilent(el, el.scrollTop + a.node.getBoundingClientRect().top - a.top)
    }
  }, [start, items, itemsFirstId])

  useLayoutEffect(() => {
    anchor.current = null
    fetchingEarlier.current = false
    fetchEarlierSeq.current++
    stick.current = true
    clearScrollVisible()
  }, [sessionKey])

  // The turn that runs on screen; once it finishes it is drawn as it was (`settling`), and here, before the screen is
  // painted, it either folds (all its work is above what the reader sees, so nothing visible moves: the answer keeps
  // its place) or waits for the next opening of the chat.
  const foldAnchor = useRef<{ node: Element | null; top: number } | null>(null)
  /** The turn that just folded on screen: its line arrives softly (agent-motion.css). */
  const arrived = useRef<string | null>(null)
  useLayoutEffect(() => {
    liveTurn.current = null
  }, [sessionKey])
  useLayoutEffect(() => {
    if (running) {
      let key: string | null = null
      for (let k = (items?.length ?? 0) - 1; k >= 0 && !key; k--) if (items![k].kind === 'user') key = items![k].id
      liveTurn.current = key
      return
    }
    const key = liveTurn.current
    const el = scroller.current
    if (!key || !el) return
    liveTurn.current = null
    // The turn finished on screen: one light tick on the phone, when it ended with an answer (agentmotion.ts).
    if (turnTick({ wasRunning: true, running, sameChat: true, visible: document.visibilityState === 'visible', locked: lockView(), last: items?.[items.length - 1] })) haptic()
    const w = works.find(x => x.key === key)
    if (!w) return
    const at = (k: number) => (k >= start ? el.children[firstOffset + k - start] : undefined)
    // The lowest of its work that takes room (a run's folded calls are placeholders that take none).
    let last: Element | undefined
    for (let j = w.members.length - 1; j >= 0 && !last; j--) {
      const node = at(w.members[j])
      if (node && node.getClientRects().length) last = node
    }
    const viewTop = el.getBoundingClientRect().top + barInsets().top
    if (last && last.getBoundingClientRect().bottom > viewTop) {
      setTurn(key, 'later')
      return
    }
    const fin = at(w.final)
    const text = fin?.querySelector(':scope > .md') ?? fin
    foldAnchor.current = text && !stick.current ? { node: text, top: text.getBoundingClientRect().top } : { node: null, top: 0 }
    arrived.current = key
    setTurn(key, false)
  }, [running, itemsStructKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = scroller.current
    const a = foldAnchor.current
    foldAnchor.current = null
    if (!el || !a) return
    if (a.node?.isConnected) setScrollSilent(el, el.scrollTop + a.node.getBoundingClientRect().top - a.top)
    else if (stick.current) setScrollSilent(el, el.scrollHeight) // a reader at the end stays at the end
  }, [turnFolds])
  // A turn opened with a failed step: open the run that holds it, then bring the step to the top of the view.
  useLayoutEffect(() => {
    const k = showFailed.current
    const el = scroller.current
    if (k < 0 || !el || !items) return
    const f = folds.get(k)
    if (f?.hidden) {
      for (let j = k; j >= 0; j--) {
        const h = folds.get(j)
        if (h && 'head' in h) {
          if (!h.open) toggleRun(items[j].id)
          return // runs again once it is drawn
        }
      }
    }
    showFailed.current = -1
    const node = k >= start ? el.children[firstOffset + k - start] : undefined
    if (!node) return
    stick.current = false
    el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - barInsets().top - 8
  }, [turnFolds, folds]) // eslint-disable-line react-hooks/exhaustive-deps

  const markTopsRef = useRef<{ sh: number; start: number; first: number; marks: readonly { idx: number | null; text: string }[]; tops: number[] } | null>(null)
  const lastCurMarkRef = useRef(-1)
  const pinRaf = useRef(0)

  // A bar grew or shrank (the status bar appeared, a banner left): a reader at the end stays at the end.
  useEffect(
    () =>
      onBarInsets(() => {
        markTopsRef.current = null
        const el = scroller.current
        if (el && stick.current) setScrollSilent(el, el.scrollHeight)
      }),
    []
  )

  // Streaming text/reasoning deltas bypass `store.ts` via `stream-tail.ts` so `Chat` never re-renders per token.
  // Keep readers at the end pinned with a single rAF-batched scroll update.
  useEffect(() => {
    const pin = () => {
      pinRaf.current = 0
      markTopsRef.current = null
      const el = scroller.current
      if (!el || !stick.current) return
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
      if (Math.abs(maxScroll - el.scrollTop) > 0.5) {
        silentScrollTop.current = maxScroll
        el.scrollTop = maxScroll
      }
    }
    const off = onStreamTailChange(() => {
      markTopsRef.current = null
      if (!stick.current) return
      if (!pinRaf.current) pinRaf.current = requestAnimationFrame(pin)
    })
    return () => {
      off()
      if (pinRaf.current) {
        cancelAnimationFrame(pinRaf.current)
        pinRaf.current = 0
      }
    }
  }, [])

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const sh = el.scrollHeight
    const ch = el.clientHeight
    const st = el.scrollTop
    if (stick.current) {
      const maxScroll = Math.max(0, sh - ch)
      if (Math.abs(maxScroll - st) > 0.5) {
        silentScrollTop.current = maxScroll
        el.scrollTop = maxScroll
      }
      jumpCtl.set(false)
      return
    }
    // Content can shrink under the button (edit/retry drop turns) without a scroll event.
    const near = sh - st - ch < 80
    stick.current = near
    jumpCtl.set(!near)
  }, [items, jumpCtl])

  // Open with the divider near the top instead of at the end (when it is above the last screenful). A search jump or
  // an in-chat search that is waiting wins; so does the user's own scrolling (this runs once per opened chat).
  useLayoutEffect(() => {
    const el = scroller.current
    const v = visitRef.current
    if (!el || !items || v.applied || previewing || v.idx === null) return
    if (dividerIdx < 0 || getState().jump || getState().find?.q.trim()) {
      v.applied = true
      return
    }
    if (dividerIdx < start) {
      setWin({ key: sessionKey, start: Math.max(0, dividerIdx - 3) })
      return // runs again once it is drawn
    }
    const mark = el.querySelector('.visit-divider')
    if (!mark) return
    v.applied = true
    const top = mark.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
    if (top >= el.scrollHeight - el.clientHeight) return // already within the last screenful: stay at the end
    stick.current = false
    setScrollSilent(el, top - 8 - barInsets().top)
    jumpCtl.set(true)
  }, [items, dividerIdx, start, sessionKey, previewing]) // eslint-disable-line react-hooks/exhaustive-deps

  // Scrubber (components/Scrubber.tsx): spans all user messages in the chat (unloaded earlier pages + loaded tail);
  // lifting the finger on an unloaded message loads that part of the chat first, then jumps and flashes it.
  type ScrubTarget = { idx: number } | { rowId: number; fromEnd?: number; text: string; settled?: boolean }
  const marks = useMemo(
    () => mergeScrubMarks(scrubMarks, itemsRef.current ?? [], historyHasMore && !previewing),
    [scrubMarks, itemsStructKey, historyHasMore, previewing]
  )
  const marksRef = useRef(marks)
  marksRef.current = marks
  const railPos = useRef(0)
  const [tall, setTall] = useState(false)
  const tallRef = useRef(false)
  const [scrubTo, setScrubTo] = useState<ScrubTarget | null>(null)
  scrubPendingRef.current = scrubTo !== null
  const scrubSeqRef = useRef(0)
  const findOpen = useStore(s => Boolean(s.find))
  const startRef = useRef(start)
  startRef.current = start
  const historyHasMoreRef = useRef(historyHasMore && !previewing)
  historyHasMoreRef.current = historyHasMore && !previewing
  const firstOffsetRef = useRef(firstOffset)
  firstOffsetRef.current = firstOffset
  const runningRef = useRef(running)
  runningRef.current = running
  const topRaf = useRef(0)
  /** Where the screen is between your messages (moves the rail's thumb), and whether the chat is scrollable enough for the rail. */
  const trackTop = useCallback(() => {
    if (topRaf.current) {
      cancelAnimationFrame(topRaf.current)
      topRaf.current = 0
    }
    if (scrubPendingRef.current) return
    const el = scroller.current
    if (!el) return
    const sh = el.scrollHeight
    const ch = el.clientHeight
    const nextTall = startRef.current > 0 || historyHasMoreRef.current || sh > ch + SCRUB_OVERFLOW_PX
    if (nextTall !== tallRef.current) {
      tallRef.current = nextTall
      setTall(nextTall)
    }
    const ms = marksRef.current
    if (ms.length < SCRUB_MIN) return
    let pos: number
    if (stick.current && runningRef.current) {
      pos = ms.length - 1
    } else {
      const bars = barInsets() // what scrolls between the glass bars
      // Each mark's top in the list's content (`.chat` is the children's offsetParent); marks above the drawn window
      // or in unloaded earlier pages share the top of the list (0). Cached across scroll frames while layout is steady.
      const first = firstOffsetRef.current
      const curStart = startRef.current
      let cached = markTopsRef.current
      if (!cached || cached.sh !== sh || cached.start !== curStart || cached.first !== first || cached.marks !== ms) {
        const tops = ms.map(m => {
          const node = m.idx !== null && m.idx >= curStart ? (el.children[first + m.idx - curStart] as HTMLElement | undefined) : undefined
          return node ? node.offsetTop : 0
        })
        cached = { sh, start: curStart, first, marks: ms, tops }
        markTopsRef.current = cached
      }
      pos = railPosition(cached.tops, readLine(el.scrollTop + bars.top, ch - bars.top - bars.bottom, sh - bars.bottom))
    }
    railPos.current = pos
    paintRail(rail.current, pos, ms.length)
    const cur = Math.min(ms.length - 1, Math.max(0, Math.floor(pos + 1e-6)))
    if (cur !== lastCurMarkRef.current) {
      lastCurMarkRef.current = cur
      const railEl = rail.current
      if (railEl) {
        railEl.setAttribute('aria-valuenow', String(cur + 1))
        const txt = ms[cur]?.text
        if (txt !== undefined) railEl.setAttribute('aria-valuetext', txt)
      }
    }
  }, [])
  useLayoutEffect(() => {
    markTopsRef.current = null
    if (!topRaf.current) topRaf.current = requestAnimationFrame(trackTop)
  }, [items, running, marks, start, firstOffset, historyHasMore, previewing, folds, turnFolds, trackTop])
  useEffect(() => () => cancelAnimationFrame(topRaf.current), [])
  useEffect(() => {
    scrubSeqRef.current++
    scrubPendingRef.current = false
    markTopsRef.current = null
    lastCurMarkRef.current = -1
    if (pinRaf.current) {
      cancelAnimationFrame(pinRaf.current)
      pinRaf.current = 0
    }
    setScrubTo(null)
  }, [sessionKey])
  const pickMark = useCallback((k: number) => {
    const m = marksRef.current[k]
    if (!m) return
    const seq = ++scrubSeqRef.current
    anchor.current = null
    stick.current = false
    railPos.current = k
    lastCurMarkRef.current = k
    paintRail(rail.current, k, marksRef.current.length)
    const railEl = rail.current
    if (railEl) {
      railEl.setAttribute('aria-valuenow', String(k + 1))
      if (m.text !== undefined) railEl.setAttribute('aria-valuetext', m.text)
    }
    if (m.idx !== null) {
      scrubPendingRef.current = true
      setScrubTo({ idx: m.idx })
      return
    }
    if (m.rowId == null) return
    scrubPendingRef.current = true
    setScrubTo({ rowId: m.rowId, fromEnd: m.fromEnd, text: m.text })
    wakeScroll()
    void loadEarlierToMark(m.rowId, m.fromEnd).then(ok => {
      if (scrubSeqRef.current !== seq) return
      if (!ok) {
        scrubPendingRef.current = false
        setScrubTo(null)
        trackTop()
        return
      }
      setScrubTo(prev => (prev && 'rowId' in prev && prev.rowId === m.rowId ? { ...prev, settled: true } : prev))
    })
  }, [wakeScroll, trackTop])
  // Same steps as the search jump: wait for unloaded earlier pages when needed, draw earlier turns if above the window, then scroll and flash.
  useEffect(() => {
    const el = scroller.current
    if (!scrubTo || !items || !el) return
    let targetIdx = -1
    if ('idx' in scrubTo) {
      targetIdx = scrubTo.idx
    } else {
      targetIdx = items.findIndex(it => it.kind === 'user' && it.rowId === scrubTo.rowId)
      if (targetIdx < 0) {
        if (!scrubTo.settled && (historyHasMore || loadingEarlier)) return // wait until loadEarlierToMark lands
        let best = -1
        let bestDiff = Infinity
        items.forEach((it, i) => {
          if (it.kind !== 'user') return
          if (it.rowId != null) {
            const d = Math.abs(it.rowId - scrubTo.rowId)
            if (d < bestDiff) {
              bestDiff = d
              best = i
            }
          } else if (best < 0 && it.text.replace(/\s+/g, ' ').trim() === scrubTo.text) {
            best = i
          }
        })
        targetIdx = best
      }
    }
    if (targetIdx < 0 || targetIdx >= items.length) {
      scrubPendingRef.current = false
      setScrubTo(null)
      trackTop()
      return
    }
    if (targetIdx < start) {
      setWin({ key: sessionKey, start: Math.max(0, targetIdx - 3) })
      return // runs again once it is drawn
    }
    if (unfold(targetIdx)) return // runs again once it is drawn
    scrubPendingRef.current = false
    setScrubTo(null)
    const node = el.children[firstOffset + targetIdx - start]
    if (!node) return
    stick.current = false
    el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - barInsets().top - 8
    flashClass(node as HTMLElement, 'scrub-flash', 2200)
    trackTop()
  }, [scrubTo, items, sessionKey, start, folds, turnFolds, firstOffset, historyHasMore, loadingEarlier]) // eslint-disable-line react-hooks/exhaustive-deps

  const opening = useStore(s => s.opening)
  const conn = useStore(s => s.conn)
  const openingActive = useStore(s => s.active?.storedId)
  const openingTitle = useStore(s => s.sessions.find(x => x.id === s.opening)?.title || '')
  // The pull-up gesture lives on the list element, which is a different element in the skeleton / empty / list states.
  const hasList = Boolean(items && items.length)
  const railShown = Boolean(kind !== 'loading' && hasList && marks.length >= SCRUB_MIN && tall && !findOpen && !previewing)
  useLayoutEffect(() => {
    if (!railShown) {
      hoveringRail.current = false
      hoveringEdge.current = false
    }
    if (!scrollVisible.current) return
    scroller.current?.classList.add('scrolling')
    if (railShown) rail.current?.classList.add('visible')
  }, [railShown])
  const chatWrap = useRef<HTMLDivElement>(null)
  const wrapRight = useRef<number | null>(null)
  useEffect(() => {
    const el = scroller.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      markTopsRef.current = null
      if (!topRaf.current) topRaf.current = requestAnimationFrame(trackTop)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [hasList, kind, opening, openingActive]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = chatWrap.current
    if (!el) return
    const sync = () => {
      wrapRight.current = el.getBoundingClientRect().right
    }
    sync()
    window.addEventListener('resize', sync)
    if (typeof ResizeObserver === 'undefined') return () => window.removeEventListener('resize', sync)
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => {
      window.removeEventListener('resize', sync)
      ro.disconnect()
    }
  }, [hasList, kind, opening, openingActive])
  useEffect(() => {
    const el = scroller.current
    if (!el) return undefined
    const offBtw = installPullToBtw(el)
    const offTop = installOverscrollBounce(el, { kind: 'css-var', el }, {
      edges: 'top',
      extraSkip: '.scrubber,.html-viewer,.inline-frame,input,textarea,select,[contenteditable],[role=dialog],.hm-openui,pre,table,.katex-display,.mermaid,.diagram,.tts-player',
      canStart: () => {
        const s = getState()
        return !(s.drawer || s.screen || s.sheet || btwOpen() || lockView() || el.classList.contains('pulling'))
      }
    })
    return () => {
      offBtw()
      offTop()
    }
  }, [hasList, kind, opening, openingActive])
  if (kind === 'loading')
    return (
      <div className="chat chat-skeleton" role="status" aria-label="Opening your chat">
        <div className="skeleton-label dim">
          <Spinner small /> {conn === 'open' ? plainTitle(openingTitle) || 'Opening your chat…' : 'Connecting to Hermux…'}
        </div>
        {/* The rough shape of a conversation while it loads, instead of a lone spinner. */}
        {[['user', 46], ['assistant', 88, 72, 54], ['user', 30], ['assistant', 80, 64]].map(([who, ...ws], i) => (
          <div key={i} className={`skeleton-msg ${who}`} style={who === 'user' ? { width: `${(ws as number[])[0] + 20}%` } : undefined} aria-hidden="true">
            {(ws as number[]).map((w, j) => (
              <span key={j} style={{ width: `${w}%`, animationDelay: `${(i * 3 + j) * 0.08}s` }} />
            ))}
          </div>
        ))}
      </div>
    )
  if (!items || items.length === 0) return <Empty onPick={onPick} />
  /** One item as it draws outside a closed turn fold (inside an open one too: exactly what it showed before). */
  const drawItem = (it: ChatItem, g: number, mark: ReactNode, revealIdx?: number, insideTurn = false): ReactNode => {
    const runIdx = runCascade.get(g)
    const f = folds.get(g)
    const isRunMember = !f && runIdx !== undefined
    const outerIdx = isRunMember ? runIdx : revealIdx
    const revealCls = outerIdx !== undefined ? (isRunMember ? 'cascade-sub' : 'turn-reveal') : ''
    const railRevealCls = (hasRail: boolean): string => (revealCls ? ` ${revealCls}${hasRail ? ' rail-reveal' : ''}` : '')
    const outerStyle = outerIdx !== undefined ? cascade(outerIdx) : undefined
    const r = railMap.get(g)
    const join = !insideTurn && Boolean(r?.joinTop)
    const pad = !insideTurn && Boolean(r?.padBottom)
    const wrapRail = `${join ? ' rail-join' : ''}${pad ? ' rail-pad' : ''}`
    const sub = subFolds.get(g)
    if (sub) {
      if (!('head' in sub)) return <div key={it.id} className="folded" />
      const open = openSubs.has(it.id)
      return (
        <div key={it.id} className={`tool-run-wrap${railRevealCls(Boolean(r?.item))}${wrapRail}`} style={outerStyle}>
          {mark}
          <SubGroupHead
            id={it.id}
            {...groupProps(sub.head)}
            shimmer={g === liveAt && !open}
            open={open}
            onToggle={toggleSubs}
            rail={r?.item}
            railActive={Boolean(r?.active)}
            railDown={Boolean(r?.activeDown)}
            railWait={Boolean(r?.wait)}
            railCascade={outerIdx}
          />
          {open && <SubGroupRows chat={subChat} keys={sub.head.keys} items={sub.head.members.map(m => items[m] as SubItem)} still={g !== liveAt} />}
        </div>
      )
    }
    const card = changes.get(g)
    const finalReasoningIdx = finalReasoningCascade.get(g)
    const directItem = !f && !card && outerIdx === undefined && !mark
    const view = (
      <ItemView
        key={it.id}
        item={it}
        actions={!previewing && actionIndices.has(g)}
        busy={running || previewing}
        quiet={turnFolds.quiet.has(g)}
        live={g === liveAt}
        rail={r?.item}
        railActive={Boolean(r?.active)}
        railDown={Boolean(r?.activeDown)}
        railWait={Boolean(r?.wait)}
        railCascade={outerIdx}
        reasoningReveal={finalReasoningIdx}
        joinTop={directItem && join}
        padBottom={directItem && pad}
      />
    )
    if (!f) {
      const hasItemRail = Boolean(r?.item)
      if (card) return <div key={it.id} className={`turn-end${railRevealCls(hasItemRail)}${wrapRail}`} style={outerStyle}>{mark}{view}<TurnChangesCard changes={card} /></div>
      if (outerIdx !== undefined) return <div key={it.id} className={`${revealCls}${hasItemRail ? ' rail-reveal' : ''}${wrapRail}`} style={outerStyle}>{mark}{view}</div>
      return mark ? <div key={it.id} className={`visit-wrap${wrapRail}`}>{mark}{view}</div> : view
    }
    if (!('head' in f)) return <div key={it.id} className={card ? 'turn-end' : 'folded'}>{mark}{card && <TurnChangesCard changes={card} />}</div>
    const runHeadReveal = f.open && revealedRuns.current.has(it.id)
    const runHeadRail = f.open ? r?.runHead : r?.item
    const runHeadCascade = runHeadReveal || interactedRuns.current.has(it.id) ? undefined : outerIdx
    const runHeadItem = !f.hidden ? (
      <ItemView
        item={it}
        actions={false}
        busy={running || previewing}
        live={g === liveAt}
        rail={r?.item}
        railActive={Boolean(r?.active)}
        railDown={Boolean(r?.activeDown)}
        railWait={Boolean(r?.wait)}
        railCascade={runIdx}
      />
    ) : null
    return (
      <div key={it.id} className={`tool-run-wrap${railRevealCls(Boolean(runHeadRail))}${wrapRail}`} style={outerStyle}>
        {mark}
        <ToolRunHead
          id={it.id}
          run={f.head}
          open={f.open}
          onToggle={toggleRun}
          live={f.head.running && liveAt >= f.head.start && liveAt < f.head.end && Boolean(folds.get(liveAt)?.hidden)}
          rail={runHeadRail}
          railActive={Boolean(f.open ? r?.runActive : r?.active)}
          railDown={Boolean(f.open ? r?.runActiveDown : r?.activeDown)}
          railWait={Boolean(r?.wait)}
          railCascade={runHeadCascade}
          railHeadReveal={runHeadReveal}
        />
        {runHeadItem && (runIdx !== undefined ? <div className={`cascade-sub${r?.item ? ' rail-reveal' : ''}`} style={cascade(runIdx)}>{runHeadItem}</div> : runHeadItem)}
        {card && <TurnChangesCard changes={card} />}
      </div>
    )
  }

  return (
    <div
      ref={chatWrap}
      className="chat-wrap"
      onPointerEnter={e => {
        if (e.pointerType === 'mouse') wrapRight.current = e.currentTarget.getBoundingClientRect().right
      }}
      onPointerMoveCapture={e => {
        if (e.pointerType !== 'mouse' || !railShown) return
        const right = wrapRight.current ?? (wrapRight.current = e.currentTarget.getBoundingClientRect().right)
        const near = right - e.clientX <= 64 && !Boolean((e.target as Element | null)?.closest?.('.canvas-pull'))
        if (near !== hoveringEdge.current) onEdgeHover(near)
      }}
      onPointerUpCapture={e => {
        if (e.pointerType !== 'mouse' || !hoveringEdge.current) return
        const right = wrapRight.current ?? (wrapRight.current = e.currentTarget.getBoundingClientRect().right)
        if (right - e.clientX > 64) onEdgeHover(false)
      }}
      onPointerLeave={e => {
        if (e.pointerType === 'mouse' && hoveringEdge.current) onEdgeHover(false)
      }}
    >
    <div
      className={`chat${railShown ? ' railed' : ''}`}
      ref={scroller}
      onScroll={e => {
        const el = e.currentTarget
        // Read scroll metrics before wakeScroll() mutates classList.
        const st = el.scrollTop
        const sh = el.scrollHeight
        const ch = el.clientHeight
        const anchorTop =
          (loadingEarlier || fetchingEarlier.current) && anchor.current?.node.isConnected
            ? anchor.current.node.getBoundingClientRect().top
            : null
        const silent = silentScrollTop.current
        if (silent !== null) {
          silentScrollTop.current = null
          if (Math.abs(st - silent) >= 1) wakeScroll()
        } else {
          wakeScroll()
        }
        const near = sh - st - ch < 80
        stick.current = near
        jumpCtl.set(!near)
        if (anchorTop !== null && anchor.current) {
          anchor.current.top = anchorTop
        }
        if (hasEarlierRow && st < 800 && (!near || sh <= ch + 80)) {
          triggerEarlier()
        }
        if (!topRaf.current) topRaf.current = requestAnimationFrame(trackTop)
      }}
    >
      {hasEarlierRow && (
        <div
          ref={topSentinel}
          className="chat-earlier dim"
          aria-busy={start === 0 && loadingEarlier ? true : undefined}
        >
          {start === 0 && earlierError ? (
            <button
              type="button"
              className="chat-earlier-err"
              role="alert"
              onClick={() => void loadEarlier()}
            >
              {earlierError}
            </button>
          ) : start === 0 && loadingEarlier ? (
            <>
              <Spinner small /> {t('chat.loadingEarlier')}
            </>
          ) : (
            t('chat.earlierMessages')
          )}
        </div>
      )}
      {items.slice(start).map((it, i) => {
        // One element per item, also when folded: search and jump find messages by child index.
        const g = start + i
        const mark = g === dividerIdx ? <div className="visit-divider" role="separator">New Messages</div> : null
        const card = changes.get(g)
        const turn = turnFolds.heads.get(g)
        if (turn) {
          const r = railMap.get(g)
          const wrapRail = `${r?.joinTop ? ' rail-join' : ''}${r?.padBottom ? ' rail-pad' : ''}`
          return (
            <div key={it.id} className={`turn-work-wrap${wrapRail}`}>
              {mark}
              <TurnWorkHead
                work={turn.work}
                open={turn.open}
                onToggle={toggleTurn}
                arrive={turn.work.key === arrived.current}
                rail={turn.open ? r?.turnHead : r?.item}
                railDown={Boolean(turn.open ? r?.turnActiveDown : r?.activeDown)}
                railWait={Boolean(r?.wait)}
                railHeadReveal={turn.open && revealed.current.has(turn.work.key)}
              />
              {turn.open && drawItem(it, g, null, turnCascade.get(g), true)}
              {!turn.open && card && <TurnChangesCard changes={card} />}
            </div>
          )
        }
        if (turnFolds.hidden.has(g)) return <div key={it.id} className={card || mark ? 'turn-end' : 'folded'}>{mark}{card && <TurnChangesCard changes={card} />}</div>
        return drawItem(it, g, mark, turnCascade.get(g))
      })}
      <div className="chat-pad" />
      <JumpButton
        ctl={jumpCtl}
        btnRef={jumpBtn}
        scrollVisible={scrollVisible}
        scroller={scroller}
        onHover={onJumpHover}
        onFocus={onJumpFocus}
        onHide={onJumpHide}
        syncJumpBtn={syncJumpBtn}
      />
      <div className="pull-hint" aria-hidden="true">
        <span>Release for a side question</span>
      </div>
    </div>
    {railShown && (
      <Scrubber
        marks={marks}
        rail={rail}
        pos={railPos}
        onPick={pickMark}
        onWake={wakeScroll}
        onHoverChange={onRailHover}
      />
    )}
    </div>
  )
})

/** Test builds only (`HM_DEVTOOLS=1`): a thin strip that can't be dismissed, drawn above everything, full screens included. */
function DevtoolsStrip() {
  const live = remoteDebugStrip(useRemoteDebug()) // remote debugging switched on in Settings → About (plan 14)
  const testBuild = isDevtoolsBuild(appVersion())
  const shown = Boolean(testBuild || live)
  const kind = testBuild ? 'test' : 'live'
  useLayoutEffect(() => {
    if (typeof document === 'undefined' || !shown) return
    document.documentElement.dataset.devtools = '1'
    document.documentElement.dataset.devtoolsKind = kind
    return () => {
      delete document.documentElement.dataset.devtools
      delete document.documentElement.dataset.devtoolsKind
    }
  }, [shown, kind])
  if (!shown) return null
  return (
    <>
      <div className="devtools-strip" role="status">
        {testBuild ? 'Test build: remote debugging is on' : live}
      </div>
      <div className="devtools-spacer" aria-hidden="true" />
    </>
  )
}

const MemoComposer = memo(Composer)

export function App() {
  const sheet = useStore(s => s.sheet)
  const screen = useStore(s => s.screen)
  const screenKey = useStore(s => s.screenProfile) || '-'
  const request = useStore(currentRequest)
  useSheetOpenSync(Boolean(sheet || request))
  const scale = useStore(s => s.textScale)
  const [injected, setInjected] = useState<string | null>(null)
  const onPick = useCallback((t: string) => setInjected(t), [])
  const clearInjected = useCallback(() => setInjected(null), [])
  const stage = useRef<HTMLDivElement>(null)
  const barTop = useRef<HTMLDivElement>(null)
  const barBottom = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => (stage.current && barTop.current && barBottom.current ? watchBars(stage.current, barTop.current, barBottom.current) : undefined), [])

  useEffect(() => {
    bootMark('painted')
    void connect()
  }, [])
  useEffect(() => installSwipeToDrawer(), [])

  const conn = useStore(s => s.conn)
  useEffect(() => watchFirstRun(conn, () => setState({ screen: 'welcome' })), [conn])
  useEffect(() => {
    // Health poll starts once connected; each reconnect re-checks so the dot is current. All of it waits until the
    // chat has opened (afterChatOpens): sent with session.resume, it made the chat open several times slower.
    if (conn !== 'open') return
    let current = true
    void afterChatOpens().then(() => {
      if (!current || getState().conn !== 'open') return
      void checkSetupFlow() // a first run with something missing (no model, no plugin…): the setup flow resumes at it
      void syncSettingsOnConnect({ onProfile: p => void switchProfile(p) }) // restore safe UI settings after an APK reinstall
      // A reconnect (each return from the background) pings; the full status only when stale. The first start's
      // full check is startHealthPolling's own.
      if (!startHealthPolling()) void checkHealth(false)
      startActivityPolling()
      startCanvasSync()
      void startWhatsNewAfterUpdate() // one changelog read after an update, never before the chat
      startStarAsk() // the rare "Enjoying Hermux?" card: decided once per start, after the chat opens
    })
    return () => {
      current = false
      cancelSettingsMirror()
    }
  }, [conn])

  useEffect(() => {
    document.documentElement.style.setProperty('--scale', String(scale))
  }, [scale])

  useEffect(() => {
    const apply = (next: number) => {
      if (savedTextChoice() == null && getState().textScale !== next) setState({ textScale: next })
    }
    apply(refreshPhoneTextScale())
    return subscribePhoneTextScale(apply)
  }, [])

  return (
    <div className="app" data-screen={screen ? '1' : undefined}>
      <DevtoolsStrip />
      {/* The chat screen: two glass bars with the message list reaching under both (glass.css, barinsets.ts). Sheets,
          dialogs, pages and the side panel slide over the full-size stage without scaling it (motion.css). */}
      <div className="stage" ref={stage}>
        <div className="bar-top glass" ref={barTop}>
          <Header />
          <LocalAlertBanner />
          <ConnBanner />
          <FindBar />
        </div>
        <Chat onPick={onPick} />
        <div className="bar-bottom glass" ref={barBottom}>
          <ActivityBanner />
          <StatusBar />
          <CompressHint />
          <TtsPlayer />
          <BgApp />
          <QueuedDock />
          <MemoComposer injected={injected} onInjected={clearInjected} />
          <TrayHandle />
        </div>
      </div>
      {screen === 'search' && <SearchScreen />}
      {screen === 'skills' && <SkillsScreen onUse={onPick} />}
      {screen === 'memory' && <MemoryScreen />}
      {screen === 'cron' && <CronScreen />}
      {screen === 'library' && <LibraryScreen onUse={onPick} />}
      {screen === 'bots' && <BotsScreen />}
      {screen === 'settings' && <SettingsScreen key={screenKey} onUse={onPick} />}
      {screen === 'setup' && <SetupScreen />}
      {screen === 'welcome' && <SetupFlow />}
      <Drawer />
      {sheet === 'model' && <ModelSheet />}
      {sheet === 'commands' && (
        <CommandsSheet
          onPick={cmd => {
            setState({ sheet: null })
            setInjected(cmd)
          }}
        />
      )}
      {sheet === 'chat-menu' && <ChatMenuSheet />}
      {sheet === 'draft-menu' && <DraftMenuSheet />}
      {sheet === 'session-actions' && <SessionActionsSheet />}
      {sheet === 'status' && <StatusSheet />}
      {sheet === 'rollback' && <RollbackSheet />}
      {sheet === 'context' && <ContextSheet />}
      {sheet === 'subagent' && <SubAgentSheet />}
      <StatsCard />
      <ReportHost />
      {request && <RequestSheet key={request.id} req={request} />}
      <UninstallResume />
      <CanvasPanel />
      <CanvasPull />
      <BtwSheet />
      <WhatsNewAfterUpdate />
      <StarCard />
      <DialogHost />
      <Toasts />
    </div>
  )
}

const TOAST_LEAVE_MS = 240 // motion.css: --motion-base, the length of motion-toast-out

/** The toasts, each leaving softly (Full motion): a toast gone from the store stays a moment, in its place, with
 *  `leaving`. Only this list's own copy is kept; the store is not touched. */
const Toasts = memo(function Toasts() {
  const toasts = useStore(s => s.toasts)
  const [shown, setShown] = useState<Array<Toast & { leaving?: boolean }>>(toasts)
  const timers = useRef(new Set<number>())
  useEffect(() => () => timers.current.forEach(id => window.clearTimeout(id)), [])
  useEffect(() => {
    const soft = motionLevel() === 'full'
    setShown(cur => {
      const next = cur.flatMap(t => {
        const now = toasts.find(n => n.id === t.id)
        if (now) return [now]
        return soft ? [{ ...t, leaving: true }] : []
      })
      for (const t of toasts) if (!next.some(n => n.id === t.id)) next.push(t)
      return next
    })
    if (!soft) return
    const id = window.setTimeout(() => {
      timers.current.delete(id)
      setShown(cur => cur.filter(t => !t.leaving || toasts.some(n => n.id === t.id)))
    }, TOAST_LEAVE_MS)
    timers.current.add(id)
  }, [toasts])
  return (
    <div className="toasts">
      {shown.map(t => (
        <div key={t.id} className={`toast toast-${t.level}${t.leaving ? ' leaving' : ''}${t.action ? ' with-action' : ''}`} aria-hidden={t.leaving || undefined}>
          {t.action ? (
            <>
              <span className="toast-text">{t.text}</span>
              <button className="toast-action" onClick={() => { const run = t.action!.run; setState(s => ({ toasts: s.toasts.filter(x => x.id !== t.id) })); run() }}>
                {t.action.label}
              </button>
            </>
          ) : (
            t.text
          )}
        </div>
      ))}
    </div>
  )
})

/** Users get actions on every message; assistant replies only on the last text segment of each turn (O(N) backward pass). */
function computeActionIndices(items: readonly ChatItem[]): Set<number> {
  const out = new Set<number>()
  let seenAssistantText = false
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it.kind === 'user') {
      out.add(i)
      seenAssistantText = false
    } else if (it.kind === 'assistant' && it.text.trim()) {
      if (!seenAssistantText) {
        out.add(i)
        seenAssistantText = true
      }
    }
  }
  return out
}
