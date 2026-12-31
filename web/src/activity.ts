// Live "what is Hermes doing" feed for the banner: polls the plugin's /activity while the app is open.
// It covers work the chat stream doesn't show, e.g. the background memory/skills review after a reply, and which chats
// wait for an answer (`waiting`, needsyou.ts), on the same schedule.
import { api } from './api'
import { loadSessionsSoon, requestChat } from './gateway'
import { isAppAway, onAppAway } from './motion'
import { getState, setState, subscribe, type ActivityItem, type WaitingItem } from './store'
import { cleanNestedFeed, setNestedFeed } from './subagents'
import { cleanActivity, cleanWaiting, forgetEnded, noteEnded, visibleWaiting, type EndedChat } from './waiting'

const ACTIVE_POLL_MS = 3000
const IDLE_POLL_MS = 9000

let timer: ReturnType<typeof setTimeout> | null = null
let timerDelay = 0
let started = false
let inflight = false
let pendingPoll = false

// Requests this page saw end (answered here, or `request.cancel`), which the plugin may not have heard of yet (waiting.ts).
const ended = new Map<string, EndedChat>()
const nowS = () => Date.now() / 1000

function sameActivity(a: readonly ActivityItem[], b: readonly ActivityItem[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    if (x.session !== y.session || x.text !== y.text || x.short !== y.short || x.profile !== y.profile || x.review !== y.review || x.ts !== y.ts) {
      return false
    }
  }
  return true
}

function sameWaiting(a: readonly WaitingItem[], b: readonly WaitingItem[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    if (x.session !== y.session || x.kind !== y.kind || x.who !== y.who || x.profile !== y.profile || x.since !== y.since || x.until !== y.until || x.open !== y.open || x.last !== y.last) {
      return false
    }
  }
  return true
}

function canPoll(): boolean {
  return !document.hidden && !isAppAway() && getState().conn === 'open'
}

function hasActiveWork(): boolean {
  const s = getState()
  return (
    bannerVisible(s.activity, s.active?.storedId, Boolean(s.active?.running)) ||
    s.waiting.length > 0 ||
    s.requests.length > 0
  )
}

function stopTimer(): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
    timerDelay = 0
  }
}

function syncTimer(reset = false): void {
  if (!started || !canPoll()) {
    stopTimer()
    return
  }
  const delay = hasActiveWork() ? ACTIVE_POLL_MS : IDLE_POLL_MS
  if (timer && !reset && timerDelay === delay) return
  stopTimer()
  timerDelay = delay
  timer = setTimeout(() => {
    timer = null
    timerDelay = 0
    if (!canPoll()) return
    void poll(true)
  }, delay)
}

async function poll(force = false): Promise<void> {
  if (!canPoll()) return
  if (inflight) {
    if (force) pendingPoll = true
    return
  }
  inflight = true
  try {
    const r = await api<{ items?: unknown; waiting?: unknown; nested?: unknown }>('GET', '/api/plugins/hermes-mobile/activity')
    setNestedFeed(cleanNestedFeed(r.nested)) // how many sub-agents run per chat: numbers only
    const items = cleanActivity(r.items)
    const listed = cleanWaiting(r.waiting) // a plugin older than the app has no such field
    forgetEnded(ended, listed, nowS())
    const waiting = visibleWaiting(listed, ended, nowS())
    if (!sameWaiting(waiting, getState().waiting)) setState({ waiting })
    const before = getState().activity
    if (!sameActivity(items, before)) {
      setState({ activity: items })
      // A chat stopped working (its reply is in): refresh the list so its unread dot and time show.
      if (before.some(b => !items.some(i => i.session === b.session))) loadSessionsSoon()
    }
  } catch {
    /* keep the last value; the connection banner covers outages */
  } finally {
    inflight = false
    if (pendingPoll && canPoll()) {
      pendingPoll = false
      void poll(true)
    } else {
      pendingPoll = false
      syncTimer(true)
    }
  }
}

/** What ActivityBanner shows: everything except the open chat's own live turn (it has the status line). */
export function bannerItems(items: ActivityItem[], activeId: string | undefined, running: boolean): ActivityItem[] {
  return items.filter(i => !(running && i.session === activeId && !i.review))
}

/** A request left this page: its chat stops waiting now, not at the next poll. */
function requestsEnded(gone: ReturnType<typeof getState>['requests']): void {
  const listed = getState().waiting
  const chats = gone.map(requestChat)
  for (const id of chats) noteEnded(ended, id, listed, nowS())
  if (!listed.some(w => chats.includes(w.session))) return
  queueMicrotask(() => setState(s => ({ waiting: visibleWaiting(s.waiting, ended, nowS()) })))
  setTimeout(() => void poll(true), 300)
}

function bannerVisible(items: ActivityItem[], activeId: string | undefined, running: boolean): boolean {
  return bannerItems(items, activeId, running).length > 0
}

export function startActivityPolling(): void {
  if (started) {
    syncTimer()
    if (canPoll()) void poll()
    return
  }
  started = true
  // Every 3 s while the banner shows background work/review, waiting badges, or pending requests; once right after
  // a turn ends (its review starts then); 9 s single-shot timer otherwise (including while only the open chat runs,
  // which already has its WebSocket stream) so idle foreground avoids 3 s timer wakeups. Cleared while hidden/away/offline.
  syncTimer()
  if (canPoll()) void poll()
  // The post-turn poll follows the turn's end itself (up to one 3 s tick late before, which made the review show late).
  let wasRunning = false
  let requests = getState().requests
  let lastActivity = getState().activity
  let lastWaiting = getState().waiting
  let lastStoredId = getState().active?.storedId
  let lastConn = getState().conn
  subscribe(() => {
    const s = getState()
    if (s.conn !== lastConn) {
      lastConn = s.conn
      syncTimer()
      if (s.conn === 'open' && canPoll()) void poll()
    }
    const running = Boolean(s.active?.running)
    const storedId = s.active?.storedId
    if (
      s.activity === lastActivity &&
      s.waiting === lastWaiting &&
      storedId === lastStoredId &&
      running === wasRunning &&
      s.requests === requests
    ) return
    lastActivity = s.activity
    lastWaiting = s.waiting
    lastStoredId = storedId
    if (wasRunning && !running && canPoll()) setTimeout(() => void poll(true), 300)
    wasRunning = running
    if (s.requests !== requests) {
      const gone = requests.filter(r => !s.requests.some(n => n.id === r.id))
      const fresh = s.requests.some(r => !requests.some(n => n.id === r.id))
      requests = s.requests
      if (gone.length) requestsEnded(gone)
      if (fresh && canPoll()) setTimeout(() => void poll(true), 300) // who asks: the sheet says it once the feed has it
    }
    syncTimer()
  })
  document.addEventListener('visibilitychange', () => {
    syncTimer()
    if (canPoll()) void poll(true)
  })
  onAppAway(() => {
    syncTimer()
    if (canPoll()) void poll(false)
  })
}

/** Test hook: reset polling timers and state between unit tests. */
export function resetActivityForTest(): void {
  stopTimer()
  inflight = false
  pendingPoll = false
  ended.clear()
}
