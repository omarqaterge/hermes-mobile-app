// Live "what is Hermes doing" feed for the banner: polls the plugin's /activity while the app is open.
// It covers work the chat stream doesn't show, e.g. the background memory/skills review after a reply, and which chats
// wait for an answer (`waiting`, needsyou.ts), on the same schedule.
import { api } from './api'
import { loadSessionsSoon, requestChat } from './gateway'
import { isAppAway, onAppAway } from './motion'
import { getState, setState, subscribe, type ActivityItem, type WaitingItem } from './store'
import { cleanNestedFeed, setNestedFeed } from './subagents'
import { cleanActivity, cleanWaiting, forgetEnded, noteEnded, visibleWaiting, type EndedChat } from './waiting'

let timer: ReturnType<typeof setInterval> | null = null
let started = false
let tick = 0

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

function stopTimer(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

function syncTimer(): void {
  if (!started || !canPoll()) {
    stopTimer()
    return
  }
  if (timer) return
  timer = setInterval(() => {
    if (!canPoll()) {
      stopTimer()
      return
    }
    tick++
    const s = getState()
    if (bannerVisible(s.activity, s.active?.storedId, Boolean(s.active?.running)) || tick % 3 === 0) void poll()
  }, 3000)
}

async function poll(): Promise<void> {
  if (!canPoll()) return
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
  setTimeout(() => void poll(), 300)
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
  // Every 3 s while the banner shows something (another chat working, the review after a reply), once right after
  // the open chat's turn ends (its review starts then), every 9 s otherwise: the open chat's own turn is not in
  // the banner, and each poll also wakes Hermes's dashboard (battery). Cleared while hidden/away/offline.
  syncTimer()
  if (canPoll()) void poll()
  // The post-turn poll follows the turn's end itself (up to one 3 s tick late before, which made the review show late).
  let wasRunning = false
  let requests = getState().requests
  let lastActivity = getState().activity
  let lastStoredId = getState().active?.storedId
  let lastConn = getState().conn
  subscribe(() => {
    const s = getState()
    if (s.conn !== lastConn) {
      lastConn = s.conn
      syncTimer()
    }
    const running = Boolean(s.active?.running)
    const storedId = s.active?.storedId
    if (s.activity === lastActivity && storedId === lastStoredId && running === wasRunning && s.requests === requests) return
    lastActivity = s.activity
    lastStoredId = storedId
    if (wasRunning && !running && canPoll()) setTimeout(() => void poll(), 300)
    wasRunning = running
    if (s.requests !== requests) {
      const gone = requests.filter(r => !s.requests.some(n => n.id === r.id))
      const fresh = s.requests.some(r => !requests.some(n => n.id === r.id))
      requests = s.requests
      if (gone.length) requestsEnded(gone)
      if (fresh && canPoll()) setTimeout(() => void poll(), 300) // who asks: the sheet says it once the feed has it
    }
  })
  const onWake = () => {
    syncTimer()
    if (canPoll()) void poll()
  }
  document.addEventListener('visibilitychange', onWake)
  onAppAway(onWake)
}
