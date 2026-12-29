// Unread chats and "time ago" for the drawer. session.list only has message counts and a start time, so this
// keeps, per profile, the count you last saw in each chat and when its count last changed (localStorage
// hm.seen.v1.<profile>). A chat is unread when it has more messages than you saw; the open chat is read while the app
// is on screen.
import type { SessionListRow } from '@hermes/shared/gateway-contract.generated'
import { appInBackground, setUnseen } from './bridge'
import { resolveLang, t } from './i18n'
import { unplaceChat } from './order'
import { getState, setState } from './store'

interface Seen {
  n: number // messages you have seen
  c: number // messages last listed
  t: number // ms: when the count last changed (or the chat started)
}

const KEY = (p: string) => `hm.seen.v1.${p}`
const SINCE = '#since' // when tracking began (no chat id starts with #)
let cache: { profile: string; map: Record<string, Seen> } | null = null
const pendingSaves = new Map<string, Record<string, Seen>>()
let saveTimer: ReturnType<typeof setTimeout> | null = null

function load(): Record<string, Seen> {
  const profile = getState().profile
  if (cache?.profile === profile) return cache.map
  let map: Record<string, Seen> = {}
  try {
    map = JSON.parse(localStorage.getItem(KEY(profile)) || '{}') || {}
  } catch {
    /* start fresh */
  }
  cache = { profile, map }
  return map
}

function saveNow(profile: string, map: Record<string, Seen>): void {
  pendingSaves.delete(profile)
  try {
    const ids = Object.keys(map)
    if (ids.length > 1500) for (const id of ids.slice(0, ids.length - 1500)) if (id !== SINCE) delete map[id]
    localStorage.setItem(KEY(profile), JSON.stringify(map))
  } catch {
    /* ignore */
  }
}

function flushPendingSaves(): void {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (!pendingSaves.size) return
  const entries = [...pendingSaves.entries()]
  pendingSaves.clear()
  for (const [profile, map] of entries) saveNow(profile, map)
}

function scheduleSave(profile: string, map: Record<string, Seen>): void {
  pendingSaves.set(profile, map)
  if (saveTimer) return
  saveTimer = setTimeout(flushPendingSaves, 150)
}

function save(map: Record<string, Seen>): void {
  saveNow(getState().profile, map)
}

function publish(map: Record<string, Seen>): void {
  const listed = new Set(getState().sessions.map(s => s.id))
  const unread = Object.keys(map).filter(id => id !== SINCE && listed.has(id) && map[id].c > map[id].n)
  const cur = getState().unread
  if (unread.length !== cur.length || unread.some((id, i) => id !== cur[i])) {
    setState({ unread })
    // the Android service mirrors this list as its sticky Done chip and the app-icon badge
    const { profile, sessions } = getState()
    setUnseen(profile, unread.map(id => ({ id, title: sessions.find(s => s.id === id)?.title || '' })))
  }
}

/** After every session.list: note new counts; the first list ever is the baseline (nothing unread). */
export function noteSessions(rows: SessionListRow[]): void {
  const profile = getState().profile
  const map = load()
  const now = Date.now()
  let dirty = false
  if (!map[SINCE]) {
    map[SINCE] = { n: 0, c: 0, t: now }
    dirty = true
  }
  const since = map[SINCE].t
  const open = getState().active?.storedId
  for (const r of rows) {
    const c = r.message_count ?? 0
    const e = map[r.id]
    if (!e) {
      // A chat that started after we began tracking was made elsewhere (a scheduled job, another device): unread
      // if it has messages. Older ones (first list, "Show older chats") are simply read.
      const started = (r.started_at || 0) * 1000
      map[r.id] = { n: started > since && (r.id !== open || appInBackground()) ? 0 : c, c, t: started || now }
      dirty = true
      continue
    }
    if (e.c < 0) {
      // Touched when the user sent a message before this chat was in the listed page: adopt its real count
      // without resetting t back to started_at.
      e.c = c
      e.n = r.id === open && !appInBackground() ? c : 0
      e.t = Math.max(e.t, (r.started_at || 0) * 1000)
      dirty = true
      continue
    }
    if (e.c !== c) {
      e.c = c
      e.t = Math.max(e.t, now)
      dirty = true
      unplaceChat(profile, r.id)
    }
    // Off screen the open chat is not being read: a reply that lands then keeps it unread, and keeps the service's
    // sticky Done chip, until the app is back (below) or the chat is opened.
    if (r.id === open && !appInBackground() && e.n !== c) {
      e.n = c
      dirty = true
    }
  }
  if (dirty) scheduleSave(profile, map)
  publish(map)
}

/** Opening a chat reads it. */
export function markSeen(id: string | undefined | null): void {
  if (!id) return
  const map = load()
  const e = map[id]
  if (!e || e.c < 0 || e.n === e.c) return
  e.n = e.c
  save(map)
  publish(map)
}

/** Record activity on a chat right now (e.g. a message sent or a reply finishing in the open chat), so its
 *  last-active time and date group update at once without waiting for the next session.list. */
export function touchSession(id: string | undefined | null, at = Date.now()): void {
  if (!id) return
  const map = load()
  const e = map[id]
  if (e) {
    if (at <= e.t) return
    e.t = at
  } else {
    const row = getState().sessions.find(s => s.id === id)
    if (row) {
      const c = row.message_count ?? 0
      map[id] = { n: c, c, t: at }
    } else {
      map[id] = { n: -1, c: -1, t: at }
    }
  }
  save(map)
  unplaceChat(getState().profile, id)
}

// Back on screen with a chat open: that chat is read now. Going hidden: flush deferred cache writes.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') markSeen(getState().active?.storedId)
  else if (document.visibilityState === 'hidden') flushPendingSaves()
})
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPendingSaves)
}

/** When the chat last changed (ms), for "5 min ago". */
export function lastActive(row: SessionListRow): number {
  return load()[row.id]?.t ?? (row.started_at || 0) * 1000
}

export function ago(ms: number, now = Date.now()): string {
  if (!ms) return ''
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return t('time.now')
  const m = Math.round(s / 60)
  if (m < 60) return t('time.min', { n: m })
  const h = Math.round(m / 60)
  if (h < 24) return t('time.hour', { n: h })
  const d = Math.round(h / 24)
  if (d < 7) return t('time.day', { n: d })
  if (d < 60) return t('time.week', { n: Math.round(d / 7) })
  return new Date(ms).toLocaleDateString(resolveLang(), { day: 'numeric', month: 'short' })
}
